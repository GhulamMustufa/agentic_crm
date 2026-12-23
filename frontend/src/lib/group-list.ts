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
