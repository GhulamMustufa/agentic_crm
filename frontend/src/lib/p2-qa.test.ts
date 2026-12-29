import { describe, expect, it } from 'vitest';
import { formatDemoAmount, parseDemoState, SAMPLE_TRANSACTIONS } from './guest-demo';
import { isRetryableUploadError, plainUploadError } from './upload-progress';
import { getCurrencySymbol } from './formatters';

describe('P2 money labels are never a bare $', () => {
  it('demo amounts say US$', () => {
    expect(formatDemoAmount(125000)).toBe('US$1,250.00');
    expect(formatDemoAmount(-60000)).toBe('-US$600.00');
  });
  it('USD symbol is US$, MYR stays RM', () => {
    expect(getCurrencySymbol('USD')).toBe('US$');
    expect(getCurrencySymbol('MYR')).toBe('RM');
  });
});

describe('P2 upload errors in easy words', () => {
  it('empty file and invalid request get a next step', () => {
    expect(plainUploadError('empty file')).toContain('empty');
    expect(plainUploadError('Invalid request')).toContain('CSV');
    expect(plainUploadError('unsupported file type')).toContain('PDF, CSV');
  });
  it('bad files are not retryable, network/server are', () => {
    expect(isRetryableUploadError('This file is empty.')).toBe(false);
    expect(isRetryableUploadError('already uploaded')).toBe(false);
    expect(isRetryableUploadError('damaged file')).toBe(false);
    expect(isRetryableUploadError('network timeout')).toBe(true);
    expect(isRetryableUploadError('server starting up')).toBe(true);
  });
});

describe('P2 demo progress survives refresh safely', () => {
  it('parses saved decisions, drops junk', () => {
    const id = SAMPLE_TRANSACTIONS[0].id;
    const state = parseDemoState(JSON.stringify({ [id]: 'approved', junk: 'approved', x: 'no' }));
    expect(state[id]).toBe('approved');
    expect(Object.keys(state)).toHaveLength(SAMPLE_TRANSACTIONS.length);
    expect(parseDemoState('not json')).toEqual(parseDemoState(null));
    expect(parseDemoState(null)[id]).toBe('pending');
  });
});
