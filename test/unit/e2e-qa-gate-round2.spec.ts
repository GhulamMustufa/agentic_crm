import { describe, expect, it, beforeEach } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { isStatementSummaryLine } from '../../src/modules/banking/parsers/statement-summary';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import {
  escapeLike,
  matchesSearch,
  parseSearchQuery,
  transactionSearchWhere,
} from '../../src/modules/banking/utils/search-query';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InvoiceService } from '../../src/modules/invoices/services/invoice.service';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

/** Gold tests round 2: reviewer + QA blockers on c2dc1b7. */

describe('footer summary: anchored, plural variants, real rows kept', () => {
  it.each([
    'TOTAL DEBITS 1,000.00',
    'TOTAL CREDITS: RM 2,000.00',
    '31 Dec 2026 TOTAL WITHDRAWALS 500.00- 1,500.00',
    'ENDING BALANCES 1,100.00',
    'CLOSING BALANCE (RM) 1,100.00',
    'TOTAL DEBIT - 100.00',
    'JUMLAH KREDIT / TOTAL CREDITS 200.00',
    'BALANCE FORWARD 900.00',
    'CARRIED FORWARD BALANCE 900.00',
    'TOTAL AMOUNT DEBITED 100.00',
    'DEBITS TOTAL 100.00',
    'TOTAL DEBIT 3 TRANSACTIONS 100.00',
  ])('summary: %s', (line) => {
    expect(isStatementSummaryLine(line)).toBe(true);
  });

  it.each([
    'SHOP TOTAL DEBIT 100.00',
    'PAYMENT TO ALI / TOTAL DEBIT 100.00',
    'TOTAL DEBIT CARD PAYMENT TO SHOP 100.00',
    'ENDING BALANCE FEE 10.00',
    'TOTAL CREDIT NOTE FROM SUPPLIER 120.00',
    'GRAND TOTAL STORE 50.00',
    'TOTAL PAYMENT TO ALI 100.00',
    'DUITNOW TO TOTAL DEBIT SDN BHD 100.00',
  ])('real row kept: %s', (line) => {
    expect(isStatementSummaryLine(line)).toBe(false);
  });
});

