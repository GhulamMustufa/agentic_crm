import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { hasTenantRunningJob } from '../../src/core/queue/tenant-jobs';
import { ClearWriteGuardInterceptor } from '../../src/modules/jobs/clear-write-guard.interceptor';
import {
  JobsService,
  friendlyJobError,
  isRetryableJobError,
  mapJob,
} from '../../src/modules/jobs/jobs.service';
import { OrganizationController } from '../../src/modules/organization/controllers/organization.controller';
import { WorkspaceClearProcessor } from '../../src/modules/organization/queues/workspace-clear.processor';

function fakeJob(partial: Record<string, unknown> = {}) {
  const job: Record<string, unknown> = {
    id: 'job-1',
    name: 'process-statement',
    data: { tenantId: 't1', userId: 'u1', dto: { fileName: 'maybank.pdf' } },
    progress: { percent: 25 },
    timestamp: 1000,
    processedOn: 2000,
    finishedOn: undefined,
    failedReason: undefined,
    returnvalue: undefined,
    opts: { attempts: 2 },
    attemptsMade: 2,
    getState: vi.fn(async () => 'active'),
    remove: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    updateData: vi.fn(async (d: unknown) => {
      job.data = d;
    }),
    updateProgress: vi.fn(async () => undefined),
    ...partial,
  };
  return job;
}

function queueOf(jobs: Record<string, unknown>[]) {
  return {
    opts: { connection: { url: 'redis://localhost:6379' } },
    getJobs: vi.fn(async (states: string[], start = 0, end = -1) => {
      const inState: Record<string, unknown>[] = [];
      for (const j of jobs) {
        const st = await (j.getState as () => Promise<string>)();
        if (states.includes(st)) {
          inState.push(j);
        }
      }
      return end < 0 ? inState.slice(start) : inState.slice(start, end + 1);
    }),
    getJob: vi.fn(async (id: string) => jobs.find((j) => j.id === id)),
    add: vi.fn(async (name: string, data: unknown) => ({ id: 'new-job', name, data })),
  };
}

/** Clear retry verifies current DB OWNER membership (round 2). */
const ownerRepo = () => ({
  findMembership: vi.fn(async () => ({
    tenantId: 't1',
    userId: 'owner1',
    roleCode: 'OWNER',
    status: 'ACTIVE',
  })),
});

const hangingQueue = () => ({
  opts: { connection: { url: 'redis://localhost:6379' } },
  // Redis never answers: the scan promise never settles.
  getJobs: vi.fn(() => new Promise<never>(() => undefined)),
  getJob: vi.fn(async () => undefined),
  add: vi.fn(async () => ({ id: 'new-job' })),
});

