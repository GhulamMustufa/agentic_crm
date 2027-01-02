/**
 * Job Center pure helpers (Phase 2). Easy words, true numbers only:
 * unknown percent stays unknown, time-left only when we can estimate.
 */

export type JobStatus = 'waiting' | 'working' | 'done' | 'failed' | 'stopped';

export interface JobCenterJob {
  id: string;
  kind: 'statement' | 'clear';
  title: string;
  status: JobStatus;
  /** Real percent 0-100, or null when the server does not know yet. */
  percent: number | null;
  detail?: string;
  resultText?: string;
  errorText?: string;
  canCancel: boolean;
  canRetry: boolean;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

const LABELS: Record<JobStatus, string> = {
  waiting: 'Waiting',
  working: 'Working',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function jobStatusLabel(status: JobStatus): string {
  return LABELS[status];
}

export function isRunning(job: JobCenterJob): boolean {
  return job.status === 'waiting' || job.status === 'working';
}

/** One key per job (round 4 LOW): the same id can exist for a
 * statement job and a clear job, so toast id, prev-status map and
 * busy state must all key by kind:id, never id alone. */
export function jobKey(job: Pick<JobCenterJob, 'kind' | 'id'>): string {
  return `${job.kind}:${job.id}`;
}

/** While any job runs, no screen may claim "All done" / empty truth. */
export function hasRunningJob(jobs: JobCenterJob[]): boolean {
  return jobs.some(isRunning);
}

/**
 * Honest time-left: only from real percent + real elapsed time.
 * Too early (<5%) or nearly done (>95%) = no guess, say still working.
 */
export function estimateTimeLeft(
  job: Pick<JobCenterJob, 'status' | 'percent' | 'startedAt' | 'createdAt'>,
  now: number,
): string | null {
  if (job.status !== 'working') return null;
  const percent = job.percent;
  if (percent === null || percent < 5 || percent > 95) return null;
  const started = job.startedAt ?? job.createdAt;
  const elapsed = now - started;
  if (elapsed < 5000) return null;
  const totalMs = elapsed / (percent / 100);
  const leftMs = totalMs - elapsed;
  if (!Number.isFinite(leftMs) || leftMs <= 0) return null;
  const minutes = Math.round(leftMs / 60000);
  if (minutes < 1) return 'less than 1 min left';
  return `about ${minutes} min left`;
}

/** Red-dot count: finished jobs the user has not seen yet.
 * Only a real finishedAt counts (reviewer round 2): a legacy
 * finished job with only createdAt made a false dot that never
 * cleared. Stopped-before-start sends its stop time as
 * finishedAt, so it still counts while away. */
export function unreadCount(jobs: JobCenterJob[], lastSeenAt: number): number {
  return jobs.filter((j) => !isRunning(j) && (j.finishedAt ?? 0) > lastSeenAt).length;
}

/**
 * How soon the bell checks again (round 3 B3). First load / first
 * failure retries fast (2.5s) so recovery is quick, then backs
 * off exponentially 2.5 -> 5 -> 10 -> 20s cap while the server
 * keeps failing, instead of hammering a waking server forever.
 * A hidden tab slows right down; becoming visible (or back
 * online) pokes an immediate check in the component. Success
 * resets failures to 0, so running/open is fast again at once.
 */
export function nextPollDelayMs(state: {
  loadedOk: boolean;
  loadFailed: boolean;
  anyRunning: boolean;
  open: boolean;
  /** Consecutive failed fetches; 0 after any success. */
  failures?: number;
  hidden?: boolean;
}): number {
  const failures = state.failures ?? 0;
  let delay: number;
  if (!state.loadedOk || state.loadFailed || failures > 0) {
    delay = Math.min(20000, 2500 * 2 ** Math.max(0, failures - 1));
  } else if (state.anyRunning || state.open) {
    delay = 4000;
  } else {
    delay = 20000;
  }
  if (state.hidden) {
    // Nobody is watching: slow down. Idle+hidden is slowest.
    const hiddenFloor = state.anyRunning || state.open || failures > 0 ? 20000 : 60000;
    delay = Math.max(delay, hiddenFloor);
  }
  return delay;
}

/** Unread-dot memory is per tenant + user (round 3 LOW): switching
 * workspace or account must not inherit another one's last-seen. */
export function lastSeenKey(tenantId?: string | null, userId?: string | null): string {
  if (!tenantId && !userId) return 'job-center-last-seen';
  return `job-center-last-seen:${tenantId || 'no-tenant'}:${userId || 'no-user'}`;
}

/** Same job once only. A job changing state between the running
 * and finished scans could appear twice; finished truth wins. */
export function dedupeJobs(jobs: JobCenterJob[]): JobCenterJob[] {
  const byKey = new Map<string, JobCenterJob>();
  for (const job of jobs) {
    const key = jobKey(job);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, job);
    } else if (isRunning(prev) && !isRunning(job)) {
      byKey.set(key, job);
    }
  }
  return [...byKey.values()];
}