describe('search: LIKE escape, caps, money currency/sign/forms', () => {
  it('escapes LIKE wildcards for Prisma contains', () => {
    expect(escapeLike('100%_x\\y')).toBe('100\\%\\_x\\\\y');
    const where = transactionSearchWhere('100%') as {
      AND: Array<{ OR: Array<Record<string, { contains: string }>> }>;
    };
    expect(where.AND[0]?.OR[0]?.rawDescription?.contains).toBe('100\\%');
    // In-memory is literal already: % must not match everything.
    expect(matchesSearch('%', ['DUITNOW TO ALI'], -100n, 'MYR')).toBe(false);
    expect(matchesSearch('%', ['FEE 100% CHARGE'], -100n, 'MYR')).toBe(true);
    expect(matchesSearch('_', ['ABC'], -100n, 'MYR')).toBe(false);
  });

  it('caps: over-long / too many words match nothing (never broaden)', () => {
    expect(matchesSearch('a '.repeat(150), ['a a a'], 0n, 'MYR')).toBe(false);
    expect(
      matchesSearch(
        'one two three four five six seven eight nine',
        ['one two three four five six seven eight nine'],
        0n,
        'MYR',
      ),
    ).toBe(false);
    expect(parseSearchQuery('ali duitnow')).toHaveLength(2);
  });

  it('RM120 and 120.5 are exact money, not reference digits', () => {
    expect(matchesSearch('RM120', ['REF RM120999'], -12000n, 'MYR')).toBe(true);
    expect(matchesSearch('RM120', ['REF RM120999'], -99900n, 'MYR')).toBe(false);
    expect(matchesSearch('120.5', ['REF12050'], -12050n, 'MYR')).toBe(true);
    expect(matchesSearch('120.5', ['REF12050'], -12000n, 'MYR')).toBe(false);
    expect(matchesSearch('120.50MYR', ['X'], 12050n, 'MYR')).toBe(true);
    expect(matchesSearch('1,200.50', ['X'], -120050n, 'MYR')).toBe(true);
  });

  it('sign is respected; unsigned matches either direction', () => {
    expect(matchesSearch('-120.50', ['X'], -12050n, 'MYR')).toBe(true);
    expect(matchesSearch('-120.50', ['X'], 12050n, 'MYR')).toBe(false);
    expect(matchesSearch('+120.50', ['X'], 12050n, 'MYR')).toBe(true);
    expect(matchesSearch('+120.50', ['X'], -12050n, 'MYR')).toBe(false);
    expect(matchesSearch('120.50-', ['X'], -12050n, 'MYR')).toBe(true);
    expect(matchesSearch('120.50', ['X'], -12050n, 'MYR')).toBe(true);
    const where = transactionSearchWhere('-RM120.50') as {
      AND: Array<Record<string, unknown>>;
    };
    expect(JSON.stringify(where, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).toContain(
      '-12050',
    );
    expect(
      JSON.stringify(where, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain('"signedAmountCents":"12050"');
  });

  it('currency must match the bank account currency', () => {
    expect(matchesSearch('RM120.50', ['X'], -12050n, 'MYR')).toBe(true);
    expect(matchesSearch('RM120.50', ['X'], -12050n, 'USD')).toBe(false);
    expect(matchesSearch('$120.50', ['X'], -12050n, 'USD')).toBe(true);
    expect(matchesSearch('$120.50', ['X'], -12050n, 'MYR')).toBe(false);
    expect(matchesSearch('€120.50', ['X'], -12050n, 'EUR')).toBe(true);
    const where = transactionSearchWhere('RM120.50') as { AND: Array<Record<string, unknown>> };
    expect(JSON.stringify(where, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).toContain(
      'MYR',
    );
  });
});

describe('pattern wildcard cannot approve everything', () => {
  let bank: BankProcessingService;
  let repo: InMemoryBankingRepository;
  let ledger: LedgerService;
  const tenantId = 'tenant-r2';
  const userId = 'user-r2';
  let seq = 0;

  beforeEach(async () => {
    const audit = new AuditService(new InMemoryAuditRepository());
    ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    repo = new InMemoryBankingRepository();
    bank = new BankProcessingService(
      repo,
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
    seq = 0;
  });

  async function seedRow(sign: 1 | -1, amountCents: number, payee: string, invoiceId?: string) {
    const cash = await ledger.findAccountByCode(tenantId, '1010');
    const retained = await ledger.findAccountByCode(tenantId, '3999');
    const acc = await repo.createBankAccount({
      tenantId,
      ledgerAccountId: cash!.id,
      accountName: 'Main',
      institutionName: 'Maybank',
      accountType: 'CHECKING',
      currency: 'MYR',
      accountNumberLast4: '1234',
    });
    const st = await repo.createBankStatement({
      tenantId,
      bankAccountId: acc.id,
      fileName: 's.csv',
      fileSha256: `sha-${Math.random()}`,
      mimeType: 'text/csv',
      statementStartDate: '2026-11-01',
      statementEndDate: '2026-11-30',
      openingBalanceCents: 0n,
      closingBalanceCents: 0n,
      totalDebitsCents: 0n,
      totalCreditsCents: 0n,
    });
    seq++;
    const [tx] = await repo.createBankTransactions([
      {
        tenantId,
        bankStatementId: st.id,
        bankAccountId: acc.id,
        transactionDate: '2026-11-10',
        amountCents: BigInt(amountCents),
        signedAmountCents: BigInt(sign * amountCents),
        direction: sign > 0 ? ('CREDIT' as const) : ('DEBIT' as const),
        rawDescription: payee,
        categorySuggestion: '3999 - Retained Earnings',
        transactionHash: `hash-${seq}-${Math.random()}`,
        sourceSequence: seq,
      },
    ]);
    const [proposal] = await repo.createProposals!([
      {
        tenantId,
        bankTransactionId: tx!.id,
        debitAccountId: sign < 0 ? retained!.id : cash!.id,
        creditAccountId: sign < 0 ? cash!.id : retained!.id,
        amountCents: BigInt(amountCents),
        currency: 'MYR',
        confidenceScore: 0.5,
        status: 'PROPOSED',
        invoiceId,
      } as never,
    ]);
    const exc = await repo.createExceptionItem({
      tenantId,
      entityType: 'PROPOSAL',
      entityId: proposal!.id,
      exceptionType: 'UNKNOWN_TRANSACTION',
      severity: 'MEDIUM',
      reason: `Unrecognized payee '${payee}'`,
      status: 'OPEN',
    } as never);
    return { tx: tx!, proposal: proposal!, exc };
  }

  it('search % previews and approves zero pattern rows', async () => {
    await seedRow(1, 5000, 'DUITNOW FR ALI');
    const preview = await bank.getPatternBulkPreview(tenantId, {
      maxAmountCents: 10000,
      search: '%',
    } as never);
    expect(preview.patterns.every((p) => p.count === 0)).toBe(true);
    const res = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
      search: '%',
    } as never);
    expect(res.resolvedCount).toBe(0);
  });

  it('split: money-in split to expense / cash asset / retained is rejected, nothing posted', async () => {
    const { exc } = await seedRow(1, 10000, 'DUITNOW FR ALI');
    for (const code of ['6010', '1010', '3010', '3999', '2010']) {
      await expect(
        bank.resolveException(tenantId, userId, exc.id, {
          status: 'RESOLVED',
          splits: [
            { accountCode: code, amountCents: 6000 },
            { accountCode: '4010', amountCents: 4000 },
          ],
        } as never),
      ).rejects.toThrow(/money in|category|Sales|Personal/i);
    }
    expect((await repo.findExceptionItemById(tenantId, exc.id))?.status).toBe('OPEN');
  });

  it('split: money-out split to Sales / cash asset rejected; expense+personal ok', async () => {
    const bad = await seedRow(-1, 10000, 'DUITNOW TO ALI');
    for (const code of ['4010', '1010']) {
      await expect(
        bank.resolveException(tenantId, userId, bad.exc.id, {
          status: 'RESOLVED',
          splits: [
            { accountCode: code, amountCents: 6000 },
            { accountCode: '6010', amountCents: 4000 },
          ],
        } as never),
      ).rejects.toThrow(/money out|category|expense|Personal/i);
    }
    const good = await seedRow(-1, 10000, 'DUITNOW TO BETA');
    const resolved = await bank.resolveException(tenantId, userId, good.exc.id, {
      status: 'RESOLVED',
      splits: [
        { accountCode: '6010', amountCents: 6000 },
        { accountCode: '3020', amountCents: 4000 },
      ],
    } as never);
    expect(resolved.status).toBe('RESOLVED');
    const tx = await repo.findBankTransactionById(tenantId, good.tx.id);
    expect(tx?.categorySuggestion).toContain('6010');
    expect(tx?.categorySuggestion).toContain('3020');
  });

  it('split by accountId cannot bypass direction/asset guard', async () => {
    const { exc } = await seedRow(1, 10000, 'DUITNOW FR ALI');
    const expense = await ledger.findAccountByCode(tenantId, '6010');
    await expect(
      bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        splits: [
          { accountId: expense!.id, amountCents: 6000 },
          { accountCode: '4010', amountCents: 4000 },
        ],
      } as never),
    ).rejects.toThrow(/money in|category/i);
  });

  it('split label failure is non-fatal: posted split still succeeds', async () => {
    const { exc, tx } = await seedRow(-1, 10000, 'DUITNOW TO ALI');
    const original = repo.updateTransactionCategories?.bind(repo);
    repo.updateTransactionCategories = async () => {
      throw new Error('label store down');
    };
    try {
      const resolved = await bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        splits: [
          { accountCode: '6010', amountCents: 6000 },
          { accountCode: '6020', amountCents: 4000 },
        ],
      } as never);
      expect(resolved.status).toBe('RESOLVED');
      expect((await repo.findBankTransactionById(tenantId, tx.id))?.status).toBe('RECONCILED');
    } finally {
      repo.updateTransactionCategories = original;
    }
  });

  it('undo restore: full restore -> POSTED not PARTIALLY_PAID, capped at total, retry safe', async () => {
    const invoiceRepo = new InMemoryInvoiceRepository();
    const audit = new AuditService(new InMemoryAuditRepository());
    const bankWithInv = new BankProcessingService(
      repo,
      new InMemoryCounterpartyRepository(),
      invoiceRepo,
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
    const cpRepo = new InMemoryCounterpartyRepository();
    const invSvc = new InvoiceService(invoiceRepo, cpRepo, ledger, audit);
    const cp = await cpRepo.create({
      tenantId,
      type: 'CUSTOMER',
      legalName: 'Ali Trading',
      normalizedName: 'ali trading',
      paymentTermsDays: 30,
    } as never);
    const sales = await ledger.findAccountByCode(tenantId, '4010');
    const inv = await invSvc.createInvoice(tenantId, {
      counterpartyId: cp.id,
      invoiceType: 'INVOICE',
      invoiceNumber: 'INV-R2',
      issueDate: '2026-11-01',
      dueDate: '2026-12-01',
      currency: 'MYR',
      lines: [{ accountId: sales!.id, description: 'Work', quantity: 1, unitCostCents: 10000n }],
    } as never);
    await invSvc.postInvoice(tenantId, userId, inv.id);
    // Bank row settles it fully via proposal.invoiceId.
    const { exc } = await seedRow(1, 10000, 'DUITNOW FR ALI', inv.id);
    await bankWithInv.resolveException(tenantId, userId, exc.id, {
      status: 'RESOLVED',
      accountCode: '1200',
    } as never);
    let after = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(after?.status).toBe('PAID');
    expect(after?.amountDueCents).toBe(0n);

    const undone = await bankWithInv.undoExceptionResolution(tenantId, userId, exc.id);
    expect(undone.undone).toBe(true);
    after = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(after?.amountDueCents).toBe(10000n);
    expect(after?.status).toBe('POSTED');
    // Retry undo: safe no-op, due must not grow past total.
    const again = await bankWithInv.undoExceptionResolution(tenantId, userId, exc.id);
    expect(again.undone).toBe(false);
    after = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(after?.amountDueCents).toBe(10000n);
  });
});

