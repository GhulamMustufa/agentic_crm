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

describe('round2 groups money search parity', () => {
  const moneyGroups = [
    {
      payee: 'DUITNOW Ali',
      direction: 'OUTFLOW' as const,
      category: 'Office',
      currency: 'MYR',
      rowAmountsCents: ['12050', '99900'],
    },
    {
      payee: 'DUITNOW Beta',
      direction: 'INFLOW' as const,
      category: 'Sales',
      currency: 'MYR',
      rowAmountsCents: ['12050'],
    },
    {
      payee: 'Rent Co',
      direction: 'OUTFLOW' as const,
      category: 'Office',
      currency: 'USD',
      rowAmountsCents: ['12000'],
    },
  ];
  it('RM120 / 120.5 match row amounts, sign and currency respected', async () => {
    const { filterGroups: fg } = await import('./group-list');
    expect(fg(moneyGroups, 'RM120.50', 'ALL').map((g) => g.payee)).toEqual([
      'DUITNOW Ali',
      'DUITNOW Beta',
    ]);
    expect(fg(moneyGroups, '-120.5', 'ALL').map((g) => g.payee)).toEqual(['DUITNOW Ali']);
    expect(fg(moneyGroups, 'RM120', 'ALL')).toEqual([]);
    expect(fg(moneyGroups, '$120', 'ALL').map((g) => g.payee)).toEqual(['Rent Co']);
    expect(fg(moneyGroups, 'duitnow RM120.50', 'ALL')).toHaveLength(2);
  });
  it('unknown row amounts never hide a server-matched group', async () => {
    const { filterGroups: fg } = await import('./group-list');
    const unknown = [{ payee: 'DUITNOW Ali', direction: 'OUTFLOW' as const, category: 'Office' }];
    expect(fg(unknown, 'RM120.50', 'ALL')).toHaveLength(1);
  });
});