/** Progress the user sees never goes backwards (retest). */
export function monotonicPercent(prev: number | null, next: number | null): number | null {
  if (prev === null) return next;
  if (next === null) return prev;
  return Math.max(prev, next);
}

/** Keep each running job's best percent across polls. A fresh
 * retry waiting with no percent starts clean, done is 100. */
export function mergeJobPercents(prev: JobCenterJob[], next: JobCenterJob[]): JobCenterJob[] {
  const prevByKey = new Map(prev.map((j) => [jobKey(j), j]));
  return next.map((job) => {
    if (!isRunning(job) || job.percent === null) return job;
    const before = prevByKey.get(jobKey(job));
    if (!before || !isRunning(before)) return job;
    return { ...job, percent: monotonicPercent(before.percent, job.percent) };
  });
}

/**
 * Exact duplicate only (reviewer round 2): the same file is
 * already fully in, so calm Done is true. "…and needs a bank
 * account assigned" and period/date collisions are actionable
 * failures and must stay Failed — never match them here.
 */
export function isAlreadyUploadedMessage(err: unknown): boolean {
  const message =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? `${err.message} ${(err as { data?: { message?: unknown } }).data?.message ?? ''}`
        : typeof err === 'object' && err !== null
          ? `${(err as { message?: unknown }).message ?? ''} ${(err as { data?: { message?: unknown } }).data?.message ?? ''}`
          : '';
  return /This statement was already uploaded(?!\s+and\b)\.?( Check Statement History( below)?( — no need to upload it again)?\.)?(\s|$)/.test(
    message.trim(),
  );
}

/**
 * Bell poller (reviewer round 2): re-arms unconditionally after
 * every run, success or failure. The old state-change timer died
 * after the 2nd failed fetch (loadFailed was already true, so no
 * state changed and no new timer was set).
 */
export interface JobCenterPoller {
  start: () => void;
  stop: () => void;
  /** Run now (panel opened / a job just started), then re-arm. */
  poke: () => Promise<void>;
}

export function createJobCenterPoller(opts: {
  run: () => Promise<void>;
  delayMs: () => number;
}): JobCenterPoller {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  let running: Promise<void> | null = null;

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void cycle(), opts.delayMs());
  };

  const cycle = async (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      try {
        await opts.run();
      } catch {
        // A failed fetch is normal while the server wakes; the
        // finally below always re-arms, so polling never dies.
      } finally {
        running = null;
        schedule();
      }
    })();
    return running;
  };

  return {
    start: () => {
      if (!stopped) return;
      stopped = false;
      void cycle();
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    poke: async () => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = null;
      await cycle();
    },
  };
}

/** Running first (oldest first, queue order), then newest finished. */
export function sortJobs(jobs: JobCenterJob[]): JobCenterJob[] {
  return [...jobs].sort((a, b) => {
    const ar = isRunning(a);
    const br = isRunning(b);
    if (ar && br) return a.createdAt - b.createdAt;
    if (ar) return -1;
    if (br) return 1;
    return (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt);
  });
}
