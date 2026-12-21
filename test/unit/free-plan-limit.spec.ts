import { describe, expect, it } from 'vitest';

import {
  FREE_MONTHLY_STATEMENT_LIMIT,
  FREE_MAX_PDF_PAGES,
  SAMPLE_STATEMENT_SHA256,
  freeLimitReachedMessage,
  freePageLimitMessage,
  getFreePlanUsage,
  isSampleStatement,
  klMonthWindow,
} from '../../src/modules/banking/services/free-plan-limit';

const stmt = (over: Record<string, unknown> = {}) => ({
  tenantId: 't1',
  fileName: 'maybank.pdf',
  fileSha256: 'a'.repeat(64),
  status: 'PARSED',
  createdAt: new Date('2026-12-10T04:00:00Z'),
  ...over,
});

describe('free plan limit', () => {
  it('constants are 5/month and 100 pages', () => {
    expect(FREE_MONTHLY_STATEMENT_LIMIT).toBe(5);
    expect(FREE_MAX_PDF_PAGES).toBe(100);
  });

  it('5th ok, 6th blocked (remaining math)', () => {
    const four = Array.from({ length: 4 }, (_, i) => stmt({ fileSha256: String(i).repeat(64) }));
    expect(getFreePlanUsage(four as never, 't1', new Date('2026-12-15T00:00:00Z')).remaining).toBe(
      1,
    );
    const five = [...four, stmt({ fileSha256: '9'.repeat(64) })];
    const usage = getFreePlanUsage(five as never, 't1', new Date('2026-12-15T00:00:00Z'));
    expect(usage.used).toBe(5);
    expect(usage.remaining).toBe(0);
    expect(freeLimitReachedMessage()).toContain('5 free statements');
  });

  it('failed and processing do not count; reconciled counts', () => {
    const rows = [
      stmt({ status: 'FAILED' }),
      stmt({ status: 'PROCESSING', fileSha256: 'b'.repeat(64) }),
      stmt({ status: 'RECONCILED', fileSha256: 'c'.repeat(64) }),
    ];
    expect(getFreePlanUsage(rows as never, 't1', new Date('2026-12-15T00:00:00Z')).used).toBe(1);
  });

  it('sample does not count (exact hash), renamed real file counts', () => {
    expect(isSampleStatement('sample-statement.csv', SAMPLE_STATEMENT_SHA256)).toBe(true);
    expect(isSampleStatement('sample-statement.csv', 'd'.repeat(64))).toBe(false);
    const rows = [stmt({ fileName: 'sample-statement.csv', fileSha256: SAMPLE_STATEMENT_SHA256 })];
    expect(getFreePlanUsage(rows as never, 't1', new Date('2026-12-15T00:00:00Z')).used).toBe(0);
  });

  it('tenant isolation: other tenant rows never count', () => {
    const rows = Array.from({ length: 5 }, () => stmt({ tenantId: 'other' }));
    expect(getFreePlanUsage(rows as never, 't1', new Date('2026-12-15T00:00:00Z')).used).toBe(0);
  });

  it('month reset uses Kuala Lumpur month boundary', () => {
    // 2026-12-31 17:30 UTC = 2027-01-01 01:30 KL -> new month
    const w = klMonthWindow(new Date('2026-12-31T17:30:00Z'));
    expect(w.start.toISOString()).toBe('2026-12-31T16:00:00.000Z');
    const rows = [stmt({ createdAt: new Date('2026-12-20T00:00:00Z') })];
    expect(getFreePlanUsage(rows as never, 't1', new Date('2026-12-31T17:30:00Z')).used).toBe(0);
    expect(getFreePlanUsage(rows as never, 't1', new Date('2026-12-20T12:00:00Z')).used).toBe(1);
  });

  it('page limit message is plain with founding note', () => {
    const msg = freePageLimitMessage(1275);
    expect(msg).toContain('100 pages');
    expect(msg).toContain('founding');
    expect(msg).not.toContain('damaged');
  });
});
