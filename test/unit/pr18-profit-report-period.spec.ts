import { describe, it, expect, beforeEach } from 'vitest';

import { InMemoryAuditRepository } from '@/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '@/modules/audit/services/audit.service';
import { InMemoryLedgerRepository } from '@/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '@/modules/ledger/services/ledger.service';

/**
 * PR18: Profit report must show recorded money without hunting.
 * Demo bug (21 Dec 2026): fresh workspace, SAMPLE rows dated November 2026
 * approved, Profit report showed zero / "Current Calendar Month" only.
 * Root causes: setup seeded accounts but no fiscal periods (so posting
 * could not happen), and the report defaulted to the current month.
 */
describe('PR18 profit report period', () => {
  let ledger: LedgerService;
  const tenantId = '00000000-0000-0000-0000-000000000018';
  const userId = '00000000-0000-0000-0000-000000000099';

  beforeEach(async () => {
    ledger = new LedgerService(
      new InMemoryLedgerRepository(),
      new AuditService(new InMemoryAuditRepository()),
    );
    // Exactly what setup does today: seed accounts only.
    await ledger.seedStandardChartOfAccounts(tenantId);
  });

  async function postSale(date: string, cents: bigint) {
    const cash = await ledger.findAccountByCode(tenantId, '1010');
    const revenue = await ledger.findAccountByCode(tenantId, '4010');
    return ledger.postJournalEntry(tenantId, userId, {
      entryDate: date,
      description: `SAMPLE sale ${date}`,
      sourceType: 'BANK_RECONCILIATION',
      lines: [
        { accountId: cash!.id, debitCents: cents, creditCents: 0n },
        { accountId: revenue!.id, debitCents: 0n, creditCents: cents },
      ],
    });
  }

  it('fresh workspace: approving November rows posts, periods list, default report shows November', async () => {
    await postSale('2026-11-02', 250000n);
    await postSale('2026-11-14', 180000n);

    const periods = await ledger.listPeriods(tenantId);
    expect(periods.map((p) => p.periodName)).toContain('November 2026');

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(430000n);
    expect(pnl.netIncomeCents).toBe(430000n);
    expect(pnl.periodName).toBe('November 2026');
  });

  it('no data at all: default report is zero, not an error', async () => {
    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.totalExpenseCents).toBe(0n);
    expect(pnl.netIncomeCents).toBe(0n);
  });

  it('current month has data: default report stays on current month', async () => {
    const today = new Date().toISOString().split('T')[0]!;
    await postSale('2020-01-15', 11100n);
    await postSale(today, 22200n);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(22200n);
    const current = await ledger.getPeriodByDate(tenantId, today);
    expect(pnl.periodId).toBe(current!.id);
  });

  it('only past years have data: default report shows the latest year with money', async () => {
    await postSale('2024-06-10', 10000n);
    await postSale('2025-03-10', 30000n);

    const pnl = await ledger.getProfitAndLoss(tenantId);
    expect(pnl.totalRevenueCents).toBe(30000n);
    expect(pnl.periodName).toBe('March 2025');
  });

  it('explicit empty month stays empty (user choice is respected)', async () => {
    await postSale('2026-11-02', 250000n);
    const december = await ledger.getPeriodByDate(tenantId, '2026-12-15');
    const pnl = await ledger.getProfitAndLoss(tenantId, december!.id);
    expect(pnl.totalRevenueCents).toBe(0n);
    expect(pnl.periodName).toBe('December 2026');
  });

  it('closed month still blocks posting (auto-create never reopens)', async () => {
    await postSale('2026-11-02', 250000n);
    const november = await ledger.getPeriodByDate(tenantId, '2026-11-15');
    await ledger.closeAccountingPeriod(tenantId, userId, november!.id);
    await expect(postSale('2026-11-20', 1000n)).rejects.toThrow(/CLOSED|closed/);
  });

  it('trial balance and balance sheet defaults follow the same latest-with-money month', async () => {
    await postSale('2026-11-02', 250000n);
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(250000n);
    expect(tb.periodName).toBe('November 2026');
    const bs = await ledger.getBalanceSheet(tenantId);
    expect(bs.totalAssetsCents).toBe(250000n);
    expect(bs.periodName).toBe('November 2026');
  });
});
