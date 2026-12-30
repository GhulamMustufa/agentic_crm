import { describe, expect, it } from 'vitest';
import { filterGroupsByTopAndOwn, stableButtonCount, topSearchForGroups } from './group-list';

const groups = [
  { payee: 'DUITNOW Ali', direction: 'INFLOW' as const, category: 'Sales' },
  { payee: 'DUITNOW Beta', direction: 'OUTFLOW' as const, category: 'Office' },
  { payee: 'Rent Co', direction: 'OUTFLOW' as const, category: 'Office' },
];

describe('groups follow top search', () => {
  it('trims top search for the clusters request', () => {
    expect(topSearchForGroups('  DUITNOW ')).toBe('DUITNOW');
    expect(topSearchForGroups('')).toBe('');
    expect(topSearchForGroups(undefined)).toBe('');
  });
  it('local groups must match BOTH top search and group search', () => {
    expect(filterGroupsByTopAndOwn(groups, 'duitnow', 'ali', 'ALL').map((g) => g.payee)).toEqual([
      'DUITNOW Ali',
    ]);
    expect(filterGroupsByTopAndOwn(groups, 'duitnow', '', 'ALL')).toHaveLength(2);
    expect(filterGroupsByTopAndOwn(groups, '', '', 'ALL')).toHaveLength(3);
  });
});

describe('stableButtonCount', () => {
  it('button count stays overall when search/filter narrows list', () => {
    expect(stableButtonCount(13781, 9341)).toBe(13781);
    expect(stableButtonCount(13779, 9340)).toBe(13779);
  });
  it('falls back to filtered count before overall loads', () => {
    expect(stableButtonCount(undefined, 50)).toBe(50);
    expect(stableButtonCount(0, 0)).toBe(0);
  });
});