describe('round3-B1 write guard fails closed fast when Redis scan hangs', () => {
  it('hanging queue: write refused with easy Conflict in under 3s, handler never runs', async () => {
    const guard = new ClearWriteGuardInterceptor(hangingQueue() as never);
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          url: '/api/v1/invoices',
          user: { tenantId: 't1', userId: 'u1' },
        }),
      }),
    } as never;
    const next = { handle: vi.fn(() => of('ok')) };
    const started = Date.now();
    await expect(guard.intercept(ctx, next)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/could not check background jobs/i),
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('hasTenantRunningJob itself times out fail-closed with easy Conflict', async () => {
    const started = Date.now();
    await expect(hasTenantRunningJob(hangingQueue() as never, 't1')).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/could not check background jobs.*nothing was changed/i),
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('round3-B2 cancelled waiting statement must not block clear forever (api-only)', () => {
  it('api-only: waiting cancel-requested statement (no worker to consume it) does not block clear', async () => {
    const waitingCancelled = fakeJob({
      id: 's1',
      getState: async () => 'waiting',
      data: { tenantId: 't1', userId: 'u1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const workspaceQueue = queueOf([]);
    const controller = new OrganizationController(
      {} as never,
      { assertCanClear: vi.fn(async () => undefined) } as never,
      workspaceQueue as never,
      queueOf([waitingCancelled]) as never,
    );
    const user = { tenantId: 't1', userId: 'u1', roleCode: 'OWNER' } as never;
    const res = await controller.clearAllData(user, 't1', {
      confirmName: 'Acme Sdn Bhd',
      confirmPhrase: 'CLEAR ALL DATA',
    });
    expect(res.data.status).toBe('QUEUED');
    expect(workspaceQueue.add).toHaveBeenCalled();
  });

  it('active cancel-requested statement still blocks clear; waiting non-cancelled still blocks', async () => {
    const user = { tenantId: 't1', userId: 'u1', roleCode: 'OWNER' } as never;
    const mk = (job: Record<string, unknown>) =>
      new OrganizationController(
        {} as never,
        { assertCanClear: vi.fn(async () => undefined) } as never,
        queueOf([]) as never,
        queueOf([job]) as never,
      );
    const activeCancelled = fakeJob({
      id: 's1',
      getState: async () => 'active',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    await expect(
      mk(activeCancelled).clearAllData(user, 't1', {
        confirmName: 'Acme Sdn Bhd',
        confirmPhrase: 'CLEAR ALL DATA',
      }),
    ).rejects.toThrow(/bank file is still being read/i);

    const waitingRunning = fakeJob({ id: 's2', getState: async () => 'waiting' });
    await expect(
      mk(waitingRunning).clearAllData(user, 't1', {
        confirmName: 'Acme Sdn Bhd',
        confirmPhrase: 'CLEAR ALL DATA',
      }),
    ).rejects.toThrow(/bank file is still being read/i);
  });

  it('clear retry is not blocked by a cancelled waiting statement', async () => {
    const failedClear = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Nothing was deleted.',
      data: { tenantId: 't1', authorizedAt: Date.now() },
    });
    const waitingCancelled = fakeJob({
      id: 's1',
      getState: async () => 'delayed',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const svc = new JobsService(
      queueOf([waitingCancelled]) as never,
      queueOf([failedClear]) as never,
      ownerRepo() as never,
    );
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner1')).resolves.toMatchObject({
      status: 'waiting',
    });
  });

  it('cancel message for a waiting job does not promise a Stopped record that may never come', async () => {
    const waiting = fakeJob({ getState: async () => 'waiting' });
    const svc = new JobsService(queueOf([waiting]) as never, queueOf([]) as never);
    const res = await svc.cancelJob('t1', 'statement', 'job-1', 'BOOKKEEPER');
    expect(res.message).toMatch(/will not run/i);
    expect(res.message).not.toMatch(/will show as Stopped/i);
    const mapped = await mapJob('statement', waiting as never);
    expect(mapped.detail).toMatch(/will not run/i);
  });
});

describe('round3-B3 owner / stale-confirm clear errors show real easy words', () => {
  it('friendlyJobError keeps owner and stale-confirm meaning, not the generic line', () => {
    const owner = friendlyJobError(
      'Only the workspace owner can clear all data. Nothing was deleted.',
    );
    expect(owner).toMatch(/only the workspace owner/i);
    expect(owner).toMatch(/nothing was deleted/i);
    expect(owner).not.toMatch(/something went wrong/i);

    const stale = friendlyJobError(
      'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.',
    );
    expect(stale).toMatch(/confirm again/i);
    expect(stale).toMatch(/nothing was deleted/i);
    expect(stale).not.toMatch(/something went wrong/i);
  });

  it('mapJob: owner failure shows easy words and no retry; stale shows easy words, owner may retry', async () => {
    const ownerJob = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: async () => 'failed',
      failedReason: 'Only the workspace owner can clear all data. Nothing was deleted.',
      data: { tenantId: 't1', userId: 'u2' },
      finishedOn: 5000,
    });
    const ownerItem = await mapJob('clear', ownerJob as never, 'OWNER');
    expect(ownerItem.errorText).toMatch(/only the workspace owner/i);
    expect(ownerItem.canRetry).toBe(false);

    const staleJob = fakeJob({
      id: 'c2',
      name: 'clear-all-data',
      getState: async () => 'failed',
      failedReason:
        'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.',
      data: { tenantId: 't1', userId: 'u1' },
      finishedOn: 5000,
    });
    const staleItem = await mapJob('clear', staleJob as never, 'OWNER');
    expect(staleItem.errorText).toMatch(/confirm again/i);
    // Manual retry re-authorizes as owner, so retry is the fix here.
    expect(staleItem.canRetry).toBe(true);
  });

  it('clear processor keeps the easy owner/stale words as unrecoverable (no auto-retry loop)', async () => {
    for (const message of [
      'Only the workspace owner can clear all data. Nothing was deleted.',
      'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.',
    ]) {
      const svc = {
        clearAllDataAuthorized: vi.fn(async () => {
          throw new Error(message);
        }),
      };
      const proc = new WorkspaceClearProcessor(
        svc as never,
        queueOf([]) as never,
        queueOf([]) as never,
      );
      const job = fakeJob({
        id: 'c1',
        name: 'clear-all-data',
        data: { tenantId: 't1', userId: 'u1', authorizedAt: Date.now() },
      });
      await expect(proc.process(job as never)).rejects.toMatchObject({
        name: 'UnrecoverableError',
        message,
      });
    }
  });
});

describe('round3 cheap: unrecoverable retry list + fresh attempts on manual retry', () => {
  it('object-not-found and date/period collision cannot retry and show easy words', async () => {
    for (const reason of [
      'Object not found in memory or disk storage: tenants/t1/statements/abc',
      'The file did not finish uploading. Please try uploading it again.',
      'Date collision: statement period overlaps an existing statement',
      'Period collision for this bank account',
      'Statement covering period 2026-01-01 to 2026-01-31 already exists for bank account Operating',
    ]) {
      expect(isRetryableJobError(reason)).toBe(false);
      const job = fakeJob({ getState: async () => 'failed', failedReason: reason });
      const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
      // Collisions stay Failed/actionable (reviewer round 2);
      // blind retry still refuses with cannot-retry words.
      await expect(svc.retryJob('t1', 'statement', 'job-1', 'OWNER')).rejects.toThrow(
        /cannot be retried|already uploaded/i,
      );
      expect((await mapJob('statement', job as never)).canRetry).toBe(false);
    }
    expect(friendlyJobError('Object not found in memory or disk storage: tenants/t1/x')).toMatch(
      /did not finish uploading/i,
    );
    expect(friendlyJobError('Date collision: period overlaps')).toMatch(/these dates/i);
  });

  it('manual retry resets attempts so a transient failure gets its auto-retries again', async () => {
    const stopped = fakeJob({
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Rows saved so far are kept.',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const svc = new JobsService(queueOf([stopped]) as never, queueOf([]) as never);
    await svc.retryJob('t1', 'statement', 'job-1', 'OWNER');
    expect(stopped.retry).toHaveBeenCalledWith(
      'failed',
      expect.objectContaining({ resetAttemptsMade: true }),
    );
  });
});
