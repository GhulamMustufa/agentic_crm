import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Optional } from '@nestjs/common';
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
import {
  NEEDS_BANK_ACCOUNT_MESSAGE,
  UNFINISHED_STATEMENT_MESSAGE,
  isExactDuplicateStatementError,
  isNeedsBankAccountError,
  isPeriodCollisionError,
  isUnfinishedStatementError,
} from '../banking/duplicate-statement';
import {
  TENANT_REPOSITORY_TOKEN,
  type ITenantRepository,
} from '../organization/domain/tenant.repository.interface';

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
  /** When the user stopped it: lets a stopped-before-start job
   * show a true finished time for the unread dot (retest). */
  cancelRequestedAt?: number;
  /** Clear jobs only: when the owner confirmed. Confirm words are
   * never stored in Redis (round 2). Legacy fields are stripped
   * on retry so old jobs cannot keep them either. */
  authorizedAt?: number;
  /** Round 3 B2: when the user tapped Retry on a stopped job. */
  retryRequestedAt?: number;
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
    if (r.alreadyUploaded === true) {
      return ALREADY_UPLOADED_RESULT_TEXT;
    }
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

/** Duplicate upload is calm, not a failure (retest): the first
 * copy is already in, no rows were doubled, nothing to retry. */
export const ALREADY_UPLOADED_RESULT_TEXT =
  'Already uploaded — no rows were doubled. Open the first copy in Statement History.';

export function isAlreadyUploadedJobError(reason?: string): boolean {
  // Exact duplicate only (reviewer round 2). Needs-account and
  // period collisions stay Failed/actionable, never calm Done.
  return isExactDuplicateStatementError(reason);
}

/** Easy errors we wrote ourselves and may show as-is. Anything
 * else (database, network, stack words) becomes one safe line —
 * an allowlist, never a passthrough (round 2). */
const FRIENDLY_ERROR_PATTERNS = [
  /^Stopped by you\./,
  /needs a bank account/i,
  /already in but did not finish/i,
  /statement for these dates/i,
  /already uploaded/i,
  /file is empty/i,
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
  if (isNeedsBankAccountError(raw)) {
    // No assign tap exists (round 3): honest delete/choose/upload.
    return NEEDS_BANK_ACCOUNT_MESSAGE;
  }
  if (isUnfinishedStatementError(raw)) {
    return UNFINISHED_STATEMENT_MESSAGE;
  }
  if (isPeriodCollisionError(raw)) {
    return 'A statement for these dates is already in for this account. Check Statement History first — the other copy may still need finishing. No rows were doubled.';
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
  // Exact duplicate, needs-account and unfinished: retrying the
  // same job cannot fix any of them (round 3 — there is no assign
  // tap; the fix is delete the copy, choose account, re-upload).
  /^This statement was already uploaded(?!\s+and\b)/i,
  /needs a bank account/i,
  /already in but did not finish/i,
  /file is empty/i,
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
  /statement for .* was already uploaded for this account/i,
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
  // Retest: Retry IS offered and works — retryJob clears the stop
  // flag (the job is still queued), with fresh owner authorization
  // for clear. It used to refuse, leaving no way back.
  const stoppedBeforeStart =
    (NOT_STARTED_JOB_STATES as string[]).includes(state) && Boolean(data.cancelRequested);
  // Retest: a duplicate that raced past the pre-check and failed
  // in the processor is not a failure — the first copy is in.
  // Show Done/already-uploaded, never false Failed, no Retry.
  const duplicateDone =
    kind === 'statement' && state === 'failed' && isAlreadyUploadedJobError(job.failedReason);
  // Round 3: a legacy job that "completed" as NEEDS_REVIEW added
  // zero rows. That is Failed needs-account, never Done.
  const needsAccountDone =
    kind === 'statement' &&
    state === 'completed' &&
    (job.returnvalue as { statement?: { status?: string } } | undefined)?.statement?.status ===
      'NEEDS_REVIEW';
  // Round 4: 'unknown' means BullMQ cannot place the job in any
  // state. Never fake 'waiting' (running) for it; say plainly we
  // could not check it, with no Cancel/Retry promise.
  const unknown = state === 'unknown';
  const status: JobStatus = needsAccountDone
    ? 'failed'
    : state === 'completed' || duplicateDone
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
        : needsAccountDone || stoppedBeforeStart || unknown || rawPercent === null
          ? null
          : Math.min(99, Math.max(0, Math.round(rawPercent))),
    detail: stoppedBeforeStart
      ? stoppedBeforeStartText
      : status === 'working' || status === 'waiting'
        ? data.cancelRequested
          ? 'Stopping at the next safe point…'
          : progressDetail(progress)
        : undefined,
    resultText: duplicateDone
      ? ALREADY_UPLOADED_RESULT_TEXT
      : status === 'done'
        ? resultText(kind, job.returnvalue)
        : undefined,
    // Stopped-before-start and unknown get their own true words,
    // never the generic "something went wrong" line (round 4).
    errorText: needsAccountDone
      ? NEEDS_BANK_ACCOUNT_MESSAGE
      : stoppedBeforeStart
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
    // Failed recoverable jobs retry via BullMQ; stopped-before-
    // start retries by clearing the stop flag (retest). Unknown
    // and duplicate-done never offer Retry.
    canRetry:
      ((state === 'failed' && isRetryableJobError(job.failedReason)) || stoppedBeforeStart) &&
      (kind !== 'clear' || roleCode === 'OWNER'),
    createdAt: job.timestamp || Date.now(),
    startedAt: job.processedOn || undefined,
    // Stopped-before-start has no BullMQ finished time; the stop
    // time is its true finish, so the unread dot works (retest).
    finishedAt: job.finishedOn || (stoppedBeforeStart ? data.cancelRequestedAt : undefined),
  };
}

