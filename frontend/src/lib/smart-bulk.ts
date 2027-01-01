/**
 * Smart bulk approve helpers (23 Dec 2026): select many groups, approve
 * once as Sales (money in only) / Personal / Expense (money out only).
 * Pure functions, unit-tested. The server enforces the same direction
 * rules and never mixes money in/out in one bulk call — a mixed
 * Personal selection is sent as one call per group.
 */
export interface SelectableGroup {
  key: string;
  direction: 'INFLOW' | 'OUTFLOW';
  count: number;
  totalAmount: number;
  currency: string;
}

export interface SelectionSummary {
  groups: number;
  rows: number;
  totalAmount: number;
  direction: 'INFLOW' | 'OUTFLOW' | 'MIXED' | null;
  currency: string | null;
  mixedCurrency: boolean;
}

export function selectionSummary(groups: SelectableGroup[]): SelectionSummary {
  const directions = new Set(groups.map((g) => g.direction));
  const currencies = new Set(groups.map((g) => g.currency));
  return {
    groups: groups.length,
    rows: groups.reduce((sum, g) => sum + g.count, 0),
    totalAmount: groups.reduce((sum, g) => sum + g.totalAmount, 0),
    direction: groups.length === 0 ? null : directions.size > 1 ? 'MIXED' : groups[0].direction,
    currency: currencies.size === 1 ? groups[0].currency : null,
    mixedCurrency: currencies.size > 1,
  };
}

export interface BulkAction {
  label: string;
  /** Account code, or null = pick what it was for first (direction list). */
  code: string | null;
  /** When code is null, which direction list the confirm picker shows. */
  pickDirection?: 'INFLOW' | 'OUTFLOW';
}

export function bulkActionsFor(summary: SelectionSummary): BulkAction[] {
  if (summary.groups === 0 || summary.mixedCurrency) return [];
  const personal: BulkAction = { label: 'Approve as Personal', code: '3020' };
  if (summary.direction === 'INFLOW') {
    return [
      { label: 'Approve as Sales', code: '4010' },
      { label: 'Approve as other money in…', code: null, pickDirection: 'INFLOW' },
      personal,
    ];
  }
  if (summary.direction === 'OUTFLOW') {
    return [{ label: 'Approve as Expense…', code: null, pickDirection: 'OUTFLOW' }, personal];
  }
  // Mixed money in + out: Personal only. Sales/Expense would record
  // some rows backwards.
  return [personal];
}