describe('invoice delete: bank-reconciled blocked, retry after reversal safe', () => {
  async function setup() {
    const audit = new AuditService(new InMemoryAuditRepository());
    const ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    const invoiceRepo = new InMemoryInvoiceRepository();
    const cpRepo = new InMemoryCounterpartyRepository();
    const bankRepo = new InMemoryBankingRepository();
    const svc = new InvoiceService(invoiceRepo, cpRepo, ledger, audit, undefined);
    const tenantId = 'tenant-inv-r2';
    await ledger.seedStandardChartOfAccounts(tenantId);
    const cp = await cpRepo.create({
      tenantId,
      type: 'CUSTOMER',
      legalName: 'Ali Trading',
      normalizedName: 'ali trading',
      paymentTermsDays: 30,
    } as never);
    const sales = await ledger.findAccountByCode(tenantId, '4010');
    const cash = await ledger.findAccountByCode(tenantId, '1010');
    const inv = await svc.createInvoice(tenantId, {
      counterpartyId: cp.id,
      invoiceType: 'INVOICE',
      invoiceNumber: 'INV-1',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      currency: 'MYR',
      lines: [{ accountId: sales!.id, description: 'Work', quantity: 1, unitCostCents: 10000n }],
    } as never);
    await svc.postInvoice(tenantId, 'u1', inv.id);
    return { audit, ledger, invoiceRepo, cpRepo, bankRepo, svc, tenantId, cp, cash: cash!, inv };
  }

  it('paid by bank reconciliation: delete blocked with plain words, nothing reversed', async () => {
    const { svc, bankRepo, invoiceRepo, ledger, tenantId, inv, cash } = await setup();
    const ar = await ledger.findAccountByCode(tenantId, '1200');
    const acc = await bankRepo.createBankAccount({
      tenantId,
      ledgerAccountId: cash.id,
      accountName: 'Main',
      institutionName: 'Maybank',
      accountType: 'CHECKING',
      currency: 'MYR',
      accountNumberLast4: '1234',
    });
    const [tx] = await bankRepo.createBankTransactions([
      {
        tenantId,
        bankStatementId: 's1',
        bankAccountId: acc.id,
        transactionDate: '2026-12-02',
        amountCents: 10000n,
        signedAmountCents: 10000n,
        direction: 'CREDIT',
        rawDescription: 'DUITNOW FR ALI',
        transactionHash: 'h-bank-paid',
        sourceSequence: 1,
      } as never,
    ]);
    await bankRepo.createProposals!([
      {
        tenantId,
        bankTransactionId: tx!.id,
        debitAccountId: cash.id,
        creditAccountId: ar!.id,
        amountCents: 10000n,
        currency: 'MYR',
        confidenceScore: 1,
        status: 'APPROVED',
        invoiceId: inv.id,
      } as never,
    ]);
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 0n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PAID');
    await expect(svc.deleteInvoice(tenantId, 'u1', inv.id)).rejects.toThrow(/bank|undo/i);
    expect(await invoiceRepo.findInvoiceById(tenantId, inv.id)).not.toBeNull();
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(10000n);
  });

  it('delete retry after a mid-delete failure does not double-reverse or get stuck', async () => {
    const { svc, invoiceRepo, ledger, tenantId, cp, cash, inv } = await setup();
    await svc.recordPayment(tenantId, 'u1', {
      counterpartyId: cp.id,
      paymentAccountId: cash.id,
      paymentType: 'RECEIPT',
      paymentDate: '2026-12-02',
      amountCents: 10000n,
      paymentMethod: 'CASH',
      allocations: [{ invoiceId: inv.id, allocatedAmountCents: 10000n }],
    } as never);
    const originalDelete = invoiceRepo.deleteInvoice.bind(invoiceRepo);
    let failOnce = true;
    invoiceRepo.deleteInvoice = async (t: string, id: string) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('db down mid-delete');
      }
      return originalDelete(t, id);
    };
    await expect(svc.deleteInvoice(tenantId, 'u1', inv.id)).rejects.toThrow(/db down/);
    const res = await svc.deleteInvoice(tenantId, 'u1', inv.id);
    expect(res.deleted).toBe(true);
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(0n);
    expect(tb.totalCreditCents).toBe(0n);
  });
});
