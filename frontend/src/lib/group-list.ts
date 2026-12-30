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
}

export function filterGroups<T extends FilterableGroup>(
  groups: T[],
  search: string,
  direction: GroupDirectionFilter,
): T[] {
  const q = search.trim().toLowerCase();
  return groups.filter((g) => {
    if (direction !== 'ALL' && g.direction !== direction) return false;
    if (!q) return true;
    return g.payee.toLowerCase().includes(q) || (g.category || '').toLowerCase().includes(q);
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
