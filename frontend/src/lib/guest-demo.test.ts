import { describe, expect, it } from 'vitest';
import {
  SAMPLE_TRANSACTIONS,
  createDemoState,
  decideDemo,
  formatDemoAmount,
  summarizeDemo,
} from './guest-demo';

describe('guest demo sample data', () => {
  it('is clearly sample data with unique ids', () => {
    expect(SAMPLE_TRANSACTIONS.length).toBeGreaterThanOrEqual(5);
    const ids = SAMPLE_TRANSACTIONS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of SAMPLE_TRANSACTIONS) {
      expect(t.name.toLowerCase()).toContain('sample');
      expect(Number.isInteger(t.amountCents)).toBe(true);
      expect(t.amountCents).not.toBe(0);
    }
  });

  it('starts with every row waiting for a decision', () => {
    const state = createDemoState();
    const summary = summarizeDemo(SAMPLE_TRANSACTIONS, state);
    expect(summary.pending).toBe(SAMPLE_TRANSACTIONS.length);
    expect(summary.approved).toBe(0);
    expect(summary.rejected).toBe(0);
    expect(summary.allDecided).toBe(false);
  });
});

describe('decideDemo', () => {
  it('approves and rejects without changing the old state', () => {
    const start = createDemoState();
    const first = SAMPLE_TRANSACTIONS[0];
    const second = SAMPLE_TRANSACTIONS[1];
    const next = decideDemo(decideDemo(start, first.id, 'approved'), second.id, 'rejected');
    expect(start[first.id]).toBe('pending');
    expect(next[first.id]).toBe('approved');
    expect(next[second.id]).toBe('rejected');
  });

  it('lets the visitor change their mind, including back to waiting', () => {
    const id = SAMPLE_TRANSACTIONS[0].id;
    let state = decideDemo(createDemoState(), id, 'approved');
    state = decideDemo(state, id, 'rejected');
    expect(state[id]).toBe('rejected');
    state = decideDemo(state, id, 'pending');
    expect(state[id]).toBe('pending');
  });

  it('ignores an unknown id instead of inventing a row', () => {
    const start = createDemoState();
    expect(decideDemo(start, 'not-a-real-row', 'approved')).toBe(start);
    expect(decideDemo(start, '', 'approved')).toBe(start);
  });
});

describe('summarizeDemo', () => {
  it('counts only approved rows in the money totals', () => {
    const rows = [
      {
        id: 'a',
        dateLabel: '1 Dec',
        name: 'Sample A',
        note: '',
        amountCents: 10000,
        category: 'Sales',
      },
      {
        id: 'b',
        dateLabel: '2 Dec',
        name: 'Sample B',
        note: '',
        amountCents: -3000,
        category: 'Rent',
      },
      {
        id: 'c',
        dateLabel: '3 Dec',
        name: 'Sample C',
        note: '',
        amountCents: 5000,
        category: 'Sales',
      },
      {
        id: 'd',
        dateLabel: '4 Dec',
        name: 'Sample D',
        note: '',
        amountCents: -1000,
        category: 'Fees',
      },
    ];
    const summary = summarizeDemo(rows, {
      a: 'approved',
      b: 'approved',
      c: 'rejected',
      d: 'pending',
    });
    expect(summary).toEqual({
      pending: 1,
      approved: 2,
      rejected: 1,
      approvedInCents: 10000,
      approvedOutCents: 3000,
      netApprovedCents: 7000,
      allDecided: false,
    });
  });

  it('handles an empty list and missing decisions', () => {
    expect(summarizeDemo([], {})).toEqual({
      pending: 0,
      approved: 0,
      rejected: 0,
      approvedInCents: 0,
      approvedOutCents: 0,
      netApprovedCents: 0,
      allDecided: true,
    });
    const summary = summarizeDemo(SAMPLE_TRANSACTIONS, {});
    expect(summary.pending).toBe(SAMPLE_TRANSACTIONS.length);
  });

  it('reports allDecided only when no row is waiting', () => {
    let state = createDemoState();
    for (const t of SAMPLE_TRANSACTIONS) state = decideDemo(state, t.id, 'approved');
    expect(summarizeDemo(SAMPLE_TRANSACTIONS, state).allDecided).toBe(true);
  });
});

describe('formatDemoAmount', () => {
  it('formats money in and money out', () => {
    expect(formatDemoAmount(125000)).toBe('US$1,250.00');
    expect(formatDemoAmount(-4205)).toBe('-US$42.05');
    expect(formatDemoAmount(0)).toBe('US$0.00');
    expect(formatDemoAmount(5)).toBe('US$0.05');
    expect(formatDemoAmount(-5)).toBe('-US$0.05');
  });
});
