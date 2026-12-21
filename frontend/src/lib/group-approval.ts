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
      reason: 'Suggested category is not safe for group approve. Pick a real category first.',
    };
  }
  if (
    typeof input.minConfidence !== 'number' ||
    input.minConfidence < GROUP_SAFE_MIN_CONFIDENCE
  ) {
    return {
      safe: false,
      reason: `Not sure enough for group approve (needs ${GROUP_SAFE_MIN_CONFIDENCE}%+ on every row). Pick a category first.`,
    };
  }
  return { safe: true };
}

/** Categories the user can pick once for a whole group. */
export const GROUP_CATEGORY_OPTIONS = [
  { code: '4010', name: 'Sales / customer income' },
  { code: '5010', name: 'Cost of goods / supplies' },
  { code: '5020', name: 'Subcontractor & freelancer fees' },
  { code: '6010', name: 'Software & subscriptions' },
  { code: '6020', name: 'Office & equipment' },
  { code: '6030', name: 'Bank & processing fees' },
  { code: '6040', name: 'Professional services' },
  { code: '6050', name: 'Travel, meals & entertainment' },
] as const;