/** Round 3 B2: how long retry watches for a stale-snapshot
 * stopped-failed record after clearing the stop flag. Longer
 * than the old 500ms (a clear rollback can take longer), still
 * bounded so the tap never hangs. */
export const RETRY_RECHECK_WINDOW_MS = 5000;

function isStoppedByYouReason(reason?: string): boolean {
  return /^Stopped by you\./i.test((reason || '').trim());
}

/** Clear only: failures from the worker's stale snapshot (old
 * confirm time / old owner). The retry already re-authorized
 * fresh as the verified owner, so retrying these is safe. */
function isClearStaleSnapshotReason(reason?: string): boolean {
  return /confirmation is too old|confirm again|authorization.*old|only the workspace owner|exact company name|CLEAR ALL DATA/i.test(
    reason || '',
  );
}

@Injectable()
export class JobsService {
  constructor(
    @InjectQueue('statement-processing') private readonly statementQueue: Queue,
    @InjectQueue('workspace-jobs') private readonly workspaceQueue: Queue,
    @Optional()
    @Inject(TENANT_REPOSITORY_TOKEN)
    private readonly tenantRepo?: ITenantRepository,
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
        // Retest: a job changing state between the running and
        // finished scans must appear once only; finished truth wins.
        const byKey = new Map<string, JobCenterItem>();
        for (const item of mapped) {
          const key = `${item.kind}:${item.id}`;
          const prev = byKey.get(key);
          const prevRunning = prev && (prev.status === 'waiting' || prev.status === 'working');
          const itemRunning = item.status === 'waiting' || item.status === 'working';
          if (!prev || (prevRunning && !itemRunning)) {
            byKey.set(key, item);
          }
        }
        const deduped = [...byKey.values()];
        // Partition by mapped truth, not scan bucket: a waiting
        // job the user stopped maps to Stopped (round 4), so it
        // must not eat the running guarantee or sort as running.
        const running = deduped.filter((j) => j.status === 'waiting' || j.status === 'working');
        const finished = deduped.filter((j) => j.status !== 'waiting' && j.status !== 'working');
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
   * it starts shows Stopped with Retry (retest: retry clears the
   * stop flag). Double-tap cancel is calm, never an error.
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
      if (!(job.data as JobData)?.cancelRequested) {
        await job.updateData({
          ...job.data,
          cancelRequested: true,
          cancelRequestedAt: Date.now(),
        });
      }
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
    // Double-tap after it already stopped: calm, it is stopped.
    if (state === 'failed' && (job.failedReason || '').toLowerCase().includes('stopped by you')) {
      return { status: 'stopped', message: 'Already stopped. Nothing more to stop.' };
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
    userId?: string,
    opts?: { recheckWindowMs?: number; recheckPollMs?: number },
  ): Promise<{ status: 'waiting'; message: string }> {
    this.assertClearOwner(kind, roleCode);
    const job = await this.ownJob(tenantId, kind, id);
    if (kind === 'clear') {
      // Reviewer round 2: retry is a fresh owner authorization by
      // the RETRYING user. Verify current DB membership (a stale
      // OWNER role / demoted user is refused), fail closed with
      // no actor, and record the retrying owner below so the
      // worker rechecks the right person. Confirm words are
      // never stored in Redis.
      const membership =
        userId && this.tenantRepo ? await this.tenantRepo.findMembership(tenantId, userId) : null;
      if (!membership || membership.status !== 'ACTIVE' || membership.roleCode !== 'OWNER') {
        throw new AuthorizationError(
          'Only the workspace owner can retry deleting all data. Nothing was deleted.',
        );
      }
    }
    const state = await job.getState();
    const stoppedBeforeStart =
      (NOT_STARTED_JOB_STATES as string[]).includes(state) &&
      Boolean((job.data as JobData)?.cancelRequested);
    if (state !== 'failed' && !stoppedBeforeStart) {
      // Double-tap / stale screen: already queued or working is
      // calm success, not an error toast (retest). Done still refuses.
      if (
        state === 'waiting' ||
        state === 'delayed' ||
        state === 'prioritized' ||
        state === 'waiting-children' ||
        state === 'active'
      ) {
        return { status: 'waiting', message: 'Already working in the background.' };
      }
      throw new ConflictError('Only a failed or stopped job can retry.');
    }
    if (state === 'failed' && !isRetryableJobError(job.failedReason)) {
      throw new ConflictError(
        kind === 'clear'
          ? 'This one cannot be retried. Start the delete again from Settings.'
          : isAlreadyUploadedJobError(job.failedReason)
            ? ALREADY_UPLOADED_RESULT_TEXT
            : 'This one cannot be retried. Please fix the file and upload it again.',
      );
    }
    // Write guards first, before changing anything: a refused
    // retry must leave the stopped job exactly as it was.
    if (kind === 'statement' && (await hasTenantRunningJob(this.workspaceQueue, tenantId))) {
      throw new ConflictError(CLEAR_RUNNING_MESSAGE);
    }
    if (kind === 'clear' && (await hasTenantRunningJob(this.statementQueue, tenantId))) {
      throw new ConflictError(STATEMENT_RUNNING_MESSAGE);
    }
    const retryRequestedAt = Date.now();
    const data: JobData = { ...job.data, cancelRequested: false, retryRequestedAt };
    delete data.cancelRequestedAt;
    delete data.confirmName;
    delete data.confirmPhrase;
    if (kind === 'clear') {
      // Fresh owner authorization by the retrying owner (verified
      // above); confirm words never in Redis.
      data.authorizedAt = retryRequestedAt;
      data.userId = userId;
    }
    await job.updateData(data);
    if (stoppedBeforeStart) {
      // Still queued: clearing the stop flag is the retry. Race
      // (rounds 2-3): a worker may have grabbed it with the stale
      // cancel snapshot and mark it stopped-failed just after we
      // clear the flag. Watch a longer bounded window, re-fetching
      // the FRESH job/reason each time, and retry ONLY a true
      // stopped-by-you record (clear: stale confirm/owner snapshot
      // too, since this retry re-authorized fresh). A fast
      // unrecoverable failure is never resurrected, and a cancel
      // tapped after this retry is never overridden.
      const deadline = Date.now() + (opts?.recheckWindowMs ?? RETRY_RECHECK_WINDOW_MS);
      const pollMs = opts?.recheckPollMs ?? 100;
      for (;;) {
        const fresh = await this.queueFor(kind)
          .getJob(id)
          .catch(() => null);
        if (!fresh || (fresh.data as JobData)?.tenantId !== tenantId) {
          throw new ConflictError(
            'We could not check this job just now. Your data is safe. Wait a moment, then tap Retry again.',
          );
        }
        const nowState = await fresh.getState().catch(() => 'unknown');
        if (nowState === 'failed') {
          const reason = fresh.failedReason || '';
          const freshData = (fresh.data || {}) as JobData;
          const cancelledAgain =
            Boolean(freshData.cancelRequested) &&
            (freshData.cancelRequestedAt ?? 0) > retryRequestedAt;
          const retryableRecord =
            isStoppedByYouReason(reason) ||
            (kind === 'clear' && isClearStaleSnapshotReason(reason));
          if (cancelledAgain || !retryableRecord) {
            // Truthful refusal: say what really happened.
            throw new ConflictError(
              cancelledAgain
                ? 'Stopped by you. Tap Retry in Background jobs if you want it to run.'
                : friendlyJobError(reason),
            );
          }
          // Re-apply the retry marker / fresh owner auth on the
          // fresh record in case a stale write lost them.
          const freshRetryData: JobData = {
            ...freshData,
            cancelRequested: false,
            retryRequestedAt,
          };
          delete freshRetryData.cancelRequestedAt;
          delete freshRetryData.confirmName;
          delete freshRetryData.confirmPhrase;
          if (kind === 'clear') {
            freshRetryData.authorizedAt = retryRequestedAt;
            freshRetryData.userId = userId;
          }
          await fresh.updateData(freshRetryData);
          await fresh.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
          return { status: 'waiting', message: 'Trying again in the background.' };
        }
        if (nowState === 'completed') {
          return {
            status: 'waiting',
            message: 'It finished — check Background jobs for the result.',
          };
        }
        if (nowState !== 'active' && nowState !== 'unknown') {
          break; // still queued: will run with the flag cleared
        }
        if (Date.now() >= deadline) {
          if (nowState === 'unknown') {
            throw new ConflictError(
              'We could not check this job just now. Your data is safe. Wait a moment, then tap Retry again.',
            );
          }
          // Still working with the stop cleared; the marker stays
          // so processors honour the retry. Say so plainly.
          return {
            status: 'waiting',
            message:
              'Still working in the background. If it shows Stopped in a moment, tap Retry again.',
          };
        }
        await new Promise((r) => setTimeout(r, Math.min(pollMs, deadline - Date.now())));
      }
      return { status: 'waiting', message: 'Trying again in the background.' };
    }
    // Round 3 cheap: a manual retry is a fresh start, so give it
    // its auto-retries back (statement attempts=2). Safe: statement
    // resumes from saved rows with no duplicates, clear delete is
    // idempotent, and unrecoverable errors still stop at once.
    await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
    return { status: 'waiting', message: 'Trying again in the background.' };
  }
}
