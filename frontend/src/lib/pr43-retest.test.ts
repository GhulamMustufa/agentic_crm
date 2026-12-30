import { describe, expect, it } from 'vitest';
import {
  backendStatusesForFilter,
  categoryDisplay,
  emptyStateKind,
  pruneFinishedQueue,
  sortedRate,
  staleCopyFix,
} from './heavy-e2e';

describe('PR43 retest fails', () => {
  it('Ready/Needs filters map to real backend statuses', () => {
    expect(backendStatusesForFilter('AI_MATCHED')).toEqual(['PROPOSED', 'MATCHED']);
    expect(backendStatusesForFilter('PENDING_REVIEW')).toEqual(['UNRECONCILED', 'FLAGGED']);
    expect(backendStatusesForFilter('RECONCILED')).toEqual(['RECONCILED']);
    expect(backendStatusesForFilter('ALL')).toEqual([]);
  });
  it('empty state: filter/search empty is not "no rows yet"', () => {
    expect(emptyStateKind({ total: 0, search: '', filter: 'ALL' })).toBe('no-rows');
    expect(emptyStateKind({ total: 0, search: '', filter: 'AI_MATCHED' })).toBe('no-match');
    expect(emptyStateKind({ total: 0, search: 'duitnow', filter: 'ALL' })).toBe('no-match');
  });
  it('sorted % uses overall denominator, not filtered', () => {
    expect(sortedRate(2, 13781)).toBe('0.0');
    expect(sortedRate(50, 100)).toBe('50.0');
    expect(sortedRate(0, 0)).toBe('0.0');
  });
  it('category shows booked/suggested, never bare 1010 cash', () => {
    expect(categoryDisplay({ code: '4010', name: 'Sales Revenue', booked: true })).toEqual({
      code: '4010',
      label: 'Sales Revenue',
    });
    expect(categoryDisplay({ code: '1010', name: 'Operating Cash', booked: false }).label).toBe(
      'Not categorised yet',
    );
    expect(categoryDisplay({}).label).toBe('Not categorised yet');
  });
  it('finished queue items auto-clear, running stay', () => {
    const items = [
      { id: '1', status: 'COMPLETED' },
      { id: '2', status: 'FAILED' },
      { id: '3', status: 'PROCESSING' },
      { id: '4', status: 'QUEUED' },
    ];
    expect(pruneFinishedQueue(items).map((i) => i.id)).toEqual(['3', '4']);
  });
  it('stale 100-page copy rewritten to 2000', () => {
    expect(staleCopyFix('Free statements can be up to 100 pages each')).toContain('2,000');
    expect(staleCopyFix('up to 100 pages')).not.toContain('100 pages');
  });
});
