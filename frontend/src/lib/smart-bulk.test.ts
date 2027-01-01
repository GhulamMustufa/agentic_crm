import { describe, expect, it } from 'vitest';
import { bulkActionsFor, selectionSummary } from './smart-bulk';

const inflow = (payee: string, count: number, totalAmount: number) => ({
  key: payee,
  payee,
  direction: 'INFLOW' as const,
  count,
  totalAmount,
  currency: 'MYR',
});
const outflow = (payee: string, count: number, totalAmount: number) => ({
  ...inflow(payee, count, totalAmount),
  direction: 'OUTFLOW' as const,
});

describe('selectionSummary', () => {
  it('totals groups, rows and money for the confirm modal', () => {
    const s = selectionSummary([inflow('A', 8, 120.5), inflow('B', 3, 79.5)]);
    expect(s).toMatchObject({
      groups: 2,
      rows: 11,
      totalAmount: 200,
      direction: 'INFLOW',
      currency: 'MYR',
      mixedCurrency: false,
    });
  });
  it('empty selection is null direction, zero totals', () => {
    expect(selectionSummary([])).toMatchObject({ groups: 0, rows: 0, direction: null });
  });
  it('mixed direction and mixed currency are flagged, never hidden', () => {
    const s = selectionSummary([inflow('A', 1, 10), { ...outflow('B', 1, 5), currency: 'USD' }]);
    expect(s.direction).toBe('MIXED');
    expect(s.mixedCurrency).toBe(true);
  });
});

describe('bulkActionsFor', () => {
  it('money in only: Sales + other money in pick + Personal, never Expense', () => {
    const actions = bulkActionsFor(selectionSummary([inflow('A', 2, 10)]));
    expect(actions.map((a) => a.label)).toEqual([
      'Approve as Sales',
      'Approve as other money in…',
      'Approve as Personal',
    ]);
    expect(actions[0].code).toBe('4010');
    expect(actions[1]).toMatchObject({ code: null, pickDirection: 'INFLOW' });
    expect(actions[2].code).toBe('3020');
  });
  it('money out only: Expense pick + Personal, never Sales', () => {
    const actions = bulkActionsFor(selectionSummary([outflow('A', 2, 10)]));
    expect(actions.map((a) => a.label)).toEqual(['Approve as Expense…', 'Approve as Personal']);
    expect(actions[0].code).toBeNull();
  });
  it('mixed direction: Personal only (split per group server-side), no Sales/Expense', () => {
    const actions = bulkActionsFor(selectionSummary([inflow('A', 1, 10), outflow('B', 1, 5)]));
    expect(actions.map((a) => a.code)).toEqual(['3020']);
  });
  it('empty or mixed currency: no actions', () => {
    expect(bulkActionsFor(selectionSummary([]))).toEqual([]);
    expect(
      bulkActionsFor(
        selectionSummary([inflow('A', 1, 10), { ...inflow('B', 1, 5), currency: 'USD' }]),
      ),
    ).toEqual([]);
  });
});
