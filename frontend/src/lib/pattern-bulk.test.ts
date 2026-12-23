import { describe, it, expect } from 'vitest';

import {
  PATTERN_THRESHOLDS,
  patternLabel,
  patternProfitWords,
  patternConfirmBlocked,
  type PatternKind,
} from './pattern-bulk';

/**
 * PR32 pattern bulk display rules: approve by pattern, not name.
 * Easy words, profit effect before confirm, expense needs a pick.
 */
describe('pattern bulk display rules', () => {
  it('threshold choices are 50 / 100 / 500, default 100 in the card', () => {
    expect(PATTERN_THRESHOLDS).toEqual([50, 100, 500]);
  });

  it('button labels say exactly what happens', () => {
    expect(patternLabel('MONEY_IN_SALES')).toBe('Approve all as Sales');
    expect(patternLabel('MONEY_OUT_EXPENSE')).toBe('Approve all as Expense');
    expect(patternLabel('OWN_NAME_PERSONAL')).toBe('Approve all as Personal');
  });

  it('profit words per pattern', () => {
    expect(patternProfitWords('MONEY_IN_SALES')).toBe('Profit goes up');
    expect(patternProfitWords('MONEY_OUT_EXPENSE')).toBe('Profit goes down');
    expect(patternProfitWords('OWN_NAME_PERSONAL')).toBe('Profit does not change');
  });

  it('confirm blocked until expense category picked; others ready', () => {
    const kinds: PatternKind[] = ['MONEY_IN_SALES', 'MONEY_OUT_EXPENSE', 'OWN_NAME_PERSONAL'];
    for (const kind of kinds) {
      expect(patternConfirmBlocked(kind, '')).toBe(kind === 'MONEY_OUT_EXPENSE');
      expect(patternConfirmBlocked(kind, '6030')).toBe(false);
    }
  });
});
