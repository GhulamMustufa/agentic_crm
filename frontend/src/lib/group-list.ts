/**
 * Clean group list helpers: search, money in/out filter, quick chips,
 * show-first-10. Pure functions so they are unit-tested without the UI.
 * Safety rules live in group-approval.ts and on the server — unchanged.
 */
export const GROUP_PAGE_SIZE = 10;

export type GroupDirectionFilter = 'ALL' | 'INFLOW' | 'OUTFLOW';

export interface FilterableGroup {
  payee: string;
  direction: 'INFLOW' | 'OUTFLOW';
  category?: string;
  currency?: string;
  /** Distinct row amounts in the group (cents, absolute). */
  rowAmountsCents?: string[];
  /** More distinct amounts than listed; money match is unknown. */
  amountsTruncated?: boolean;
}

const GROUP_CURRENCY_CODES: Record<string, string> = {
  rm: 'MYR',
  myr: 'MYR',
  usd: 'USD',
  us$: 'USD',
  $: 'USD',
  eur: 'EUR',
  '€': 'EUR',
  gbp: 'GBP',
  '£': 'GBP',
  sgd: 'SGD',
  s$: 'SGD',
};

/**
 * Same money rules as server search: RM120 / 120.5 / -120.50 are
 * exact amounts, sign and currency respected. Returns null for a
 * plain text word.
 */
export function parseGroupMoneyWord(
  word: string,
): { amountCents: bigint; signedCents?: bigint; currency?: string } | null {
  const match = word.match(
    /^([+-]?)(rm|myr|usd|us\$|\$|eur|€|gbp|£|sgd|s\$)?([+-]?)([\d,]+(?:\.\d{1,2})?)([+-]?)(rm|myr|usd|eur|gbp|sgd)?$/i,
  );
  if (!match) return null;
  const [, signBefore, prefix, signAfterPrefix, amount, signAfter, suffix] = match;
  if (!amount || (prefix && suffix)) return null;
  const currencyWord = (prefix || suffix || '').toLowerCase();
  if (!currencyWord && !amount.includes('.') && !amount.includes(',')) return null;
  const signs = [signBefore, signAfterPrefix, signAfter].filter(Boolean);
  if (signs.length > 1) return null;
  const [wholeRaw, fractionRaw = ''] = amount.replace(/,/g, '').split('.');
  const amountCents =
    BigInt((wholeRaw || '0').replace(/^0+(?=\d)/, '')) * BigInt(100) +
    BigInt((fractionRaw + '00').slice(0, 2));
  return {
    amountCents,
    signedCents: signs[0] ? (signs[0] === '-' ? -amountCents : amountCents) : undefined,
    currency: currencyWord ? GROUP_CURRENCY_CODES[currencyWord] : undefined,
  };
}

export function filterGroups<T extends FilterableGroup>(
  groups: T[],
  search: string,
  direction: GroupDirectionFilter,
): T[] {
  const raw = search.trim();
  const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
  // Same caps as server: over-cap search matches nothing.
  if (raw.length > 200 || words.length > 8) return [];
  return groups.filter((g) => {
    if (direction !== 'ALL' && g.direction !== direction) return false;
    if (words.length === 0) return true;
    // Every word must match (same rule as server search). Money
    // words match a row amount in the group, not the group total
    // and not digits inside the payee name.
    const haystack = `${g.payee} ${g.category || ''}`.toLowerCase();
    return words.every((w) => {
      const money = parseGroupMoneyWord(w);
      if (!money) return haystack.includes(w);
      if (money.currency && g.currency && g.currency.toUpperCase() !== money.currency) {
        return false;
      }
      if (money.signedCents !== undefined) {
        const wantOutflow = money.signedCents < BigInt(0);
        if (wantOutflow !== (g.direction === 'OUTFLOW')) return false;
      }
      // Unknown row amounts (older server / truncated list) must
      // never hide a group the server already matched.
      if (!g.rowAmountsCents || g.amountsTruncated) return true;
      return g.rowAmountsCents.some((cents) => BigInt(cents) === money.amountCents);
    });
  });
}

export interface QuickChip {
  label: string;
  /** Account code to approve with, or null = open the category picker. */
  code: string | null;
}

/**
 * One-tap chips, direction-aware so money is never recorded backwards:
 * money in can be Sales or Personal; money out can be an Expense
 * (pick which one) or Personal. Sales is never offered for money out.
 */
export function quickChipsFor(direction: 'INFLOW' | 'OUTFLOW'): QuickChip[] {
  if (direction === 'INFLOW') {
    return [
      { label: 'Sales', code: '4010' },
      { label: 'Personal', code: '3020' },
    ];
  }
  return [
    { label: 'Expense…', code: null },
    { label: 'Personal', code: '3020' },
  ];
}

export function visibleGroups<T>(groups: T[], showAll: boolean): T[] {
  return showAll ? groups : groups.slice(0, GROUP_PAGE_SIZE);
}

/** Top page search, trimmed, sent to the clusters endpoint so
 *  "Approve in groups" follows the same search as the list below. */
export function topSearchForGroups(topSearch?: string): string {
  return (topSearch || '').trim();
}

/** Local fallback groups must match BOTH the top search and the
 *  group-box search (server groups are already top-search filtered). */
export function filterGroupsByTopAndOwn<T extends FilterableGroup>(
  groups: T[],
  topSearch: string,
  ownSearch: string,
  direction: GroupDirectionFilter,
): T[] {
  return filterGroups(
    filterGroups(groups, topSearchForGroups(topSearch), direction),
    ownSearch,
    'ALL',
  );
}

/** Filter-button count stays the overall total; search/status only
 *  narrows the list, it must not relabel "All rows (13,781)" to the
 *  filtered count. Falls back before overall loads. */
export function stableButtonCount(overallCount: number | undefined, filteredCount: number): number {
  return overallCount && overallCount > 0 ? overallCount : filteredCount;
}

/**
 * While shown groups/rows may be stale — a search still fetching,
 * placeholder (previous search) data on screen, first load, or the
 * top search just cleared/typed and not yet applied — approving
 * could approve rows the user is not looking at. Block every
 * approve/dismiss until fresh data lands, whatever the query is
 * (round 3: clearing the search left old searched groups live).
 * topQuery is kept for call-site clarity; it no longer unblocks.
 */
export function groupApproveBlocked(input: {
  isFetching: boolean;
  isPlaceholderData?: boolean;
  isLoading?: boolean;
  topQuery?: string;
}): boolean {
  return Boolean(input.isFetching || input.isPlaceholderData || input.isLoading);
}
