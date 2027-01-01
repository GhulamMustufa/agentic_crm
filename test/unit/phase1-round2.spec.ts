import { describe, it, expect } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { ADMIN_CLEAR_ORDER } from '../../src/modules/admin/services/admin.service';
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
import { CLEAR_ORDER } from '../../src/modules/organization/services/workspace-clear.service';

/**
 * Round 2 strict gate (31 Dec 2026):
 * - Clear-all keeps audit history / hash chain (safe default).
 * - Group approve direction: money-in codes never post on money-out
 *   rows and the other way, every pickable code, server side.
 */
describe('R2-4 clear-all keeps audit history', () => {
  it('workspace clear order has no auditEvent, still clears books/rules', () => {
    expect(CLEAR_ORDER).not.toContain('auditEvent');
    expect(CLEAR_ORDER).toContain('counterparty');
    expect(CLEAR_ORDER).toContain('journalEntry');
  });
  it('admin clear is a separate list and also keeps audit', () => {
    expect(ADMIN_CLEAR_ORDER).not.toContain('auditEvent');
    expect(ADMIN_CLEAR_ORDER).toContain('bankStatement');
  });
});

const INFLOW_CODES = ['4010', '4020', '4030', '4040', '1200', '3020'];
const OUTFLOW_CODES = [
  '5010',
  '5020',
  '6010',
  '6020',
  '6030',
  '6040',
  '6050',
  '6060',
  '6070',
  '6080',
  '6090',
  '3020',
];

async function seedOneRow(sign: 1 | -1) {
  const tenantId = `tenant-r2-${sign}-${Math.random().toString(36).slice(2)}`;
  const audit = new AuditService(new InMemoryAuditRepository());
  const ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
  const bankingRepo = new InMemoryBankingRepository();
  const bank = new BankProcessingService(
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
  const cash = await ledger.findAccountByCode(tenantId, '1010');
  const retained = await ledger.findAccountByCode(tenantId, '3999');
  const bankAccount = await bankingRepo.createBankAccount({
    tenantId,
    ledgerAccountId: cash!.id,
    accountName: 'Main',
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
  const txs = await bankingRepo.createBankTransactions([
    {
      tenantId,
      bankStatementId: statement.id,
      bankAccountId: bankAccount.id,
      transactionDate: '2026-11-02',
      amountCents: 1000n,
      signedAmountCents: BigInt(sign * 1000),
      direction: sign > 0 ? ('CREDIT' as const) : ('DEBIT' as const),
      rawDescription: 'Sample Name',
      transactionHash: `hash-${Math.random()}`,
      sourceSequence: 1,
    },
  ]);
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
      evidence: [{ rawDescription: 'Sample Name' }],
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
  const approve = (code: string) =>
    bank.resolveExceptionGroups(tenantId, 'user-r2', {
      groups: [
        {
          payee: 'Sample Name',
          exceptionIds: exceptions.map((e) => e.id),
          accountCode: code,
          categoryChosenByUser: true,
        },
      ],
      rememberRule: false,
    });
  return { bank, tenantId, approve };
}

describe('R2-3 server group direction, every code both ways', () => {
  it.each(INFLOW_CODES)('money-in code %s approves money-in row', async (code) => {
    const { approve } = await seedOneRow(1);
    await expect(approve(code)).resolves.toMatchObject({ resolvedCount: 1 });
  });
  it.each(INFLOW_CODES.filter((c) => c !== '3020'))(
    'money-in code %s is blocked on money-out row',
    async (code) => {
      const { approve } = await seedOneRow(-1);
      await expect(approve(code)).rejects.toThrow(/nothing was recorded/i);
    },
  );
  it.each(OUTFLOW_CODES)('money-out code %s approves money-out row', async (code) => {
    const { approve } = await seedOneRow(-1);
    await expect(approve(code)).resolves.toMatchObject({ resolvedCount: 1 });
  });
  it.each(OUTFLOW_CODES.filter((c) => c !== '3020'))(
    'money-out code %s is blocked on money-in row',
    async (code) => {
      const { approve } = await seedOneRow(1);
      await expect(approve(code)).rejects.toThrow(/nothing was recorded/i);
    },
  );
  it.each(['4010', '4020', '4030', '4040', '1200', '3020'])(
    'pattern money-out expense rejects non-expense code %s',
    async (code) => {
      const { bank, tenantId } = await seedOneRow(-1);
      await expect(
        bank.resolvePatternBulk(tenantId, 'user-r2', {
          pattern: 'MONEY_OUT_EXPENSE',
          maxAmountCents: 10000,
          currency: 'MYR',
          accountCode: code,
        }),
      ).rejects.toThrow(/nothing was recorded/i);
    },
  );
});
