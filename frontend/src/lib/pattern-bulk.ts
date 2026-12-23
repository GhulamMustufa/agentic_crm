/**
 * Pattern bulk approve helpers (23 Dec 2026): first statement, almost
 * every name is new, so approve by pattern not name. Pure functions,
 * unit-tested. The server re-selects matching rows and enforces the
 * same rules — the client sends only pattern + limit + currency.
 */
export type PatternKind = 'MONEY_IN_SALES' | 'MONEY_OUT_EXPENSE' | 'OWN_NAME_PERSONAL';

/** Amount limit choices. Default in the card is 100. */
export const PATTERN_THRESHOLDS = [50, 100, 500] as const;

export function patternLabel(pattern: PatternKind): string {
  if (pattern === 'MONEY_IN_SALES') return 'Approve all as Sales';
  if (pattern === 'MONEY_OUT_EXPENSE') return 'Approve all as Expense';
  return 'Approve all as Personal';
}

export function patternTitle(pattern: PatternKind, limitLabel: string): string {
  if (pattern === 'MONEY_IN_SALES') return `Money in, under ${limitLabel}`;
  if (pattern === 'MONEY_OUT_EXPENSE') return `Money out, under ${limitLabel}`;
  return `Own name / own transfer, under ${limitLabel}`;
}

export function patternProfitWords(pattern: PatternKind): string {
  if (pattern === 'MONEY_IN_SALES') return 'Profit goes up';
  if (pattern === 'MONEY_OUT_EXPENSE') return 'Profit goes down';
  return 'Profit does not change';
}

/** Expense confirm stays blocked until a category is picked once. */
export function patternConfirmBlocked(pattern: PatternKind, expenseCode: string): boolean {
  return pattern === 'MONEY_OUT_EXPENSE' && !expenseCode;
}
