import { describe, expect, it } from 'vitest';
import {
  chunkIds,
  formatProgressDetail,
  groupExceptionsForApproval,
  plainUploadError,
} from './upload-progress';

describe('plainUploadError', () => {
  it('gives plain next step for too many pages (new 2000 limit)', () => {
    expect(plainUploadError('PDF has 2500 pages, exceeds limit')).toContain('2,000 pages');
    expect(plainUploadError('PDF has 2500 pages')).toContain('CSV');
  });
  it('separates locked, scanned and damaged files', () => {
    expect(plainUploadError('encrypted: password required')).toContain('password');
    expect(plainUploadError('no extractable text, scanned image PDF')).toContain('scanned');
    expect(plainUploadError('corrupt PDF: invalid xref')).toContain('damaged');
  });
  it('never shows hashes or ids', () => {
    const out = plainUploadError('failed abcdef0123456789abcdef0123456789abcdef01 row');
    expect(out).not.toContain('abcdef0123456789');
  });
});

describe('formatProgressDetail', () => {
  it('shows pages and parts when backend sends them', () => {
    expect(
      formatProgressDetail({ pagesDone: 250, totalPages: 1275, batchesDone: 10, totalBatches: 51 }),
    ).toBe('Page 250 of 1,275 · part 10 of 51');
  });
  it('shows early results while large file still reading', () => {
    expect(formatProgressDetail({ pagesDone: 250, totalPages: 1275, rowsSoFar: 2700 })).toBe(
      'Page 250 of 1,275 · First results ready — 2,700 rows so far',
    );
  });
  it('accepts alias field names and hides missing data', () => {
    expect(formatProgressDetail({ page: 5, pageCount: 20 })).toBe('Page 5 of 20');
    expect(formatProgressDetail(undefined)).toBe('');
    expect(formatProgressDetail({ percent: 40 })).toBe('');
  });
});

describe('groupExceptionsForApproval', () => {
  const item = (id: string, payee: string, amount: number, type = 'UNKNOWN_TRANSACTION') => ({
    id,
    cleanPayee: payee,
    suggestedCategory: '6010 - Software',
    suggestedAccountCode: '6010',
    amount,
    currency: 'MYR',
    direction: 'OUTFLOW' as const,
    type,
  });
  it('groups same payee + category with count and total, skips singles and risky types', () => {
    const groups = groupExceptionsForApproval([
      item('1', 'Grab', 10),
      item('2', 'Grab', 15.5),
      item('3', 'Solo', 9),
      item('4', 'Grab', 99, 'DUPLICATE_TRANSACTION'),
      item('5', 'Grab', 99, 'DUPLICATE_TRANSACTION'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ payee: 'Grab', count: 2, totalAmount: 25.5 });
    expect(groups[0].exceptionIds).toEqual(['1', '2']);
  });
});

describe('chunkIds', () => {
  it('splits into backend-sized chunks of 200', () => {
    const ids = Array.from({ length: 450 }, (_, i) => String(i));
    expect(chunkIds(ids).map((c) => c.length)).toEqual([200, 200, 50]);
  });
});
