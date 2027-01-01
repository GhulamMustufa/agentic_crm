import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job, Queue } from 'bullmq';

import { AuthorizationError, ConflictError, ValidationError } from '../../core/errors/app-error';
import {
  JOB_SCAN_TIMEOUT_MS,
  NOT_STARTED_JOB_STATES,
  RUNNING_JOB_STATES,
  hasTenantRunningJob,
  scanTenantJobs,
  withScanTimeout,
} from '../../core/queue/tenant-jobs';
import { plainStatementError } from '../banking/controllers/banking.controller';

/**
 * Job Center (Phase 2): one honest list of long background work.
 * State lives in BullMQ/Redis, so refresh / close / return shows
 * the true status from the server — never a fake empty list.
 */

export type JobKind = 'statement' | 'clear';
export type JobStatus = 'waiting' | 'working' | 'done' | 'failed' | 'stopped';

export interface JobCenterItem {
  id: string;
  kind: JobKind;
  title: string;
  status: JobStatus;
  /** Real percent, or null when unknown (never invented). */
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

interface JobData {
  tenantId?: string;
  userId?: string;
  cancelRequested?: boolean;
  /** Clear jobs only: when the owner confirmed. Confirm words are
   * never stored in Redis (round 2). Legacy fields are stripped
   * on retry so old jobs cannot keep them either. */
  authorizedAt?: number;
  confirmName?: string;
  confirmPhrase?: string;
  dto?: { fileName?: string };
}

export const CLEAR_RUNNING_MESSAGE =
  'Old data is being deleted. Wait a moment, then try again. Nothing was changed.';
export const STATEMENT_RUNNING_MESSAGE =
  'A bank file is still being read. Wait for it to finish, or stop it in Background jobs, then try again.';

const num = (n: number) => n.toLocaleString('en-US');

function progressDetail(progress: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  const pagesDone = progress.pagesDone as number | undefined;
  const totalPages = progress.totalPages as number | undefined;
  if (typeof pagesDone === 'number' && typeof totalPages === 'number' && totalPages > 0) {
    parts.push(`Page ${num(pagesDone)} of ${num(totalPages)}`);
  }
  const rowsSoFar = progress.rowsSoFar as number | undefined;
  if (typeof rowsSoFar === 'number' && rowsSoFar > 0) {
    parts.push(`${num(rowsSoFar)} rows found so far`);
  }
  const step = progress.step as number | undefined;
  const totalSteps = progress.totalSteps as number | undefined;
  if (typeof step === 'number' && typeof totalSteps === 'number' && totalSteps > 0 && !pagesDone) {
    parts.push(`Step ${num(step)} of ${num(totalSteps)}`);
  }
  return parts.length ? parts.join(' · ') : undefined;
}

function resultText(kind: JobKind, returnvalue: unknown): string | undefined {
  if (!returnvalue || typeof returnvalue !== 'object') {
    return undefined;
  }
  const r = returnvalue as Record<string, unknown>;
  if (kind === 'statement') {
    const rows = r.transactionCount as number | undefined;
    const needOk = r.exceptionsCount as number | undefined;
    if (typeof rows === 'number') {
      return typeof needOk === 'number' && needOk > 0
        ? `${num(rows)} rows sorted. ${num(needOk)} need your OK.`
        : `${num(rows)} rows sorted.`;
    }
  }
  if (kind === 'clear') {
    const deleted = r.deleted as Record<string, number> | undefined;
    if (deleted) {
      const total = Object.values(deleted).reduce((a, b) => a + (b || 0), 0);
      return `Old data deleted (${num(total)} records). Company and login stay.`;
    }
  }
  return undefined;
}

/** Easy errors we wrote ourselves and may show as-is. Anything
 * else (database, network, stack words) becomes one safe line —
 * an allowlist, never a passthrough (round 2). */
const FRIENDLY_ERROR_PATTERNS = [
  /^Stopped by you\./,
  /already uploaded/i,
  /password-protected/i,
  /scanned PDF/i,
  /free statements/i,
  /too many pages/i,
  /over 25 MB/i,
  /do not match its opening and closing balance/i,
  /damaged or incomplete/i,
  /did not finish uploading/i,
  /could not find any rows/i,
  /could not finish sorting/i,
  /could not read this photo/i,
  /no good rows|bad rows/i,
  /only the workspace owner/i,
  /exact company name/i,
  /CLEAR ALL DATA/,
  /bank file is still being read/i,
  /old data is being deleted/i,
  /confirm.*again|authorization.*old/i,
];

export function friendlyJobError(reason?: string): string {
  const raw = reason || '';
  // Round 3 B3: clear-all owner / stale-confirm failures are real
  // easy words the owner must see, but plainStatementError flattened
  // them to the generic line before the allowlist ever saw them.
  // Match the raw reason and return our own canonical sentence —
  // never the raw text, so nothing internal can ride along.
  if (/only the workspace owner/i.test(raw)) {
    return 'Only the workspace owner can delete all data. Nothing was deleted. Ask the owner to do it in Settings.';
  }
  if (/confirmation is too old|confirm again|authorization.*old/i.test(raw)) {
    return 'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.';
  }
  if (/exact company name|CLEAR ALL DATA/.test(raw)) {
    return 'The confirm words did not match. Nothing was deleted. Please confirm again in Settings.';
  }
  if (/date collision|period collision|covering period.*already exists/i.test(raw)) {
    return 'A statement for these dates was already uploaded for this account. Check Statement History below — no need to upload it again.';
  }
  if (/could not check background jobs/i.test(raw)) {
    return 'We could not check background jobs just now. Wait a moment, then try again. Nothing was changed.';
  }
  const plain = plainStatementError(raw);
  if (plain && FRIENDLY_ERROR_PATTERNS.some((re) => re.test(plain))) {
    return plain.length > 400 ? `${plain.slice(0, 400)}…` : plain;
  }
  return 'Something went wrong on our side. Your data is safe. Try again.';
}

/** Retry only when retrying can change the result. A duplicate,
 * password, scanned or damaged file fails the same way forever;
 * the fix is a new upload, not Retry (round 2). */
const UNRECOVERABLE_PATTERNS = [
  /already uploaded/i,
  /password-protected/i,
  /scanned PDF/i,
  /free statements/i,
  /too many pages/i,
  /over 25 MB/i,
  /do not match its opening and closing balance/i,
  /damaged or incomplete/i,
  /could not find any rows/i,
  /could not read this photo/i,
  /no good rows|bad rows/i,
  /only the workspace owner/i,
  /exact company name/i,
  /outside the active workspace/i,
  // Round 3 cheap: the uploaded file is gone, or these dates are
  // already in — retrying the same job fails the same way forever.
  // The fix is a fresh upload (or nothing), not Retry.
  /object not found/i,
  /did not finish uploading/i,
  /date collision|period collision/i,
  /covering period.*already exists/i,
];

export function isRetryableJobError(reason?: string): boolean {
  const raw = reason || '';
  return !UNRECOVERABLE_PATTERNS.some((re) => re.test(raw));
}

/** Map one BullMQ job to easy words. Pure apart from getState(). */
export async function mapJob(
  kind: JobKind,
  job: Job<JobData>,
  roleCode?: string,
): Promise<JobCenterItem> {
  const state = await job.getState();
  const data = (job.data || {}) as JobData;
  const progress =
    job.progress && typeof job.progress === 'object'
      ? (job.progress as Record<string, unknown>)
      : {};
  const rawPercent =
    typeof job.progress === 'number'
      ? job.progress
      : typeof progress.percent === 'number'
        ? progress.percent
        : null;
  const stopped =
    state === 'failed' && (job.failedReason || '').toLowerCase().includes('stopped by you');
  // Round 4: not started + stop requested will never run (both
  // processors check the flag first; in api-only mode no worker
  // may ever mark it failed). Calling it 'waiting' made the bell
  // pulse/poll as if work was running forever. It is Stopped.
  // No Retry: the retry endpoint only retries failed records, so
  // offering it here would promise a button that always refuses.
  const stoppedBeforeStart =
    (NOT_STARTED_JOB_STATES as string[]).includes(state) && Boolean(data.cancelRequested);
  // Round 4: 'unknown' means BullMQ cannot place the job in any
  // state. Never fake 'waiting' (running) for it; say plainly we
  // could not check it, with no Cancel/Retry promise.
  const unknown = state === 'unknown';
  const status: JobStatus =
    state === 'completed'
      ? 'done'
      : stopped || stoppedBeforeStart
        ? 'stopped'
        : state === 'failed' || unknown
          ? 'failed'
          : state === 'active'
            ? 'working'
            : 'waiting';
  const stoppedBeforeStartText = 'Stopped before it starts — it will not run.';
  const title =
    kind === 'clear' ? 'Deleting all company data' : `Reading ${data.dto?.fileName || 'bank file'}`;
  return {
    id: String(job.id),
    kind,
    title,
    status,
    percent:
      status === 'done'
        ? 100
        : stoppedBeforeStart || unknown || rawPercent === null
          ? null
          : Math.min(99, Math.max(0, Math.round(rawPercent))),
    detail: stoppedBeforeStart
      ? stoppedBeforeStartText
      : status === 'working' || status === 'waiting'
        ? data.cancelRequested
          ? 'Stopping at the next safe point…'
          : progressDetail(progress)
        : undefined,
    resultText: status === 'done' ? resultText(kind, job.returnvalue) : undefined,
    // Stopped-before-start and unknown get their own true words,
    // never the generic "something went wrong" line (round 4).
    errorText: stoppedBeforeStart
      ? stoppedBeforeStartText
      : unknown
        ? 'We could not check this job just now. Your data is safe. Wait a moment, then check again.'
        : status === 'failed' || status === 'stopped'
          ? friendlyJobError(job.failedReason)
          : undefined,
    // Clear-all is owner-only end to end: non-owners are not even
    // offered Cancel/Retry for it (round 2).
    canCancel:
      (status === 'waiting' || status === 'working') &&
      !data.cancelRequested &&
      (kind !== 'clear' || roleCode === 'OWNER'),
    // Only a real failed record can retry (retryJob refuses any
    // other state): stopped-before-start and unknown cannot.
    canRetry:
      state === 'failed' &&
      isRetryableJobError(job.failedReason) &&
      (kind !== 'clear' || roleCode === 'OWNER'),
    createdAt: job.timestamp || Date.now(),
    startedAt: job.processedOn || undefined,
    finishedAt: job.finishedOn || undefined,
  };
}

@Injectable()
export class JobsService {
  constructor(
    @InjectQueue('statement-processing') private readonly statementQueue: Queue,
    @InjectQueue('workspace-jobs') private readonly workspaceQueue: Queue,
  ) {}

