import { describe, expect, it, beforeEach } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { MaybankAdapter } from '../../src/modules/banking/parsers/adapters/maybank.adapter';
import { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InvoiceService } from '../../src/modules/invoices/services/invoice.service';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

import type {
  DocumentInspectionResult,
  StructuredDocumentLayout,
} from '../../src/modules/banking/parsers/layout/layout.types';

/** Gold tests, 31 Dec 2026 strict QA gate. Each test = one reported bug. */

describe('1 footer summary row must not become a row or pollute last row', () => {
  it('Maybank: TOTAL DEBIT/CREDIT + ENDING BALANCE lines are skipped', async () => {
    const lines = [
      'BEGINNING BALANCE 1,000.00',
      '01/06 DUITNOW TO ALI 100.00- 900.00',
      'ALI BIN ABU *',
      '02/06 DUITNOW FR BETA 200.00+ 1,100.00',
      'BETA SDN BHD *',
      'JUMLAH KELUAR / TOTAL DEBIT 100.00',
      'JUMLAH MASUK / TOTAL CREDIT 200.00',
      '02/06 TOTAL DEBIT 100.00- 1,000.00',
      'BAKI AKHIR / ENDING BALANCE 1,100.00',
    ];
    const layout = {
      pageCount: 1,
      totalCharacters: 500,
      detectedBank: 'MAYBANK',
      detectedFormat: 'MAYBANK_TRILINGUAL_STATEMENT',
      pages: [
        {
          pageNumber: 1,
          rawText: `STATEMENT DATE : 30/06/26\n${lines.join('\n')}`,
          lines,
          tableLines: lines,
          metadataLines: [],
        },
      ],
    } as unknown as StructuredDocumentLayout;
    const inspection = {
      detectedBank: 'MAYBANK',
      detectedFormat: 'MAYBANK_TRILINGUAL_STATEMENT',
      statementDate: '30/06/26',
      suggestedMode: 'NATIVE_TEXT',
    } as unknown as DocumentInspectionResult;
    const r = await new MaybankAdapter().parse(layout, inspection);
    expect(r.transactions).toHaveLength(2);
    expect(r.totalDebitsCents).toBe(10000n);
    expect(r.totalCreditsCents).toBe(20000n);
    expect(r.transactions[1]?.description).not.toMatch(/TOTAL|ENDING BALANCE/i);
    expect(r.closingBalanceCents).toBe(110000n);
  });

  it('CSV: summary row at end is skipped, not counted, not a bad row', async () => {
    const csv = [
      'Date,Description,Amount',
      '2026-06-01,DUITNOW TO ALI,-100.00',
      '2026-06-02,DUITNOW FR BETA,200.00',
      '2026-06-02,TOTAL DEBIT,-100.00',
      ',TOTAL CREDIT,200.00',
      ',ENDING BALANCE,1100.00',
    ].join('\n');
    const r = await new CsvStatementParser().parse(csv);
    expect(r.transactions).toHaveLength(2);
    expect(r.totalDebitsCents).toBe(10000n);
    expect(r.totalCreditsCents).toBe(20000n);
    expect(r.skippedRows ?? []).toHaveLength(0);
  });

  it('real row with TOTAL in name is kept', async () => {
    const csv = [
      'Date,Description,Amount',
      '2026-06-01,TOTAL PAYMENT TO ALI,-100.00',
      '2026-06-02,GRAND TOTAL STORE,50.00',
    ].join('\n');
    const r = await new CsvStatementParser().parse(csv);
    expect(r.transactions).toHaveLength(2);
  });
});

describe('2 search precision: every word must match, money is exact', () => {
  async function seed() {
    const repo = new InMemoryBankingRepository();
    const acc = await repo.createBankAccount({
      tenantId: 't1',
      accountName: 'Main',
      institutionName: 'Maybank',
      accountNumberLast4: '5671',
      currency: 'MYR',
      ledgerAccountId: 'cash',
    } as never);
    const mk = (i: number, signed: bigint, desc: string, ref: string, cat?: string) =>
      ({
        tenantId: 't1',
        bankStatementId: 's1',
        bankAccountId: acc.id,
        transactionDate: '2026-06-01',
        direction: signed >= 0n ? 'CREDIT' : 'DEBIT',
        amountCents: signed,
        signedAmountCents: signed,
        rawDescription: desc,
        referenceNumber: ref,
        categorySuggestion: cat,
        sourceSequence: i,
        transactionHash: `h${i}`,
        status: 'PROPOSED',
      }) as never;
    await repo.createBankTransactions([
      mk(1, -12050n, 'DUITNOW TO ALI', 'REF12050999', '5020 - Subcontractor'),
      mk(2, -99900n, 'DUITNOW TO BETA', 'REF12050', '6010 - Software'),
      mk(3, 12050n, 'TRANSFER FR ALI', 'X1', '4010 - Sales'),
    ]);
    return repo;
  }

  it('multi-word search is AND across fields, not exact phrase', async () => {
    const repo = await seed();
    const list = await repo.listTransactions('t1', { search: 'ali duitnow' });
    expect(list.map((t) => t.rawDescription)).toEqual(['DUITNOW TO ALI']);
    expect(await repo.countTransactions!('t1', { search: 'ali duitnow' })).toBe(1);
  });

  it('money search RM120.50 matches exact amount only, not reference digits', async () => {
    const repo = await seed();
    const list = await repo.listTransactions('t1', { search: 'RM120.50' });
    expect(list).toHaveLength(2); // -120.50 and +120.50, not the 999.00 row
    expect(
      list.every((t) => t.signedAmountCents === 12050n || t.signedAmountCents === -12050n),
    ).toBe(true);
  });

  it('category search works (placeholder promises name or category)', async () => {
    const repo = await seed();
    const list = await repo.listTransactions('t1', { search: 'software' });
    expect(list.map((t) => t.rawDescription)).toEqual(['DUITNOW TO BETA']);
  });
});

