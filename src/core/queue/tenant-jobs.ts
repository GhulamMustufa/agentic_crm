import { ConflictError } from '../errors/app-error';

import type { Job, JobState, Queue } from 'bullmq';

/**
 * Tenant job scan (Phase 2 round 2). Queues are shared by every
 * tenant, so reading only the first page and filtering after can
 * hide this tenant's running job behind other tenants' jobs —
 * which made screens claim "All done" while work was running.
 * Page through the whole state list instead. Finished jobs are
 * capped by removeOnComplete/removeOnFail, running jobs are few,
 * so a full scan stays small; the hard cap only stops a runaway.
 */
export const RUNNING_JOB_STATES: JobState[] = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
];

/** Not started yet: a stop request here means the job will stop
 * before it touches anything (both processors check first). */
export const NOT_STARTED_JOB_STATES: JobState[] = [
  'waiting',
  'delayed',
  'prioritized',
  'waiting-children',
];

const PAGE = 200;
const MAX_SCANNED = 10000;

/**
 * Round 3 B1: a Redis scan that never answers must not hang every
 * write behind it. Guard checks fail closed after this long with
 * easy words instead of blocking the screen.
 */
export const JOB_SCAN_TIMEOUT_MS = 1800;

export const JOB_SCAN_TIMEOUT_MESSAGE =
  'We could not check background jobs just now. Wait a moment, then try again. Nothing was changed.';

export async function scanTenantJobs(
  queue: Queue,
  tenantId: string,
  states: JobState[],
): Promise<Job[]> {
  const mine: Job[] = [];
  for (let start = 0; start < MAX_SCANNED; start += PAGE) {
    const batch = await queue.getJobs(states, start, start + PAGE - 1);
    for (const job of batch) {
      if ((job.data as { tenantId?: string } | undefined)?.tenantId === tenantId) {
        mine.push(job as Job);
      }
    }
    if (batch.length < PAGE) {
      break;
    }
  }
  return mine;
}

/**
 * The one scan timeout helper (round 4): guard checks AND the
 * Job Center list (bell) use this same helper, so a hanging
 * Redis scan fails fast with easy words everywhere instead of
 * hanging a screen or the bell poll forever.
 */
export async function withScanTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new ConflictError(JOB_SCAN_TIMEOUT_MESSAGE, { isRetryable: true })),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Is a job for this tenant running in a way that blocks other work?
 *
 * Round 3 B2: a cancel-requested job that has not started yet
 * (waiting / delayed / prioritized / waiting-children) will stop
 * before it touches anything — both processors check the stop
 * flag first. In api-only mode no banking worker may ever consume
 * a waiting statement job, so counting it as blocking made
 * clear-all wait forever. It does not block. A cancel-requested
 * ACTIVE job is still writing until its safe stop point, so it
 * still blocks. If we cannot tell the state, fail closed: block.
 *
 * Round 3 B1: the whole check is time-boxed; a hanging Redis
 * scan throws an easy ConflictError (fail closed) instead of
 * hanging the caller.
 */
export async function hasTenantRunningJob(
  queue: Queue,
  tenantId: string,
  excludeJobId?: string,
  timeoutMs: number = JOB_SCAN_TIMEOUT_MS,
): Promise<boolean> {
  return withScanTimeout(
    (async () => {
      const running = await scanTenantJobs(queue, tenantId, RUNNING_JOB_STATES);
      for (const job of running) {
        if (String(job.id) === String(excludeJobId)) {
          continue;
        }
        const cancelRequested = Boolean(
          (job.data as { cancelRequested?: boolean } | undefined)?.cancelRequested,
        );
        if (!cancelRequested) {
          return true;
        }
        let state: JobState | 'unknown';
        try {
          state = await job.getState();
        } catch {
          return true;
        }
        // Round 4: 'unknown' is BullMQ saying it cannot place the
        // job in any state. That is "cannot tell", so fail closed
        // and block — exactly as the comment above promises. Only
        // a known not-started (or already finished) state is safe
        // to treat as non-blocking.
        if (state === 'active' || state === 'unknown') {
          return true;
        }
        // Not started + stop requested: it will not run, so it
        // must not block clear / retry / writes forever. Already
        // completed/failed (finished between scan and check) also
        // blocks nothing.
      }
      return false;
    })(),
    timeoutMs,
  );
}
