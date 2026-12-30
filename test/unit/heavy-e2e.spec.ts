import { describe, expect, it } from 'vitest';

import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';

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
  const mk = (i: number, signed: bigint, status: string, desc: string) =>
    ({
      tenantId: 't1',
      bankStatementId: 's1',
      bankAccountId: acc.id,
      transactionDate: '2026-06-01',
      direction: signed >= 0n ? 'CREDIT' : 'DEBIT',
      amountCents: signed,
      signedAmountCents: signed,
      runningBalanceCents: 100000n + signed,
      rawDescription: desc,
      sourceSequence: i,
      transactionHash: `h${i}`,
      status,
    }) as never;
  const rows = await repo.createBankTransactions([
    mk(1, 100000n, 'RECONCILED', 'SAMPLE Customer INV-001'),
    mk(2, -60000n, 'RECONCILED', 'SAMPLE Rent'),
    mk(3, 80000n, 'PROPOSED', 'SAMPLE Customer B'),
    mk(4, -500n, 'PROPOSED', 'SAMPLE Bank Fee'),
  ]);
  // createBankTransactions forces UNRECONCILED; set statuses directly
  for (const [row, status] of [
    [rows[0], 'RECONCILED'],
    [rows[1], 'RECONCILED'],
    [rows[2], 'PROPOSED'],
    [rows[3], 'PROPOSED'],
  ] as const) {
    await repo.updateTransactionStatus('t1', row!.id, status as never);
  }
  return { repo, acc };
}

describe('heavy E2E totals + account summary', () => {
  it('aggregate totals cover all filtered rows, not one page', async () => {
    const { repo } = await seed();
    const totals = await repo.aggregateTransactions!('t1', { search: 'SAMPLE' });
    expect(totals.totalCount).toBe(4);
    expect(totals.inflowCents).toBe(180000n);
    expect(totals.outflowCents).toBe(60500n);
    expect(totals.netCents).toBe(119500n);
    expect(totals.reconciledCount).toBe(2);
  });

  it('search count and list agree (no off-by-one)', async () => {
    const { repo } = await seed();
    const count = await repo.countTransactions!('t1', { search: 'customer' });
    const list = await repo.listTransactions('t1', { search: 'customer', limit: 50 });
    expect(count).toBe(2);
    expect(list.length).toBe(count);
  });

  it('account summary: statement net vs approved net', async () => {
    const { repo, acc } = await seed();
    const summaries = await repo.getBankAccountSummaries!('t1');
    const s = summaries.get(acc.id)!;
    expect(s.statementNetCents).toBe(119500n);
    expect(s.approvedNetCents).toBe(40000n);
    expect(s.rowCount).toBe(4);
    expect(s.waitingCount).toBe(2);
  });
});
