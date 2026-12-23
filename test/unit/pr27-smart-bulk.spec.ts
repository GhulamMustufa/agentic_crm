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
 * PR27 smart bulk approve (23 Dec 2026): select many groups, approve as
 * Sales (money in only) / Personal / Expense (money out only).
 * Server must never mix direction in one bulk call and never record a
 * category backwards, even when the user picked the category.
 * Danger categories (Retained Earnings) are never bulk-posted.
 */
describe('PR27 smart bulk direction guard', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let counterpartyRepo: InMemoryCounterpartyRepository;
  const tenantId = 'tenant-pr27';
  const userId = 'user-pr27';

  beforeEach(async () => {
    const audit = new AuditService(new InMemoryAuditRepository());
    ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    counterpartyRepo = new InMemoryCounterpartyRepository();
    bank = new BankProcessingService(
      new InMemoryBankingRepository(),
      counterpartyRepo,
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

  async function uploadIds(csv: string) {
    const result = await bank.processStatementUpload(tenantId, userId, {
      fileName: 'statement.csv',
      mimeType: 'text/csv',
      content: csv,
    });
    const exceptions = await bank.listExceptions(tenantId);
    return result.proposals.map((p) => exceptions.find((e) => e.entityId === p.id)!.id);
  }

  const cluster = (payee: string, ids: string[], code: string, rememberRule = false) =>
    bank.resolveExceptionCluster(tenantId, userId, {
      payee,
      action: 'APPROVE',
      exceptionIds: ids,
      accountCode: code,
      categoryChosenByUser: true,
      rememberRule,
    });

  it('Sales on money-out rows is blocked, nothing recorded, rows stay open', async () => {
    const ids = await uploadIds(
      [
        'Date,Description,Amount',
        '2026-11-05,Sample Payee Out,-800.00',
        '2026-11-20,Sample Payee Out,-200.00',
      ].join('\n'),
    );
    await expect(cluster('Sample Payee Out', ids, '4010')).rejects.toThrow(/money out/i);
    const after = await bank.listExceptions(tenantId);
    expect(after.filter((e) => ids.includes(e.id) && e.status === 'OPEN')).toHaveLength(2);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.totalExpenseCents).toBe(0n);
  });

  it('Expense category on money-in rows is blocked, nothing recorded', async () => {
    const ids = await uploadIds(
      [
        'Date,Description,Amount',
        '2026-11-05,Sample Payee In,800.00',
        '2026-11-20,Sample Payee In,200.00',
      ].join('\n'),
    );
    await expect(cluster('Sample Payee In', ids, '6030')).rejects.toThrow(/money in/i);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.totalExpenseCents).toBe(0n);
  });

  it('one bulk call never mixes money in and money out, even as Personal', async () => {
    const ids = await uploadIds(
      [
        'Date,Description,Amount',
        '2026-11-05,Sample Mixed,800.00',
        '2026-11-20,Sample Mixed,-200.00',
      ].join('\n'),
    );
    await expect(
      bank.batchResolveExceptions(tenantId, userId, {
        exceptionIds: ids,
        status: 'RESOLVED',
        accountCode: '3020',
        categoryChosenByUser: true,
      }),
    ).rejects.toThrow(/mixes money in and money out/i);
    const after = await bank.listExceptions(tenantId);
    expect(after.filter((e) => ids.includes(e.id) && e.status === 'OPEN')).toHaveLength(2);
  });

  it('Sales on money-in works, profit exact, and the rule is learned', async () => {
    const ids = await uploadIds(
      [
        'Date,Description,Amount',
        '2026-11-05,Sample Customer A,800.00',
        '2026-11-20,Sample Customer A,200.00',
      ].join('\n'),
    );
    const resolved = await cluster('Sample Customer A', ids, '4010', true);
    expect(resolved.resolvedCount).toBe(2);
    expect(resolved.failedCount).toBe(0);
    expect(resolved.ruleRemembered).toBe(true);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(100000n);
    expect(pnl.netIncomeCents).toBe(100000n);
    const sales = await ledger.findAccountByCode(tenantId, '4010');
    const cp = await counterpartyRepo.findByNormalizedName(tenantId, 'SAMPLE CUSTOMER A');
    expect(cp?.defaultAccountId).toBe(sales!.id);
  });

  it('Expense on money-out and Personal both ways work; Personal never touches profit', async () => {
    const outIds = await uploadIds(
      ['Date,Description,Amount', '2026-11-05,Sample Vendor,-300.00'].join('\n'),
    );
    expect((await cluster('Sample Vendor', outIds, '6030')).resolvedCount).toBe(1);

    const inIds = await uploadIds(
      ['Date,Description,Amount', '2026-11-06,Sample Family,500.00'].join('\n'),
    );
    expect((await cluster('Sample Family', inIds, '3020')).resolvedCount).toBe(1);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.totalExpenseCents).toBe(30000n);
    expect(pnl.netIncomeCents).toBe(-30000n);
  });

  it('Retained Earnings pick is still never bulk-posted', async () => {
    const ids = await uploadIds(
      ['Date,Description,Amount', '2026-11-05,Sample Customer B,800.00'].join('\n'),
    );
    await expect(cluster('Sample Customer B', ids, '3999')).rejects.toThrow(/category/i);
  });
});
