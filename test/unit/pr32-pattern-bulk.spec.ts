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

import type { ITenantRepository } from '../../src/modules/organization/domain/tenant.repository.interface';

/**
 * PR32 pattern bulk (23 Dec 2026): first statement, almost every name is
 * new, so approve by pattern not name. Server re-selects matching open
 * rows for the tenant — client sends only pattern + limit + category.
 * Big / danger-type / other-currency / other-tenant rows never included.
 * Danger suggestion (Retained Earnings) is never posted to: the user
 * pattern pick (Sales / Expense / Personal) is the recorded category.
 */
describe('PR32 pattern bulk approve', () => {
  let bank: BankProcessingService;
  let ledger: LedgerService;
  let bankingRepo: InMemoryBankingRepository;
  const tenantId = 'tenant-pr32';
  const userId = 'user-pr32';
  let seq = 0;

  const tenantRepoStub = {
    findTenantById: async (id: string) =>
      id === tenantId
        ? {
            id,
            slug: 'sample-co',
            legalName: 'Sample Trading Sdn Bhd',
            baseCurrency: 'MYR',
            timezone: 'Asia/Kuala_Lumpur',
            status: 'ACTIVE',
            createdAt: new Date(),
            updatedAt: new Date(),
            version: 1,
          }
        : null,
    listTenantMembers: async (id: string) =>
      id === tenantId
        ? [
            {
              id: 'mem-1',
              tenantId,
              userId,
              roleCode: 'OWNER',
              status: 'ACTIVE',
              createdAt: new Date(),
              updatedAt: new Date(),
              user: { id: userId, email: 'owner@example.com', fullName: 'Sample Owner' },
            },
          ]
        : [],
  } as unknown as ITenantRepository;

  beforeEach(async () => {
    const audit = new AuditService(new InMemoryAuditRepository());
    ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
    bankingRepo = new InMemoryBankingRepository();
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
      undefined,
      tenantRepoStub,
    );
    await ledger.seedStandardChartOfAccounts(tenantId);
    seq = 0;
  });

  interface RowSpec {
    amountCents: number;
    sign: 1 | -1;
    payee: string;
    currency?: string;
    exceptionType?: string;
    tenant?: string;
  }

  async function seedRows(specs: RowSpec[]): Promise<string[]> {
    const cash = await ledger.findAccountByCode(tenantId, '1010');
    const retained = await ledger.findAccountByCode(tenantId, '3999');
    const ids: string[] = [];
    // One bank account + statement per currency/tenant combo.
    const setups = new Map<string, { bankAccountId: string; statementId: string }>();
    for (const spec of specs) {
      const rowTenant = spec.tenant ?? tenantId;
      if (rowTenant !== tenantId) {
        await ledger.seedStandardChartOfAccounts(rowTenant);
      }
      const key = `${rowTenant}|${spec.currency ?? 'MYR'}`;
      if (!setups.has(key)) {
        const rowCash = await ledger.findAccountByCode(rowTenant, '1010');
        const bankAccount = await bankingRepo.createBankAccount({
          tenantId: rowTenant,
          ledgerAccountId: rowCash!.id,
          accountName: 'Main Bank Account',
          institutionName: 'Sample Bank',
          accountType: 'CHECKING',
          currency: spec.currency ?? 'MYR',
          accountNumberLast4: '1234',
        });
        const statement = await bankingRepo.createBankStatement({
          tenantId: rowTenant,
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
        setups.set(key, { bankAccountId: bankAccount.id, statementId: statement.id });
      }
      const setup = setups.get(key)!;
      seq++;
      const rowCash = await ledger.findAccountByCode(rowTenant, '1010');
      const rowRetained = await ledger.findAccountByCode(rowTenant, '3999');
      const [tx] = await bankingRepo.createBankTransactions([
        {
          tenantId: rowTenant,
          bankStatementId: setup.statementId,
          bankAccountId: setup.bankAccountId,
          transactionDate: '2026-11-10',
          amountCents: BigInt(spec.amountCents),
          signedAmountCents: BigInt(spec.sign * spec.amountCents),
          direction: spec.sign > 0 ? ('CREDIT' as const) : ('DEBIT' as const),
          rawDescription: spec.payee,
          transactionHash: `hash-${seq}-${Math.random()}`,
          sourceSequence: seq,
        },
      ]);
      const [proposal] = await bankingRepo.createProposals!([
        {
          tenantId: rowTenant,
          bankTransactionId: tx!.id,
          proposalType: 'REVENUE_CLASSIFICATION' as const,
          // Suggested category is Retained Earnings (danger) at 45% —
          // the real first-statement case. Pattern pick must override it.
          debitAccountId: spec.sign > 0 ? rowCash!.id : rowRetained!.id,
          creditAccountId: spec.sign > 0 ? rowRetained!.id : rowCash!.id,
          amountCents: BigInt(spec.amountCents),
          confidenceScore: 0.45,
          evidence: [],
          rationale: 'Unsure',
          autoPostEligible: false,
        },
      ]);
      const [exc] = await bankingRepo.createExceptionItems!([
        {
          tenantId: rowTenant,
          entityType: 'PROPOSAL' as const,
          entityId: proposal!.id,
          exceptionType: (spec.exceptionType ?? 'EXTRACTION_UNCERTAIN') as never,
          severity: 'MEDIUM' as const,
          reason: 'Unsure (Confidence: 45%)',
          evidence: [{ rawDescription: spec.payee }],
          proposedResolution: {
            proposalId: proposal!.id,
            amountCents: String(spec.amountCents),
            signedAmountCents: String(spec.sign * spec.amountCents),
            currency: spec.currency ?? 'MYR',
            suggestedDebitAccountId: proposal!.debitAccountId,
            suggestedCreditAccountId: proposal!.creditAccountId,
          },
        },
      ]);
      void cash;
      void retained;
      ids.push(exc!.id);
    }
    return ids;
  }

  it('preview: counts + totals per pattern, big/danger-type/other-currency excluded', async () => {
    await seedRows([
      { amountCents: 4000, sign: 1, payee: 'Sample Customer A' },
      { amountCents: 6000, sign: 1, payee: 'Sample Customer B' },
      { amountCents: 10000, sign: 1, payee: 'Sample Customer C' }, // = limit, big
      { amountCents: 25000, sign: 1, payee: 'Sample Customer D' }, // big
      { amountCents: 3000, sign: 1, payee: 'Sample Customer E', exceptionType: 'DUPLICATE' },
      { amountCents: 3000, sign: 1, payee: 'Sample Customer F', currency: 'USD' },
      { amountCents: 5000, sign: -1, payee: 'Sample Supplier A' },
      { amountCents: 2000, sign: -1, payee: 'Sample Trading' }, // own name
      { amountCents: 7000, sign: 1, payee: 'Sample Owner' }, // own name
      { amountCents: 4000, sign: 1, payee: 'Other Tenant Customer', tenant: 'tenant-other' },
    ]);

    const preview = await bank.getPatternBulkPreview(tenantId, { maxAmountCents: 10000 });
    const byKey = new Map(preview.patterns.map((p) => [`${p.pattern}|${p.currency}`, p]));

    const sales = byKey.get('MONEY_IN_SALES|MYR')!;
    expect(sales.count).toBe(2);
    expect(sales.totalAmountCents).toBe('10000');
    expect(sales.profitEffectCents).toBe('10000');

    const expense = byKey.get('MONEY_OUT_EXPENSE|MYR')!;
    expect(expense.count).toBe(1);
    expect(expense.totalAmountCents).toBe('5000');
    expect(expense.profitEffectCents).toBe('-5000');

    const personal = byKey.get('OWN_NAME_PERSONAL|MYR')!;
    expect(personal.count).toBe(2);
    expect(personal.totalAmountCents).toBe('9000');
    expect(personal.profitEffectCents).toBe('0');
    expect(preview.ownNameKnown).toBe(true);

    // Other currency shown separately, never mixed into MYR.
    expect(byKey.get('MONEY_IN_SALES|USD')!.count).toBe(1);
  });

  it('money in under limit as Sales: exact profit, big rows stay, Undo reverses', async () => {
    const ids = await seedRows([
      { amountCents: 4000, sign: 1, payee: 'Sample Customer A' },
      { amountCents: 6000, sign: 1, payee: 'Sample Customer B' },
      { amountCents: 25000, sign: 1, payee: 'Sample Customer D' },
      { amountCents: 5000, sign: -1, payee: 'Sample Supplier A' },
    ]);

    const result = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
    });
    expect(result.resolvedCount).toBe(2);
    expect(result.totalAmountCents).toBe('10000');
    expect(result.remainingCount).toBe(0);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(10000n);
    expect(pnl.netIncomeCents).toBe(10000n);

    // Big row + money-out row still open, one by one.
    const open = await bank.listExceptions(tenantId, { status: 'OPEN' });
    expect(open.map((e) => e.id).sort()).toEqual([ids[2], ids[3]].sort());

    // Repeat submit never double-records.
    const again = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
    });
    expect(again.resolvedCount).toBe(0);
    expect((await ledger.getProfitAndLoss(tenantId)).totalRevenueCents).toBe(10000n);

    const undone = await bank.undoExceptionResolutions(tenantId, userId, {
      exceptionIds: result.resolvedExceptionIds,
    });
    expect(undone.undoneCount).toBe(2);
    expect((await ledger.getProfitAndLoss(tenantId)).netIncomeCents).toBe(0n);
    expect(await bank.listExceptions(tenantId, { status: 'OPEN' })).toHaveLength(4);
  });

  it('Sales pattern can never record money out; wrong category blocked plain', async () => {
    await seedRows([{ amountCents: 5000, sign: -1, payee: 'Sample Supplier A' }]);
    // Client tries to force an expense category onto the Sales pattern.
    await expect(
      bank.resolvePatternBulk(tenantId, userId, {
        pattern: 'MONEY_IN_SALES',
        maxAmountCents: 10000,
        currency: 'MYR',
        accountCode: '6030',
      }),
    ).rejects.toThrow(/Sales/i);
    expect((await ledger.getProfitAndLoss(tenantId)).netIncomeCents).toBe(0n);
    expect(await bank.listExceptions(tenantId, { status: 'OPEN' })).toHaveLength(1);
  });

  it('money out as Expense needs a picked expense category; profit exact', async () => {
    await seedRows([
      { amountCents: 5000, sign: -1, payee: 'Sample Supplier A' },
      { amountCents: 3000, sign: -1, payee: 'Sample Supplier B' },
      { amountCents: 4000, sign: 1, payee: 'Sample Customer A' },
    ]);
    await expect(
      bank.resolvePatternBulk(tenantId, userId, {
        pattern: 'MONEY_OUT_EXPENSE',
        maxAmountCents: 10000,
        currency: 'MYR',
      }),
    ).rejects.toThrow(/what it was for/i);
    // Sales code on money-out pattern blocked.
    await expect(
      bank.resolvePatternBulk(tenantId, userId, {
        pattern: 'MONEY_OUT_EXPENSE',
        maxAmountCents: 10000,
        currency: 'MYR',
        accountCode: '4010',
      }),
    ).rejects.toThrow(/what it was for/i);
    // Personal code is not an expense category.
    await expect(
      bank.resolvePatternBulk(tenantId, userId, {
        pattern: 'MONEY_OUT_EXPENSE',
        maxAmountCents: 10000,
        currency: 'MYR',
        accountCode: '3020',
      }),
    ).rejects.toThrow(/what it was for/i);
    expect(await bank.listExceptions(tenantId, { status: 'OPEN' })).toHaveLength(3);

    const result = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_OUT_EXPENSE',
      maxAmountCents: 10000,
      currency: 'MYR',
      accountCode: '6030',
    });
    expect(result.resolvedCount).toBe(2);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalExpenseCents).toBe(8000n);
    expect(pnl.netIncomeCents).toBe(-8000n);
  });

  it('own name as Personal: in + out, profit no change, not eaten by Sales', async () => {
    await seedRows([
      { amountCents: 2000, sign: -1, payee: 'Sample Trading' },
      { amountCents: 7000, sign: 1, payee: 'Sample Owner' },
      { amountCents: 4000, sign: 1, payee: 'Sample Customer A' },
    ]);
    // Sales pattern must not take the own-name money-in row.
    const sales = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
    });
    expect(sales.resolvedCount).toBe(1);

    const personal = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'OWN_NAME_PERSONAL',
      maxAmountCents: 10000,
      currency: 'MYR',
    });
    expect(personal.resolvedCount).toBe(2);
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(4000n);
    expect(pnl.totalExpenseCents).toBe(0n);
    expect(pnl.netIncomeCents).toBe(4000n);
  });

  it('other tenant rows never selected', async () => {
    await seedRows([
      { amountCents: 4000, sign: 1, payee: 'Sample Customer A' },
      { amountCents: 4000, sign: 1, payee: 'Other Tenant Customer', tenant: 'tenant-other' },
    ]);
    const result = await bank.resolvePatternBulk(tenantId, userId, {
      pattern: 'MONEY_IN_SALES',
      maxAmountCents: 10000,
      currency: 'MYR',
    });
    expect(result.resolvedCount).toBe(1);
    expect(await bank.listExceptions('tenant-other', { status: 'OPEN' })).toHaveLength(1);
  });

  it('threshold over RM500 blocked plain; invalid pattern blocked', async () => {
    await expect(bank.getPatternBulkPreview(tenantId, { maxAmountCents: 50001 })).rejects.toThrow();
    await expect(
      bank.resolvePatternBulk(tenantId, userId, {
        pattern: 'EVERYTHING' as never,
        maxAmountCents: 10000,
        currency: 'MYR',
      }),
    ).rejects.toThrow();
  });

  it('cap: preview shows first 5,000-row round, rest stay for next round', async () => {
    await seedRows(
      Array.from({ length: 5001 }, (_, i) => ({
        amountCents: 1000,
        sign: 1 as const,
        payee: `Sample Customer ${i}`,
      })),
    );
    const preview = await bank.getPatternBulkPreview(tenantId, { maxAmountCents: 10000 });
    const sales = preview.patterns.find((x) => x.pattern === 'MONEY_IN_SALES')!;
    expect(sales.count).toBe(5001);
    expect(sales.batchCount).toBe(5000);
    expect(sales.batchTotalAmountCents).toBe('5000000');
    expect(preview.maxRowsPerApprove).toBe(5000);
  }, 60000);
});
