import { describe, it, expect, beforeEach } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

/**
 * PR22: profit sign bug (22 Dec 2026 demo).
 * Sample November rows approved with a user-picked category showed
 * revenue -RM4,300 and net -RM5,246.50 instead of +RM3,353.50.
 * Cause: category override treated every row as money-out, so the
 * revenue account was debited instead of credited.
 */
describe('PR22 profit sign with user-picked category', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let bankingRepo: InMemoryBankingRepository;
  const tenantId = 'tenant-pr22';
  const userId = 'user-pr22';

  beforeEach(async () => {
    bankingRepo = new InMemoryBankingRepository();
    const audit = new AuditService(new InMemoryAuditRepository());
    ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    bank = new BankProcessingService(
      bankingRepo,
      new InMemoryCounterpartyRepository(),
      new InMemoryInvoiceRepository(),
      ledger,
      audit,
      new AiAccountantService(new AiGatewayService()),
      new CsvStatementParser(),
      new PdfStatementParser({} as unknown as AiStatementParser),
      undefined,
      undefined,
      undefined,
      new AppConfigService({ NODE_ENV: 'test' }),
    );
    await ledger.seedStandardChartOfAccounts(tenantId);
  });

  async function uploadAndApproveWithCategory(csv: string) {
    const result = await bank.processStatementUpload(tenantId, userId, {
      fileName: 'sample.csv',
      mimeType: 'text/csv',
      content: csv,
    });
    const exceptions = await bank.listExceptions(tenantId);
    for (const tx of result.transactions) {
      const proposal = result.proposals.find((p) => p.bankTransactionId === tx.id);
      const exc = exceptions.find((e) => e.entityId === proposal?.id);
      expect(exc).toBeDefined();
      // Exactly what the review card sends after "Change category":
      // money in -> Sales Revenue 4010, money out -> G&A Expense 6010.
      await bank.resolveException(tenantId, userId, exc!.id, {
        status: 'RESOLVED',
        accountCode: tx.signedAmountCents > 0n ? '4010' : '6010',
      });
    }
    return result;
  }

  it('sample November: revenue +4300, expenses 946.50, profit +3353.50', async () => {
    const csv = [
      'Date,Description,Amount,Reference',
      '2026-11-02,SAMPLE Zebra Inflow One,2500.00,SAMPLE001',
      '2026-11-05,SAMPLE Zebra Outflow One,-42.00,SAMPLE002',
      '2026-11-09,SAMPLE Zebra Outflow Two,-118.50,SAMPLE003',
      '2026-11-14,SAMPLE Zebra Inflow Two,1800.00,SAMPLE004',
      '2026-11-20,SAMPLE Zebra Outflow Three,-750.00,SAMPLE005',
      '2026-11-25,SAMPLE Zebra Outflow Four,-36.00,SAMPLE006',
    ].join('\n');
    await uploadAndApproveWithCategory(csv);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.periodName).toBe('November 2026');
    expect(pnl.totalRevenueCents).toBe(430000n);
    expect(pnl.totalExpenseCents).toBe(94650n);
    expect(pnl.netIncomeCents).toBe(335350n);

    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebitCents).toBe(tb.totalCreditCents);

    const bs = await ledger.getBalanceSheet(tenantId);
    expect(bs.isBalanced).toBe(true);
    expect(bs.totalAssetsCents).toBe(335350n);
    expect(bs.retainedEarningsCents).toBe(335350n);
  });

  it('loss month stays negative: revenue 100, expenses 300, net -200', async () => {
    const csv = [
      'Date,Description,Amount',
      '2026-11-02,SAMPLE Zebra Inflow Small,100.00',
      '2026-11-05,SAMPLE Zebra Outflow Big,-300.00',
    ].join('\n');
    await uploadAndApproveWithCategory(csv);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(10000n);
    expect(pnl.totalExpenseCents).toBe(30000n);
    expect(pnl.netIncomeCents).toBe(-20000n);
    const bs = await ledger.getBalanceSheet(tenantId);
    expect(bs.isBalanced).toBe(true);
  });

  it('cluster approve with picked category credits revenue on money-in rows', async () => {
    const csv = [
      'Date,Description,Amount',
      '2026-11-02,SAMPLE Zebra Inflow One,2500.00',
      '2026-11-14,SAMPLE Zebra Inflow One,1800.00',
    ].join('\n');
    const result = await bank.processStatementUpload(tenantId, userId, {
      fileName: 'sample.csv',
      mimeType: 'text/csv',
      content: csv,
    });
    const exceptions = await bank.listExceptions(tenantId);
    const ids = result.proposals.map((p) => exceptions.find((e) => e.entityId === p.id)!.id);
    const resolved = await bank.resolveExceptionCluster(tenantId, userId, {
      payee: 'SAMPLE Zebra Inflow One',
      action: 'APPROVE',
      exceptionIds: ids,
      accountCode: '4010',
      categoryChosenByUser: true,
    });
    expect(resolved.failedCount).toBe(0);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(430000n);
    expect(pnl.netIncomeCents).toBe(430000n);
  });
});
