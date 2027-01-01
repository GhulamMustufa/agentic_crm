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

/** Red-dot count: finished jobs the user has not seen yet. */
export function unreadCount(jobs: JobCenterJob[], lastSeenAt: number): number {
  return jobs.filter(
    (j) => !isRunning(j) && typeof j.finishedAt === 'number' && j.finishedAt > lastSeenAt,
  ).length;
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
