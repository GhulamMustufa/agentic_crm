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
 * PR30 fast bulk approve (23 Dec 2026): 62 rows spun for a long time.
 * One server call for many groups, bulk reads/writes, balance once per
 * account+month, no loading every journal entry per row. Profit exact,
 * Undo exact, danger/mixed rules unchanged.
 */
describe('PR30 fast bulk approve', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let bankingRepo: InMemoryBankingRepository;
  let ledgerRepo: InMemoryLedgerRepository;
  let counterpartyRepo: InMemoryCounterpartyRepository;
  const tenantId = 'tenant-pr30';
  const userId = 'user-pr30';

  beforeEach(async () => {
    const audit = new AuditService(new InMemoryAuditRepository());
    ledgerRepo = new InMemoryLedgerRepository();
    ledger = new LedgerService(ledgerRepo, audit);
    bankingRepo = new InMemoryBankingRepository();
    counterpartyRepo = new InMemoryCounterpartyRepository();
    bank = new BankProcessingService(
      bankingRepo,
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

  /** Seed rows directly: groups of money-in rows, RM10.00 each. */
  async function seedGroups(groupSizes: number[], sign: 1 | -1 = 1) {
    const cash = await ledger.findAccountByCode(tenantId, '1010');
    const retained = await ledger.findAccountByCode(tenantId, '3999');
    const bankAccount = await bankingRepo.createBankAccount({
      tenantId,
      ledgerAccountId: cash!.id,
      accountName: 'Main Bank Account',
      institutionName: 'Sample Bank',
      accountType: 'CHECKING',
      currency: 'MYR',
      accountNumberLast4: '1234',
    });
    const statement = await bankingRepo.createBankStatement({
      tenantId,
      bankAccountId: bankAccount.id,
      fileName: 'sample.csv',
      fileSha256: `sha-${Math.random()}`,
      mimeType: 'text/csv',
      statementStartDate: '2026-11-01',
      statementEndDate: '2026-11-30',
      openingBalanceCents: 0n,
      closingBalanceCents: 0n,
      totalDebitsCents: 0n,
      totalCreditsCents: 0n,
    });
    const groups: Array<{ payee: string; exceptionIds: string[] }> = [];
    let seq = 0;
    for (let g = 0; g < groupSizes.length; g++) {
      const payee = `Sample Customer ${g + 1}`;
      const txs = await bankingRepo.createBankTransactions(
        Array.from({ length: groupSizes[g]! }, () => {
          seq++;
          return {
            tenantId,
            bankStatementId: statement.id,
            bankAccountId: bankAccount.id,
            transactionDate: `2026-11-${String((seq % 28) + 1).padStart(2, '0')}`,
            amountCents: 1000n,
            signedAmountCents: BigInt(sign * 1000),
            direction: sign > 0 ? ('CREDIT' as const) : ('DEBIT' as const),
            rawDescription: payee,
            transactionHash: `hash-${seq}-${Math.random()}`,
            sourceSequence: seq,
          };
        }),
      );
      const proposals = await bankingRepo.createProposals!(
        txs.map((tx) => ({
          tenantId,
          bankTransactionId: tx.id,
          proposalType: 'REVENUE_CLASSIFICATION' as const,
          debitAccountId: sign > 0 ? cash!.id : retained!.id,
          creditAccountId: sign > 0 ? retained!.id : cash!.id,
          amountCents: 1000n,
          confidenceScore: 0.45,
          evidence: [],
          rationale: 'Unsure',
          autoPostEligible: false,
        })),
      );
      const exceptions = await bankingRepo.createExceptionItems!(
        proposals.map((p) => ({
          tenantId,
          entityType: 'PROPOSAL' as const,
          entityId: p.id,
          exceptionType: 'EXTRACTION_UNCERTAIN' as const,
          severity: 'MEDIUM' as const,
          reason: 'Unsure (Confidence: 45%)',
          evidence: [{ rawDescription: payee }],
          proposedResolution: {
            proposalId: p.id,
            amountCents: '1000',
            signedAmountCents: String(sign * 1000),
            currency: 'MYR',
            suggestedDebitAccountId: p.debitAccountId,
            suggestedCreditAccountId: p.creditAccountId,
          },
        })),
      );
      groups.push({ payee, exceptionIds: exceptions.map((e) => e.id) });
    }
    return groups;
  }

  const approveGroups = (groups: Array<{ payee: string; exceptionIds: string[] }>, code: string) =>
    bank.resolveExceptionGroups(tenantId, userId, {
      groups: groups.map((g) => ({
        payee: g.payee,
        exceptionIds: g.exceptionIds,
        accountCode: code,
        categoryChosenByUser: true,
      })),
      rememberRule: true,
    });

  it('62 rows in 10 groups: one call, exact profit, no per-row journal scan, Undo exact', async () => {
    const groups = await seedGroups([7, 7, 6, 6, 6, 6, 6, 6, 6, 6]);
    let listEntriesCalls = 0;
    const original = ledgerRepo.listEntries.bind(ledgerRepo);
    ledgerRepo.listEntries = async (...args: Parameters<typeof original>) => {
      listEntriesCalls++;
      return original(...args);
    };

    const started = performance.now();
    const result = await approveGroups(groups, '4010');
    const elapsedMs = performance.now() - started;
    console.log(`[pr30] 62 rows approve: ${elapsedMs.toFixed(1)}ms`);
    expect(result.resolvedCount).toBe(62);
    expect(result.failedCount).toBe(0);
    expect(result.resolvedExceptionIds).toHaveLength(62);
    expect(listEntriesCalls).toBe(0);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(62000n);
    expect(pnl.netIncomeCents).toBe(62000n);
    // Rules learned for every group.
    for (const g of groups) {
      const cp = await counterpartyRepo.findByNormalizedName(tenantId, g.payee.toUpperCase());
      expect(cp?.defaultAccountId).toBeTruthy();
    }

    // Repeat submit never double-records.
    const again = await approveGroups(groups, '4010');
    expect(again.resolvedCount).toBe(0);
    expect((await ledger.getProfitAndLoss(tenantId)).totalRevenueCents).toBe(62000n);

    const undoStarted = performance.now();
    const undone = await bank.undoExceptionResolutions(tenantId, userId, {
      exceptionIds: result.resolvedExceptionIds,
    });
    console.log(`[pr30] 62 rows undo: ${(performance.now() - undoStarted).toFixed(1)}ms`);
    expect(undone.undoneCount).toBe(62);
    const after = await ledger.getProfitAndLoss(tenantId);
    expect(after.totalRevenueCents).toBe(0n);
    expect(after.netIncomeCents).toBe(0n);
    const open = await bank.listExceptions(tenantId, { status: 'OPEN' });
    expect(open).toHaveLength(62);
  });

  it.each([500, 3000])(
    '%i rows: exact profit in one call',
    async (rows) => {
      const perGroup = Math.ceil(rows / 10);
      const sizes = Array.from({ length: 10 }, (_, i) =>
        Math.max(0, Math.min(perGroup, rows - i * perGroup)),
      ).filter((n) => n > 0);
      const groups = await seedGroups(sizes);
      const started = performance.now();
      const result = await approveGroups(groups, '4010');
      console.log(`[pr30] ${rows} rows approve: ${(performance.now() - started).toFixed(1)}ms`);
      expect(result.resolvedCount).toBe(rows);
      expect(result.failedCount).toBe(0);
      expect((await ledger.getProfitAndLoss(tenantId)).totalRevenueCents).toBe(BigInt(rows * 1000));
    },
    60000,
  );

  it('mixed Personal groups (in + out) work in one call, profit unchanged', async () => {
    const inGroups = await seedGroups([3], 1);
    const outGroups = await seedGroups([2], -1);
    const result = await approveGroups([...inGroups, ...outGroups], '3020');
    expect(result.resolvedCount).toBe(5);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.totalExpenseCents).toBe(0n);
  });

  it('danger category blocked for whole call, nothing recorded', async () => {
    const groups = await seedGroups([4, 4]);
    await expect(approveGroups(groups, '3999')).rejects.toThrow(/category/i);
    expect((await ledger.getProfitAndLoss(tenantId)).totalRevenueCents).toBe(0n);
    expect(await bank.listExceptions(tenantId, { status: 'OPEN' })).toHaveLength(8);
  });

  it('Sales on money-out group blocked before any group records', async () => {
    const inGroups = await seedGroups([3], 1);
    const outGroups = await seedGroups([2], -1);
    await expect(approveGroups([...inGroups, ...outGroups], '4010')).rejects.toThrow(/money out/i);
    expect((await ledger.getProfitAndLoss(tenantId)).totalRevenueCents).toBe(0n);
    expect(await bank.listExceptions(tenantId, { status: 'OPEN' })).toHaveLength(5);
  });
});
