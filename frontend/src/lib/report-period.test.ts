import { describe, expect, it } from 'vitest';
import { emptyReportMessage, reportHasMoney, sortPeriodsLatestFirst } from './report-period';

describe('sortPeriodsLatestFirst', () => {
  it('puts November 2026 before January 2026 and after December 2026', () => {
    const sorted = sortPeriodsLatestFirst([
      { id: '1', periodName: 'January 2026', startDate: '2026-01-01' },
      { id: '12', periodName: 'December 2026', startDate: '2026-12-01' },
      { id: '11', periodName: 'November 2026', startDate: '2026-11-01' },
      { id: '0', periodName: 'December 2025', startDate: '2025-12-01' },
    ]);
    expect(sorted.map((p) => p.periodName)).toEqual([
      'December 2026',
      'November 2026',
      'January 2026',
      'December 2025',
    ]);
  });
});

describe('reportHasMoney', () => {
  it('zero account rows are not money (empty December)', () => {
    expect(
      reportHasMoney({
        revenues: [{ amountCents: '0' }],
        expenses: [{ amountCents: 0 }],
        rows: [{ debitCents: '0', creditCents: '0' }],
      }),
    ).toBe(false);
  });
  it('November sample money counts', () => {
    expect(reportHasMoney({ revenues: [{ amountCents: '430000' }] })).toBe(true);
  });
  it('no rows at all is empty', () => {
    expect(reportHasMoney({})).toBe(false);
  });
});

describe('emptyReportMessage', () => {
  it('names the empty month', () => {
    expect(emptyReportMessage('December 2026').title).toContain('December 2026');
  });
  it('plain words when nothing recorded yet', () => {
    expect(emptyReportMessage().title).toBe('No money recorded yet');
  });
});
