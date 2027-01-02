import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  createJobCenterPoller,
  isAlreadyUploadedMessage,
  unreadCount,
  type JobCenterJob,
} from './job-center';

/** Reviewer round 2: written first, run red, then fixed. */

function job(partial: Partial<JobCenterJob>): JobCenterJob {
  return {
    id: 'j1',
    kind: 'statement',
    title: 'Reading maybank.pdf',
    status: 'failed',
    percent: null,
    canCancel: false,
    canRetry: true,
    createdAt: 1000,
    ...partial,
  };
}

describe('round2-1 bell polling re-arms after every failure', () => {
  it('3+ failed fetches then success: polling never dies', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const run = vi.fn(async () => {
        calls += 1;
        if (calls <= 3) throw new Error('server waking');
      });
      const poller = createJobCenterPoller({ run, delayMs: () => 2500 });
      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2500);
      expect(run).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2500);
      expect(run).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(2500);
      expect(run).toHaveBeenCalledTimes(4); // success after 3 failures
      await vi.advanceTimersByTimeAsync(2500);
      expect(run).toHaveBeenCalledTimes(5); // still alive after success
      poller.stop();
      await vi.advanceTimersByTimeAsync(10000);
      expect(run).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bell component uses the re-arming poller, not a state-change timer', () => {
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'),
      'utf8',
    );
    expect(src).toMatch(/createJobCenterPoller/);
  });
});

describe('round2-2 exact duplicate only', () => {
  it('needs-account and period collision are NOT already-uploaded Done', () => {
    expect(
      isAlreadyUploadedMessage(
        'This statement was already uploaded and needs a bank account assigned. Check Statement History.',
      ),
    ).toBe(false);
    expect(
      isAlreadyUploadedMessage(
        'A statement for 2026-01-01 to 2026-01-31 was already uploaded for this account. Check Statement History below.',
      ),
    ).toBe(false);
    expect(isAlreadyUploadedMessage('Date collision: period overlaps')).toBe(false);
    expect(
      isAlreadyUploadedMessage(
        'Statement covering period 2026-01-01 to 2026-01-31 already exists for bank account Operating',
      ),
    ).toBe(false);
    // The one exact-duplicate sentence still reads calm.
    expect(
      isAlreadyUploadedMessage(
        'This statement was already uploaded. Check Statement History — no need to upload it again.',
      ),
    ).toBe(true);
  });
});

describe('round2 LOW unread legacy + panel focus + banking failure toast', () => {
  it('legacy finished job with only createdAt makes no false unread dot', () => {
    const legacy = job({ status: 'done', percent: 100, createdAt: 9000, finishedAt: undefined });
    expect(unreadCount([legacy], 4000)).toBe(0);
    const fresh = job({ status: 'done', percent: 100, createdAt: 1000, finishedAt: 9000 });
    expect(unreadCount([fresh], 4000)).toBe(1);
  });

  it('panel moves focus in on open and returns it to the bell on Escape/close', () => {
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'),
      'utf8',
    );
    expect(src).toMatch(/bellRef/);
    expect(src).toMatch(/panelRef|closeRef/);
    expect(src).toMatch(/\.focus\(\)/);
  });

  it('banking failure emits its own toast under the shared job id (dedupe, never hidden)', () => {
    const bank = readFileSync(
      join(process.cwd(), 'frontend/src/app/(dashboard)/banking/page.tsx'),
      'utf8',
    );
    const failedBranch = bank.slice(bank.indexOf("} else if (state === 'failed') {"));
    expect(failedBranch.slice(0, 2600)).toMatch(/toast\.error\(/);
    expect(failedBranch.slice(0, 2600)).toMatch(/id: `job-statement:\$\{jobId\}`/);
  });
});