  private queueFor(kind: JobKind): Queue {
    return kind === 'clear' ? this.workspaceQueue : this.statementQueue;
  }

  async listJobs(tenantId: string, roleCode?: string): Promise<JobCenterItem[]> {
    // Round 4: the bell list uses the same scan timeout helper
    // as the write guards. A hanging Redis scan (or a hanging
    // getState while mapping) fails fast with easy words; the
    // bell keeps its last true list instead of polling a request
    // that never answers or faking an empty list.
    return withScanTimeout(
      (async () => {
        // Running jobs are scanned in full (never truncated behind
        // other tenants or finished history) so no screen can claim
        // "All done" while work runs. Finished history fills the rest.
        const [statementRunning, clearRunning, statementFinished, clearFinished] =
          await Promise.all([
            scanTenantJobs(this.statementQueue, tenantId, RUNNING_JOB_STATES),
            scanTenantJobs(this.workspaceQueue, tenantId, RUNNING_JOB_STATES),
            scanTenantJobs(this.statementQueue, tenantId, ['completed', 'failed']),
            scanTenantJobs(this.workspaceQueue, tenantId, ['completed', 'failed']),
          ]);
        const mapped = await Promise.all([
          ...statementRunning.map((j) => mapJob('statement', j as Job<JobData>, roleCode)),
          ...clearRunning.map((j) => mapJob('clear', j as Job<JobData>, roleCode)),
          ...statementFinished.map((j) => mapJob('statement', j as Job<JobData>, roleCode)),
          ...clearFinished.map((j) => mapJob('clear', j as Job<JobData>, roleCode)),
        ]);
        // Partition by mapped truth, not scan bucket: a waiting
        // job the user stopped maps to Stopped (round 4), so it
        // must not eat the running guarantee or sort as running.
        const running = mapped.filter((j) => j.status === 'waiting' || j.status === 'working');
        const finished = mapped.filter((j) => j.status !== 'waiting' && j.status !== 'working');
        running.sort((a, b) => a.createdAt - b.createdAt);
        finished.sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt));
        return [...running, ...finished.slice(0, Math.max(0, 20 - running.length))];
      })(),
      JOB_SCAN_TIMEOUT_MS,
    );
  }

  private async ownJob(tenantId: string, kind: JobKind, id: string): Promise<Job<JobData>> {
    if (kind !== 'statement' && kind !== 'clear') {
      throw new ValidationError('Unknown job type.');
    }
    const job = await this.queueFor(kind).getJob(id);
    if (!job || (job.data as JobData)?.tenantId !== tenantId) {
      throw new AuthorizationError('Job not found in this workspace.');
    }
    return job as Job<JobData>;
  }

  private assertClearOwner(kind: JobKind, roleCode?: string): void {
    if (kind === 'clear' && roleCode !== 'OWNER') {
      throw new AuthorizationError('Only the workspace owner can stop or retry deleting all data.');
    }
  }

  /**
   * Cancel: set the stop flag and let the worker stop at its next
   * safe point (waiting jobs stop before they start). The job
   * record stays, so Background jobs shows a true Stopped entry
   * — deleting the record hid it (round 2). A job stopped before
   * it starts shows Stopped with no Retry (round 4); only a job
   * that ran and stopped as a failed record can retry.
   * We never pretend it stopped before it did.
   */
  async cancelJob(
    tenantId: string,
    kind: JobKind,
    id: string,
    roleCode?: string,
  ): Promise<{ status: 'stopped' | 'stopping'; message: string }> {
    this.assertClearOwner(kind, roleCode);
    const job = await this.ownJob(tenantId, kind, id);
    const state = await job.getState();
    if (
      state === 'waiting' ||
      state === 'delayed' ||
      state === 'prioritized' ||
      state === 'waiting-children' ||
      state === 'active'
    ) {
      await job.updateData({ ...job.data, cancelRequested: true });
      return {
        status: 'stopping',
        message:
          state === 'active'
            ? 'Stopping at the next safe point. We will say what was kept.'
            : // Round 3 B2: do not promise a Stopped record — in
              // api-only mode no worker may consume a waiting job.
              // True now: it will not run and blocks nothing.
              'Stopping before it starts. It will not run, and it will not block other work.',
      };
    }
    throw new ConflictError('This job already finished. Nothing to stop.');
  }

  /**
   * Retry: statement processing resumes from saved rows (checkpoint),
   * clear-all delete is idempotent. No duplicate rows either way.
   * Only recoverable failures retry; clear retry is a fresh owner
   * authorization and strips any legacy confirm words from Redis.
   */
  async retryJob(
    tenantId: string,
    kind: JobKind,
    id: string,
    roleCode?: string,
  ): Promise<{ status: 'waiting'; message: string }> {
    this.assertClearOwner(kind, roleCode);
    const job = await this.ownJob(tenantId, kind, id);
    const state = await job.getState();
    if (state !== 'failed') {
      throw new ConflictError('Only a failed or stopped job can retry.');
    }
    if (!isRetryableJobError(job.failedReason)) {
      throw new ConflictError(
        kind === 'clear'
          ? 'This one cannot be retried. Start the delete again from Settings.'
          : 'This one cannot be retried. Please fix the file and upload it again.',
      );
    }
    if (kind === 'statement' && (await hasTenantRunningJob(this.workspaceQueue, tenantId))) {
      throw new ConflictError(CLEAR_RUNNING_MESSAGE);
    }
    if (kind === 'clear' && (await hasTenantRunningJob(this.statementQueue, tenantId))) {
      throw new ConflictError(STATEMENT_RUNNING_MESSAGE);
    }
    const data: JobData = { ...job.data, cancelRequested: false };
    delete data.confirmName;
    delete data.confirmPhrase;
    if (kind === 'clear') {
      data.authorizedAt = Date.now();
    }
    await job.updateData(data);
    // Round 3 cheap: a manual retry is a fresh start, so give it
    // its auto-retries back (statement attempts=2). Safe: statement
    // resumes from saved rows with no duplicates, clear delete is
    // idempotent, and unrecoverable errors still stop at once.
    await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
    return { status: 'waiting', message: 'Trying again in the background.' };
  }
}
