/**
 * Safe 1-tap group approval rules (display side).
 * The server enforces the same rules — this only decides what the UI offers.
 * A group is safe for 1-tap approve only when every row is at least 90% sure
 * (lowest row, not average) and the suggested category is a normal
 * income/expense category. Retained Earnings / owner / unsure categories
 * must never be bulk-approved: the user picks a real category first.
 */
export const GROUP_SAFE_MIN_CONFIDENCE = 90;

const DANGER_CODES = new Set(['3010', '3999']);
const DANGER_NAME =
  /retained earnings|owner'?s? equity|common stock|opening balance|suspense|uncategor|general expense|general operating expense/i;

export interface GroupSafetyInput {
  category?: string;
  accountCode?: string;
  /** Lowest confidence in the group, 0-100. Unknown = not safe. */
  minConfidence?: number;
  averageConfidence?: number;
}

export interface GroupSafety {
  safe: boolean;
  reason?: string;
}

export function isDangerCategory(category?: string, accountCode?: string): boolean {
  const code = (accountCode || '').trim();
  if (DANGER_CODES.has(code)) return true;
  const name = (category || '').trim();
  if (!name) return true;
  return DANGER_NAME.test(name);
}

export function evaluateGroupSafety(input: GroupSafetyInput): GroupSafety {
  if (isDangerCategory(input.category, input.accountCode)) {
    return {
      safe: false,
      reason: 'Not sure yet — pick what it was for first.',
    };
  }
  if (typeof input.minConfidence !== 'number' || input.minConfidence < GROUP_SAFE_MIN_CONFIDENCE) {
    return {
      safe: false,
      reason: `Not sure enough for group approve (needs ${GROUP_SAFE_MIN_CONFIDENCE}%+ on every row). Pick what it was for first.`,
    };
  }
  return { safe: true };
}

import { categoriesForDirection, STANDARD_CATEGORIES } from './categories';

/** All pickable choices (label lookup). Pickers must use the
 * direction list below, never this full list. */
export const GROUP_CATEGORY_OPTIONS = STANDARD_CATEGORIES.map((c) => ({
  code: c.code,
  name: c.name,
}));

/**
 * Choices for one group, by money direction (round 2):
 * money in = 4010-4040 + customer paid invoice (1200) + Personal;
 * money out = expense codes + Personal. Nothing else is offered.
 */
export function groupCategoryOptionsForDirection(direction: 'INFLOW' | 'OUTFLOW') {
  return categoriesForDirection(direction).map((c) => ({ code: c.code, name: c.name }));
}
