import { describe, expect, it } from 'vitest';

import {
  dedupeJobs,
  isAlreadyUploadedMessage,
  mergeJobPercents,
  monotonicPercent,
  nextPollDelayMs,
  unreadCount,
  type JobCenterJob,
} from './job-center';

/** Phase 2 retest pure helpers: written first, run red, then fixed. */

function job(partial: Partial<JobCenterJob>): JobCenterJob {
  return {
    id: 'j1',
    kind: 'statement',
    title: 'Reading maybank.pdf',
    status: 'working',
    percent: 25,
    canCancel: true,
    canRetry: false,
    createdAt: 1000,
    ...partial,
  };
}

describe('retest-1 bell first load retry + unread', () => {
  it('first fetch failure retries soon, never waits the 20s idle poll', () => {
    expect(
      nextPollDelayMs({ loadedOk: false, loadFailed: true, anyRunning: false, open: false }),
    ).toBeLessThanOrEqual(3000);
    expect(
      nextPollDelayMs({ loadedOk: false, loadFailed: false, anyRunning: false, open: false }),
    ).toBeLessThanOrEqual(3000);
    expect(
      nextPollDelayMs({ loadedOk: true, loadFailed: true, anyRunning: false, open: false }),
    ).toBeLessThanOrEqual(3000);
    expect(
      nextPollDelayMs({ loadedOk: true, loadFailed: false, anyRunning: false, open: false }),
    ).toBe(20000);
    expect(
      nextPollDelayMs({ loadedOk: true, loadFailed: false, anyRunning: true, open: false }),
    ).toBe(4000);
    expect(
      nextPollDelayMs({ loadedOk: true, loadFailed: false, anyRunning: false, open: true }),
    ).toBe(4000);
  });

  it('finished while away is unread after refresh, even without finishedAt', () => {
    const done = job({ status: 'done', percent: 100, finishedAt: 5000 });
    expect(unreadCount([done], 4000)).toBe(1);
    expect(unreadCount([done], 6000)).toBe(0);
    // Stopped-before-start carries its stop time as finishedAt.
    // Legacy finished job with only createdAt: no false dot
    // (reviewer round 2).
    const stopped = job({
      status: 'stopped',
      percent: null,
      createdAt: 1000,
      finishedAt: 5000,
    });
    expect(unreadCount([stopped], 4000)).toBe(1);
    expect(unreadCount([{ ...stopped, finishedAt: undefined, createdAt: 5000 }], 4000)).toBe(0);
    expect(unreadCount([job({ status: 'working', finishedAt: 5000 })], 4000)).toBe(0);
  });
});

describe('retest-3 dedupe, monotonic percent, duplicate words', () => {
  it('same job id appears once; finished truth wins', () => {
    const running = job({ id: 'a', status: 'working', percent: 80 });
    const done = job({ id: 'a', status: 'done', percent: 100, finishedAt: 9000 });
    const other = job({ id: 'b', status: 'waiting', percent: null });
    const out = dedupeJobs([running, done, other, { ...other }]);
    expect(out.map((j) => j.id)).toEqual(['a', 'b']);
    expect(out[0]?.status).toBe('done');
    // Same id, different kind is a different job.
    expect(dedupeJobs([job({ id: 'x' }), job({ id: 'x', kind: 'clear' })])).toHaveLength(2);
  });

  it('percent never goes backwards while running', () => {
    expect(monotonicPercent(45, 15)).toBe(45);
    expect(monotonicPercent(45, 60)).toBe(60);
    expect(monotonicPercent(45, null)).toBe(45);
    expect(monotonicPercent(null, 15)).toBe(15);
    const merged = mergeJobPercents(
      [job({ id: 'a', percent: 80 })],
      [job({ id: 'a', percent: 25 }), job({ id: 'b', percent: 10 })],
    );
    expect(merged.find((j) => j.id === 'a')?.percent).toBe(80);
    expect(merged.find((j) => j.id === 'b')?.percent).toBe(10);
    // Done is 100, a fresh retry (waiting, no percent) is not stuck at old percent.
    expect(
      mergeJobPercents([job({ percent: 80 })], [job({ status: 'done', percent: 100 })])[0]?.percent,
    ).toBe(100);
    expect(
      mergeJobPercents(
        [job({ status: 'stopped', percent: null })],
        [job({ status: 'waiting', percent: null })],
      )[0]?.percent,
    ).toBeNull();
  });

  it('already-uploaded words are recognised calmly, other errors are not', () => {
    expect(isAlreadyUploadedMessage('This statement was already uploaded.')).toBe(true);
    // Exact duplicate only (reviewer round 2): collisions and
    // needs-account stay Failed/actionable.
    expect(isAlreadyUploadedMessage('Date collision: period already exists')).toBe(false);
    expect(
      isAlreadyUploadedMessage(
        'This statement was already uploaded and needs a bank account assigned.',
      ),
    ).toBe(false);
    expect(isAlreadyUploadedMessage(new Error('already uploaded'))).toBe(false);
    expect(isAlreadyUploadedMessage('Something went wrong')).toBe(false);
    expect(isAlreadyUploadedMessage(undefined)).toBe(false);
  });
});
