import { describe, expect, it } from 'vitest';
import { filterGroups, quickChipsFor, visibleGroups, GROUP_PAGE_SIZE } from './group-list';

const groups = [
  { payee: 'Alpha Shop', direction: 'INFLOW' as const, category: 'Retained Earnings' },
  { payee: 'beta rent', direction: 'OUTFLOW' as const, category: 'Office' },
  { payee: 'Gamma Sales', direction: 'INFLOW' as const, category: 'Sales Revenue' },
];

describe('filterGroups', () => {
  it('searches payee case-insensitively', () => {
    expect(filterGroups(groups, 'BETA', 'ALL').map((g) => g.payee)).toEqual(['beta rent']);
  });
  it('filters money in / out', () => {
    expect(filterGroups(groups, '', 'INFLOW')).toHaveLength(2);
    expect(filterGroups(groups, '', 'OUTFLOW')).toHaveLength(1);
  });
  it('combines search and direction, empty result ok', () => {
    expect(filterGroups(groups, 'alpha', 'OUTFLOW')).toEqual([]);
  });
});

describe('quickChipsFor', () => {
  it('money in: Sales + Personal, never Expense', () => {
    const chips = quickChipsFor('INFLOW');
    expect(chips.map((c) => c.label)).toEqual(['Sales', 'Personal']);
    expect(chips[0].code).toBe('4010');
    expect(chips[1].code).toBe('3020');
  });
  it('money out: Expense pick + Personal, never Sales', () => {
    const chips = quickChipsFor('OUTFLOW');
    expect(chips.map((c) => c.label)).toEqual(['Expense…', 'Personal']);
    expect(chips[0].code).toBeNull();
    expect(chips[1].code).toBe('3020');
  });
});

describe('visibleGroups', () => {
  it('shows 10 first, rest on see more', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ payee: `P${i}` }));
    expect(GROUP_PAGE_SIZE).toBe(10);
    expect(visibleGroups(many, false)).toHaveLength(10);
    expect(visibleGroups(many, true)).toHaveLength(25);
  });
});
