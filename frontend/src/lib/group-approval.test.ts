import { describe, expect, it } from 'vitest';
import { evaluateGroupSafety, GROUP_SAFE_MIN_CONFIDENCE } from './group-approval';

describe('evaluateGroupSafety', () => {
  it('blocks Retained Earnings at 45% (screenshot case)', () => {
    const r = evaluateGroupSafety({
      category: 'Retained Earnings',
      accountCode: '3999',
      minConfidence: 45,
    });
    expect(r.safe).toBe(false);
    expect(r.reason).toMatch(/what it was for/i);
  });

  it('blocks owner equity and unsure categories', () => {
    expect(
      evaluateGroupSafety({
        category: "Owner's Equity / Common Stock",
        accountCode: '3010',
        minConfidence: 99,
      }).safe,
    ).toBe(false);
    expect(evaluateGroupSafety({ category: 'General Expense', minConfidence: 99 }).safe).toBe(
      false,
    );
    expect(evaluateGroupSafety({ category: '', minConfidence: 99 }).safe).toBe(false);
  });

  it('blocks low or unknown confidence even with normal category', () => {
    expect(
      evaluateGroupSafety({ category: 'Software', accountCode: '6010', minConfidence: 89 }).safe,
    ).toBe(false);
    expect(evaluateGroupSafety({ category: 'Software', accountCode: '6010' }).safe).toBe(false);
  });

  it('allows normal category at threshold', () => {
    const r = evaluateGroupSafety({
      category: 'Software',
      accountCode: '6010',
      minConfidence: GROUP_SAFE_MIN_CONFIDENCE,
    });
    expect(r.safe).toBe(true);
  });

  it('uses lowest confidence, not average', () => {
    const r = evaluateGroupSafety({
      category: 'Software',
      accountCode: '6010',
      minConfidence: 45,
      averageConfidence: 95,
    });
    expect(r.safe).toBe(false);
  });
});