describe('3+4+5 pattern follows search, Enter category guard, category saved on row', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let repo: InMemoryBankingRepository;
  const tenantId = 'tenant-qa';
  const userId = 'user-qa';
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

  async function seedRow(sign: 1 | -1, amountCents: number, payee: string) {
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
    return { tx: tx!, exc };
  }

  it('pattern preview + approve only take rows matching top search', async () => {
    await seedRow(1, 5000, 'DUITNOW FR ALI');
    await seedRow(1, 6000, 'TRANSFER FR BETA');
    const preview = await bank.getPatternBulkPreview(tenantId, {
      maxAmountCents: 10000,
      search: 'DUITNOW',
    } as never);
    const sales = preview.patterns.find((p) => p.pattern === 'MONEY_IN_SALES');
    expect(sales?.count).toBe(1);
    expect(sales?.totalAmountCents).toBe('5000');
    const res = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
      search: 'DUITNOW',
    } as never);
    expect(res.resolvedCount).toBe(1);
    const open = await repo.listExceptionItems(tenantId, { status: 'OPEN' });
    expect(open).toHaveLength(1);
    expect(open[0]?.reason).toContain('BETA');
  });

  it('money-in row cannot be approved as expense (stale Enter category)', async () => {
    const { exc } = await seedRow(1, 5000, 'DUITNOW FR ALI');
    await expect(
      bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: '5020',
      } as never),
    ).rejects.toThrow(/money in|Sales|Personal/i);
    const still = await repo.findExceptionItemById(tenantId, exc.id);
    expect(still?.status).toBe('OPEN');
  });

  it('money-out row cannot be approved as Sales', async () => {
    const { exc } = await seedRow(-1, 5000, 'DUITNOW TO ALI');
    await expect(
      bank.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: '4010',
      } as never),
    ).rejects.toThrow(/money out|expense|Personal/i);
  });

  it('picked category is saved on the bank row so All rows shows it', async () => {
    const { tx, exc } = await seedRow(-1, 5000, 'DUITNOW TO ALI');
    await bank.resolveException(tenantId, userId, exc.id, {
      status: 'RESOLVED',
      accountCode: '6010',
    } as never);
    const after = await repo.findBankTransactionById(tenantId, tx.id);
    expect(after?.status).toBe('RECONCILED');
    expect(after?.categorySuggestion).toMatch(/^6010/);
  });

  it('exception search count and list agree in memory repo', async () => {
    await seedRow(1, 5000, 'DUITNOW FR ALI');
    await seedRow(1, 6000, 'TRANSFER FR BETA');
    const list = await repo.listExceptionItems(tenantId, { status: 'OPEN', search: 'duitnow ali' });
    const count = await repo.countExceptionItems!(tenantId, {
      status: 'OPEN',
      search: 'duitnow ali',
    });
    expect(list).toHaveLength(1);
    expect(count).toBe(1);
  });
});

describe('7 delete paid invoice reverses books, then deletes', () => {
  it('paid invoice can be deleted and profit returns to zero', async () => {
    const audit = new AuditService(new InMemoryAuditRepository());
    const ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    const invoiceRepo = new InMemoryInvoiceRepository();
    const cpRepo = new InMemoryCounterpartyRepository();
    const svc = new InvoiceService(invoiceRepo, cpRepo, ledger, audit);
    const tenantId = 'tenant-inv';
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
    await svc.recordPayment(tenantId, 'u1', {
      counterpartyId: cp.id,
      paymentAccountId: cash!.id,
      paymentType: 'RECEIPT',
      paymentDate: '2026-12-02',
      amountCents: 10000n,
      paymentMethod: 'CASH',
      allocations: [{ invoiceId: inv.id, allocatedAmountCents: 10000n }],
    } as never);
    const paid = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(paid?.status).toBe('PAID');
    expect(paid?.amountDueCents).toBe(0n);

    const res = await svc.deleteInvoice(tenantId, 'u1', inv.id);
    expect(res.deleted).toBe(true);
    expect(await invoiceRepo.findInvoiceById(tenantId, inv.id)).toBeNull();
    const tb = await ledger.getTrialBalance(tenantId);
    // Reversals net every account back to zero.
    expect(tb.totalDebitCents).toBe(0n);
    expect(tb.totalCreditCents).toBe(0n);
  });
});
