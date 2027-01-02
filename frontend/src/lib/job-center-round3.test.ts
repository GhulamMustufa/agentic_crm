import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { translateError } from './friendly-error';
import { createJobCenterPoller, lastSeenKey, nextPollDelayMs } from './job-center';
import { isRetryableUploadError } from './upload-progress';

/** Reviewer round 3 B3 + LOWs: written first, run red, then fixed. */

const base = { loadedOk: true, loadFailed: false, anyRunning: false, open: false };

describe('B3 bell poll backoff 2.5 -> 5 -> 10 -> 20 cap', () => {
  it('exponential backoff on consecutive failures, capped at 20s', () => {
    expect(nextPollDelayMs({ ...base, loadedOk: false, loadFailed: true, failures: 1 })).toBe(2500);
    expect(nextPollDelayMs({ ...base, loadFailed: true, failures: 2 })).toBe(5000);
    expect(nextPollDelayMs({ ...base, loadFailed: true, failures: 3 })).toBe(10000);
    expect(nextPollDelayMs({ ...base, loadFailed: true, failures: 4 })).toBe(20000);
    expect(nextPollDelayMs({ ...base, loadFailed: true, failures: 9 })).toBe(20000);
  });

  it('first failure / first load stays fast (2.5s recovery), success resets', () => {
    expect(nextPollDelayMs({ ...base, loadedOk: false, loadFailed: false, failures: 0 })).toBe(
      2500,
    );
    expect(nextPollDelayMs({ ...base, loadFailed: true, failures: 0 })).toBe(2500);
    // After a success failures reset to 0: running/open fast, idle calm.
    expect(nextPollDelayMs({ ...base, anyRunning: true, failures: 0 })).toBe(4000);
    expect(nextPollDelayMs({ ...base, open: true, failures: 0 })).toBe(4000);
    expect(nextPollDelayMs({ ...base, failures: 0 })).toBe(20000);
  });

  it('hidden tab slows polling; visible recovery is via poke in the component', () => {
    expect(nextPollDelayMs({ ...base, anyRunning: true, failures: 0, hidden: true })).toBe(20000);
    expect(nextPollDelayMs({ ...base, failures: 0, hidden: true })).toBe(60000);
    expect(
      nextPollDelayMs({ ...base, loadFailed: true, failures: 1, hidden: true }),
    ).toBeGreaterThanOrEqual(20000);
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'),
      'utf8',
    );
    expect(src).toMatch(/visibilitychange/);
    expect(src).toMatch(/document\.hidden|visibilityState/);
    expect(src).toMatch(/'online'|"online"/);
    expect(src).toMatch(/failures/);
  });

  it('poller + backoff: failures slow down, success returns to fast', async () => {
    vi.useFakeTimers();
    try {
      let failures = 0;
      let calls = 0;
      const run = vi.fn(async () => {
        calls += 1;
        if (calls <= 3) {
          failures += 1;
          throw new Error('server waking');
        }
        failures = 0;
      });
      const poller = createJobCenterPoller({
        run,
        delayMs: () =>
          nextPollDelayMs({
            loadedOk: calls > 3,
            loadFailed: failures > 0,
            anyRunning: true,
            open: false,
            failures,
          }),
      });
      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2499);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1); // 2.5s
      expect(run).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(4999);
      expect(run).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1); // +5s
      expect(run).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(9999);
      expect(run).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1); // +10s, success
      expect(run).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(4000); // fast again while running
      expect(run).toHaveBeenCalledTimes(5);
      poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('B1 honest needs-account words (frontend)', () => {
  const reason =
    'This statement was already uploaded and needs a bank account assigned. Check Statement History.';

  it('friendly error: delete copy, choose account, upload again; no assign tap, no retry', () => {
    const err = translateError(reason, 'Could not read this file', { upload: true });
    expect(err.title).toMatch(/bank account/i);
    expect(err.body).toMatch(/delete/i);
    expect(err.body).toMatch(/choose the bank account/i);
    expect(err.body).toMatch(/upload it again/i);
    expect(err.body).not.toMatch(/assign a bank account to it in Statement History/i);
    expect(err.retryable).toBe(false);
    expect(isRetryableUploadError(reason)).toBe(false);
  });
});

describe('LOW lastSeen per tenant/user + toast Retry action', () => {
  it('lastSeen key differs per tenant and per user', () => {
    expect(lastSeenKey('t1', 'u1')).not.toBe(lastSeenKey('t2', 'u1'));
    expect(lastSeenKey('t1', 'u1')).not.toBe(lastSeenKey('t1', 'u2'));
    expect(lastSeenKey(null, null)).toBe('job-center-last-seen');
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'),
      'utf8',
    );
    expect(src).toMatch(/lastSeenKey\(/);
    expect(src).toMatch(/getActiveTenantId|getAuthUser/);
  });

  it('banking second toast emitter keeps a Retry action (does not replace bell Retry)', () => {
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/app/(dashboard)/banking/page.tsx'),
      'utf8',
    );
    // The failed/stopped toast under the shared job-<id> id must
    // carry the same Retry action the bell toast carries.
    expect(src).toMatch(/label: 'Retry'/);
    expect(src).toMatch(/\/jobs\/statement\//);
  });
});
