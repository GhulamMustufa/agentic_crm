import { describe, expect, it } from 'vitest';
import { summarizeProfit } from './profit-summary';

describe('summarizeProfit', () => {
  it('keeps the November sample numbers exact', () => {
    const summary = summarizeProfit({
      totalRevenueCents: '430000',
      totalExpenseCents: '94650',
      netIncomeCents: '335350',
    });
    expect(summary.moneyInCents).toBe(430000);
    expect(summary.moneyOutCents).toBe(94650);
    expect(summary.resultCents).toBe(335350);
    expect(summary.resultLabel).toBe('Profit');
    expect(summary.isLoss).toBe(false);
  });

  it('calls a negative result a Loss and shows it as a plain amount', () => {
    const summary = summarizeProfit({
      totalRevenueCents: 100000,
      totalExpenseCents: 150000,
      netIncomeCents: -50000,
    });
    expect(summary.resultLabel).toBe('Loss');
    expect(summary.isLoss).toBe(true);
    expect(summary.resultDisplayCents).toBe(50000);
  });

  it('zero is Profit of zero, not a loss', () => {
    const summary = summarizeProfit({
      totalRevenueCents: 0,
      totalExpenseCents: 0,
      netIncomeCents: 0,
    });
    expect(summary.resultLabel).toBe('Profit');
    expect(summary.isLoss).toBe(false);
  });

  it('bad or missing numbers become zero, never NaN', () => {
    const summary = summarizeProfit({
      totalRevenueCents: 'oops',
      totalExpenseCents: undefined,
      netIncomeCents: null,
    });
    expect(summary.moneyInCents).toBe(0);
    expect(summary.moneyOutCents).toBe(0);
    expect(summary.resultCents).toBe(0);
  });
});
