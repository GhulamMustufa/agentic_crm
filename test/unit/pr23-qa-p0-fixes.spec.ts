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
 * PR23: QA architect sweep 22 Dec 2026 P0 fixes.
 * 1. Single approve as-suggested must not post to Retained Earnings.
 * 2. Group/batch with a picked real category must work (picked codes
 *    like 5020/6030 were not in the seeded chart, so the pick was
 *    rejected as "pick a category" forever).
 * 5. Golden: sample -> approve -> profit exact.
 * P1: 0-row photo fails plain, 101-page PDF blocked before parsing.
 */
describe('PR23 QA P0 fixes', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let bankingRepo: InMemoryBankingRepository;
  const tenantId = 'tenant-pr23';
  const userId = 'user-pr23';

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

  async function upload(csv: string) {
    const result = await bank.processStatementUpload(tenantId, userId, {
      fileName: 'statement.csv',
      mimeType: 'text/csv',
      content: csv,
    });
    const exceptions = await bank.listExceptions(tenantId);
    return { result, exceptions };
  }

  /** Point a proposal's suggested category at Retained Earnings (3999). */
  async function suggestRetainedEarnings(proposalId: string, outflow: boolean) {
    const retained = await ledger.findAccountByCode(tenantId, '3999');
    expect(retained).toBeTruthy();
    await bankingRepo.updateProposalStatus(tenantId, proposalId, 'PROPOSED', {
      modifications: outflow ? { debitAccountId: retained!.id } : { creditAccountId: retained!.id },
    });
  }

  it('P0-1: single approve as-suggested to Retained Earnings is blocked, nothing recorded, card stays open', async () => {
    const { result, exceptions } = await upload(
      ['Date,Description,Amount', '2026-11-05,Unknown Rent Payee,-800.00'].join('\n'),
    );
    const proposal = result.proposals[0]!;
    await suggestRetainedEarnings(proposal.id, true);
    const exc = exceptions.find((e) => e.entityId === proposal.id)!;

    await expect(
      bank.resolveException(tenantId, userId, exc.id, { status: 'RESOLVED' }),
    ).rejects.toThrow(/pick what it was for/i);

    const after = await bank.listExceptions(tenantId);
    expect(after.find((e) => e.id === exc.id)?.status).toBe('OPEN');
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalExpenseCents).toBe(0n);
    expect(pnl.netIncomeCents).toBe(0n);
  });

  it('P0-1b: picking Retained Earnings / owner equity directly is also blocked; Personal 3020 still works', async () => {
    const { result, exceptions } = await upload(
      ['Date,Description,Amount', '2026-11-05,Unknown Rent Payee,-800.00'].join('\n'),
    );
    const exc = exceptions.find((e) => e.entityId === result.proposals[0]!.id)!;
    await expect(
      bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: '3999',
      }),
    ).rejects.toThrow(/category/i);
    await expect(
      bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: '3010',
      }),
    ).rejects.toThrow(/category/i);
    const ok = await bank.resolveException(tenantId, userId, exc.id, {
      status: 'RESOLVED',
      accountCode: '3020',
    });
    expect(ok.status).toBe('RESOLVED');
  });

  it('P0-2: group approve danger suggestion + picked real category 6030 (not seeded) works', async () => {
    const { result, exceptions } = await upload(
      [
        'Date,Description,Amount',
        '2026-11-05,Unknown Rent Payee,-800.00',
        '2026-11-20,Unknown Rent Payee,-800.00',
      ].join('\n'),
    );
    for (const p of result.proposals) {
      await suggestRetainedEarnings(p.id, true);
    }
    const ids = result.proposals.map((p) => exceptions.find((e) => e.entityId === p.id)!.id);
    const resolved = await bank.resolveExceptionCluster(tenantId, userId, {
      payee: 'Unknown Rent Payee',
      action: 'APPROVE',
      exceptionIds: ids,
      accountCode: '6030',
      categoryChosenByUser: true,
    });
    expect(resolved.failedCount).toBe(0);
    expect(resolved.resolvedCount).toBe(2);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalExpenseCents).toBe(160000n);
    expect(pnl.netIncomeCents).toBe(-160000n);
  });

  it('P0-2b: batch approve with picked category 5020 works; Retained Earnings pick never works', async () => {
    const { result, exceptions } = await upload(
      [
        'Date,Description,Amount',
        '2026-11-05,Unknown Rent Payee,-800.00',
        '2026-11-20,Unknown Rent Payee,-200.00',
      ].join('\n'),
    );
    for (const p of result.proposals) {
      await suggestRetainedEarnings(p.id, true);
    }
    const ids = result.proposals.map((p) => exceptions.find((e) => e.entityId === p.id)!.id);
    await expect(
      bank.batchResolveExceptions(tenantId, userId, {
        exceptionIds: ids,
        status: 'RESOLVED',
        accountCode: '3999',
        categoryChosenByUser: true,
      }),
    ).rejects.toThrow(/category/i);

    const resolved = await bank.batchResolveExceptions(tenantId, userId, {
      exceptionIds: ids,
      status: 'RESOLVED',
      accountCode: '5020',
      categoryChosenByUser: true,
    });
    expect(resolved.failedCount).toBe(0);
    expect(resolved.resolvedCount).toBe(2);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalExpenseCents).toBe(100000n);
  });

  it('P0-5 golden: sample November approve with picks -> profit +RM3,353.50 exact', async () => {
    const csv = [
      'Date,Description,Amount,Reference',
      '2026-11-02,SAMPLE Zebra Inflow One,2500.00,SAMPLE001',
      '2026-11-05,SAMPLE Zebra Outflow One,-42.00,SAMPLE002',
      '2026-11-09,SAMPLE Zebra Outflow Two,-118.50,SAMPLE003',
      '2026-11-14,SAMPLE Zebra Inflow Two,1800.00,SAMPLE004',
      '2026-11-20,SAMPLE Zebra Outflow Three,-750.00,SAMPLE005',
      '2026-11-25,SAMPLE Zebra Outflow Four,-36.00,SAMPLE006',
    ].join('\n');
    const { result, exceptions } = await upload(csv);
    for (const tx of result.transactions) {
      const proposal = result.proposals.find((p) => p.bankTransactionId === tx.id)!;
      const exc = exceptions.find((e) => e.entityId === proposal.id)!;
      await bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: tx.signedAmountCents > 0n ? '4010' : '6010',
      });
    }
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.periodName).toBe('November 2026');
    expect(pnl.totalRevenueCents).toBe(430000n);
    expect(pnl.totalExpenseCents).toBe(94650n);
    expect(pnl.netIncomeCents).toBe(335350n);
  });

  it('P1: 2001-page PDF is blocked with plain 2000-page message before parsing', async () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Pages/Count 2001>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
      'utf-8',
    );
    await expect(
      bank.processStatementUpload(tenantId, userId, {
        fileName: 'big.pdf',
        mimeType: 'application/pdf',
        content: pdf,
      }),
    ).rejects.toThrow(/2,001 pages.*2,000 pages/s);
  });
});
