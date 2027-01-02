import { describe, expect, it } from 'vitest';

import {
  estimateTimeLeft,
  hasRunningJob,
  isRunning,
  jobStatusLabel,
  sortJobs,
  unreadCount,
  type JobCenterJob,
} from './job-center';
import { shouldApproveOnEnter } from './qa-gate';

/** Gold heavy-file constants (real Maybank file, mock states only). */
const GOLD = { pages: 1275, rows: 13781 };

function job(partial: Partial<JobCenterJob>): JobCenterJob {
  return {
    id: 'j1',
    kind: 'statement',
    title: 'Reading maybank.pdf',
    status: 'working',
    percent: 25,
    detail: `Page 325 of ${GOLD.pages.toLocaleString('en-US')}`,
    canCancel: true,
    canRetry: false,
    createdAt: 1000,
    ...partial,
  };
}

describe('Phase2 Job Center pure helpers', () => {
  it('easy status words for every state', () => {
    expect(jobStatusLabel('waiting')).toBe('Waiting');
    expect(jobStatusLabel('working')).toBe('Working');
    expect(jobStatusLabel('done')).toBe('Done');
    expect(jobStatusLabel('failed')).toBe('Failed');
    expect(jobStatusLabel('stopped')).toBe('Stopped');
  });

  it('gold heavy file: time left from real percent, never fake', () => {
    // 25% done after 60s -> about 3 min left.
    expect(estimateTimeLeft(job({ percent: 25, startedAt: 0 }), 60_000)).toBe('about 3 min left');
    // Unknown percent: no invented time.
    expect(estimateTimeLeft(job({ percent: null, startedAt: 0 }), 60_000)).toBeNull();
    // Too early / nearly done: no wild guess.
    expect(estimateTimeLeft(job({ percent: 2, startedAt: 0 }), 60_000)).toBeNull();
    expect(estimateTimeLeft(job({ percent: 99, startedAt: 0 }), 60_000)).toBeNull();
    expect(estimateTimeLeft(job({ status: 'done', percent: 100 }), 60_000)).toBeNull();
  });

  it('running job blocks false All done', () => {
    expect(hasRunningJob([job({})])).toBe(true);
    expect(hasRunningJob([job({ status: 'waiting' })])).toBe(true);
    expect(hasRunningJob([job({ status: 'done' })])).toBe(false);
    expect(hasRunningJob([])).toBe(false);
  });

  it('round4: stopped-before-start is not running (bell stops pulsing/polling fast)', () => {
    // Server maps waiting+cancelled to status stopped; the bell
    // must treat it as finished, not as work still running.
    const stopped = job({
      status: 'stopped',
      percent: null,
      canCancel: false,
      canRetry: true, // retest: stopped-before-start can retry
      detail: 'Stopped before it starts — it will not run.',
      errorText: 'Stopped before it starts — it will not run.',
    });
    expect(isRunning(stopped)).toBe(false);
    expect(hasRunningJob([stopped])).toBe(false);
    expect(estimateTimeLeft(stopped, 60_000)).toBeNull();
    const sorted = sortJobs([stopped, job({ id: 'waiting', status: 'waiting', createdAt: 20 })]);
    expect(sorted.map((j) => j.id)).toEqual(['waiting', 'j1']);
  });

  it('unread = finished after last seen; running is not unread', () => {
    const jobs = [
      job({ id: 'a', status: 'done', finishedAt: 5000 }),
      job({ id: 'b', status: 'failed', finishedAt: 4000 }),
      job({ id: 'c', status: 'working' }),
    ];
    expect(unreadCount(jobs, 4500)).toBe(1);
    expect(unreadCount(jobs, 6000)).toBe(0);
    expect(unreadCount(jobs, 0)).toBe(2);
  });

  it('sort: running first, then newest finished', () => {
    const jobs = [
      job({ id: 'old-done', status: 'done', finishedAt: 100, createdAt: 50 }),
      job({ id: 'working', status: 'working', createdAt: 10 }),
      job({ id: 'new-done', status: 'done', finishedAt: 900, createdAt: 800 }),
      job({ id: 'waiting', status: 'waiting', createdAt: 20 }),
    ];
    expect(sortJobs(jobs).map((j) => j.id)).toEqual(['working', 'waiting', 'new-done', 'old-done']);
  });
});

describe('Phase2 Enter safety (gold)', () => {
  const base = {
    key: 'Enter',
    targetTag: 'DIV',
    selectedId: 'e1',
    categoryCode: '4010',
    categoryForId: 'e1',
    direction: 'INFLOW' as const,
  };
  it('Enter in search/input/select/textarea never approves', () => {
    for (const targetTag of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(shouldApproveOnEnter({ ...base, targetTag, focusInReviewCard: true })).toBe(false);
    }
  });
  it('bare Enter on page body does NOT approve (Phase1 surprise)', () => {
    expect(shouldApproveOnEnter({ ...base, targetTag: 'BODY' })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, targetTag: 'BODY', focusInReviewCard: false })).toBe(
      false,
    );
  });
  it('Enter with focus inside review card approves (documented shortcut)', () => {
    expect(shouldApproveOnEnter({ ...base, focusInReviewCard: true })).toBe(true);
  });
  it('Enter on approve button itself: native click only, no double', () => {
    expect(shouldApproveOnEnter({ ...base, targetTag: 'BUTTON', focusInReviewCard: true })).toBe(
      false,
    );
  });
});
