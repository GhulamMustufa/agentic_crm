import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { validateStatementSize } from '../../src/core/storage/statement-upload';
import { BankingController } from '../../src/modules/banking/controllers/banking.controller';
import { StatementProcessor } from '../../src/modules/banking/queues/statement.processor';
import {
  JobsService,
  friendlyJobError,
  isRetryableJobError,
  mapJob,
} from '../../src/modules/jobs/jobs.service';

/**
 * Phase 2 retest (builder): the exact fails Ghulam's retest found.
 * Written first, run red, then fixed. Mock jobs only, no real data.
 */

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
    attemptsMade: 0,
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

const stoppedWaiting = (kind: 'statement' | 'clear' = 'statement') =>
  fakeJob({
    id: kind === 'clear' ? 'c1' : 'job-1',
    name: kind === 'clear' ? 'clear-all-data' : 'process-statement',
    getState: async () => 'waiting',
    data:
      kind === 'clear'
        ? {
            tenantId: 't1',
            userId: 'owner1',
            cancelRequested: true,
            cancelRequestedAt: 8000,
            authorizedAt: 1000,
            confirmName: 'Acme Sdn Bhd',
            confirmPhrase: 'CLEAR ALL DATA',
          }
        : {
            tenantId: 't1',
            userId: 'u1',
            cancelRequested: true,
            cancelRequestedAt: 8000,
            dto: { fileName: 'a.pdf' },
          },
  });

describe('retest-4 cancel waiting then Retry really works', () => {
  it('stopped-before-start offers Retry (statement; clear owner only)', async () => {
    const s = await mapJob('statement', stoppedWaiting() as never, 'BOOKKEEPER');
    expect(s.status).toBe('stopped');
    expect(s.canRetry).toBe(true);
    expect(s.finishedAt).toBe(8000); // unread dot can see when it stopped
    const cOwner = await mapJob('clear', stoppedWaiting('clear') as never, 'OWNER');
    expect(cOwner.canRetry).toBe(true);
    const cOther = await mapJob('clear', stoppedWaiting('clear') as never, 'BOOKKEEPER');
    expect(cOther.canRetry).toBe(false);
  });

  it('retry stopped-before-start statement clears stop flag, stays queued, double-tap safe', async () => {
    const job = stoppedWaiting();
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect((job.data as { cancelRequested?: boolean }).cancelRequested).toBe(false);
    expect(job.retry).not.toHaveBeenCalled(); // still in queue: clearing flag is the retry
    // Double-tap: second tap is calm, not an error toast.
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).resolves.toMatchObject({
      status: 'waiting',
    });
    const mapped = await mapJob('statement', job as never);
    expect(mapped.status).toBe('waiting');
    expect(mapped.canCancel).toBe(true);
  });

  it('retry stopped-before-start clear: fresh owner authorization, no confirm words in Redis', async () => {
    const job = stoppedWaiting('clear');
    const svc = new JobsService(
      queueOf([]) as never,
      queueOf([job]) as never,
      ownerRepo() as never,
    );
    const before = Date.now();
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner1')).resolves.toMatchObject({
      status: 'waiting',
    });
    const data = job.data as Record<string, unknown>;
    expect(data.cancelRequested).toBe(false);
    expect(data.authorizedAt as number).toBeGreaterThanOrEqual(before);
    expect(data.confirmName).toBeUndefined();
    expect(data.confirmPhrase).toBeUndefined();
    // Double-tap safe for the owner too.
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner1')).resolves.toMatchObject({
      status: 'waiting',
    });
  });

  it('non-owner clear retry/cancel still blocked; other tenant still blocked', async () => {
    const job = stoppedWaiting('clear');
    const svc = new JobsService(queueOf([]) as never, queueOf([job]) as never);
    await expect(svc.retryJob('t1', 'clear', 'c1', 'BOOKKEEPER')).rejects.toThrow(/owner/i);
    await expect(svc.cancelJob('t1', 'clear', 'c1', 'BOOKKEEPER')).rejects.toThrow(/owner/i);
    expect((job.data as { cancelRequested?: boolean }).cancelRequested).toBe(true);
    await expect(svc.retryJob('t2', 'clear', 'c1', 'OWNER')).rejects.toThrow(/not found/i);
  });

  it('write guards still apply to stopped-before-start retry', async () => {
    const clearJob = stoppedWaiting('clear');
    const runningStatement = fakeJob({ id: 's-run', getState: async () => 'active' });
    const svc = new JobsService(
      queueOf([runningStatement]) as never,
      queueOf([clearJob]) as never,
      ownerRepo() as never,
    );
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner1')).rejects.toThrow(
      /being read/i,
    );
    expect((clearJob.data as { cancelRequested?: boolean }).cancelRequested).toBe(true);

    const statementJob = stoppedWaiting();
    const runningClear = fakeJob({
      id: 'c-run',
      name: 'clear-all-data',
      getState: async () => 'active',
      data: { tenantId: 't1', authorizedAt: Date.now() },
    });
    const svc2 = new JobsService(
      queueOf([statementJob]) as never,
      queueOf([runningClear]) as never,
    );
    await expect(svc2.retryJob('t1', 'statement', 'job-1', 'OWNER')).rejects.toThrow(
      /being deleted/i,
    );
    expect((statementJob.data as { cancelRequested?: boolean }).cancelRequested).toBe(true);
  });

  it('cancel double-tap is calm; cancel stamps when it stopped; done still refuses', async () => {
    const job = fakeJob({ getState: async () => 'waiting' });
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    await svc.cancelJob('t1', 'statement', 'job-1');
    expect(typeof (job.data as { cancelRequestedAt?: number }).cancelRequestedAt).toBe('number');
    await expect(svc.cancelJob('t1', 'statement', 'job-1')).resolves.toMatchObject({
      status: 'stopping',
    });

    const stoppedFailed = fakeJob({
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Rows saved so far are kept.',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const svc2 = new JobsService(queueOf([stoppedFailed]) as never, queueOf([]) as never);
    await expect(svc2.cancelJob('t1', 'statement', 'job-1')).resolves.toBeTruthy();

    const done = fakeJob({ getState: async () => 'completed' });
    const svc3 = new JobsService(queueOf([done]) as never, queueOf([]) as never);
    await expect(svc3.cancelJob('t1', 'statement', 'job-1')).rejects.toThrow(/finished/i);
    await expect(svc3.retryJob('t1', 'statement', 'job-1')).rejects.toThrow();
  });
});

describe('retest-3 duplicate upload is calm Done/already-uploaded, never false Failed', () => {
  it('legacy failed exact duplicate maps to done, no Retry', async () => {
    const job = fakeJob({
      getState: async () => 'failed',
      failedReason:
        'This statement was already uploaded. Check Statement History — no need to upload it again.',
      finishedOn: 9000,
    });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('done');
    expect(mapped.canRetry).toBe(false);
    expect(mapped.percent).toBe(100);
    expect(mapped.resultText).toMatch(/already uploaded/i);
    expect(mapped.errorText).toBeUndefined();
  });

  it.each([
    'Date collision: a statement for these dates was already uploaded for this account.',
    'A statement for 2026-01-01 to 2026-01-31 was already uploaded for this account.',
    'This statement was already uploaded and needs a bank account assigned. Check Statement History.',
  ])('actionable duplicate stays Failed with true words (reviewer round 2): %s', async (reason) => {
    const job = fakeJob({
      getState: async () => 'failed',
      failedReason: reason,
      finishedOn: 9000,
    });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('failed');
    expect(mapped.resultText).toBeUndefined();
    expect(mapped.errorText).toBeTruthy();
  });

  it('completed duplicate result maps to done/already-uploaded', async () => {
    const job = fakeJob({
      getState: async () => 'completed',
      finishedOn: 9000,
      returnvalue: { alreadyUploaded: true, transactionCount: 0, exceptionsCount: 0 },
    });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('done');
    expect(mapped.resultText).toMatch(/already uploaded/i);
    expect(mapped.canRetry).toBe(false);
  });

  it('processor duplicate race completes calmly, no failed email', async () => {
    const email = {
      sendStatementReadyEmail: vi.fn(async () => undefined),
      sendStatementFailedEmail: vi.fn(async () => undefined),
    };
    const processor = new StatementProcessor(
      {
        processStatementUpload: vi.fn(async () => {
          throw Object.assign(
            new Error('This statement was already uploaded. Check Statement History.'),
            { name: 'ConflictError', status: 409 },
          );
        }),
      } as never,
      { getObject: vi.fn(async () => Buffer.from('a,b\n1,2')) } as never,
      email as never,
      { user: { findUnique: vi.fn(async () => ({ email: 'a@example.com' })) } } as never,
      { getJob: vi.fn(async () => ({ data: { cancelRequested: false } })) } as never,
    );
    const job = fakeJob({
      data: {
        tenantId: 't1',
        userId: 'u1',
        dto: {
          fileName: 'a.csv',
          mimeType: 'text/csv',
          objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
        },
      },
    });
    const result = (await processor.process(job as never)) as Record<string, unknown>;
    expect(result.alreadyUploaded).toBe(true);
    expect(email.sendStatementFailedEmail).not.toHaveBeenCalled();
    expect(email.sendStatementReadyEmail).not.toHaveBeenCalled();
  });

  it('no duplicate bell entries for the same job id (transition between scans)', async () => {
    const runningCopy = fakeJob({ id: 'job-1', getState: async () => 'active' });
    const finishedCopy = fakeJob({
      id: 'job-1',
      getState: async () => 'completed',
      finishedOn: 9000,
      returnvalue: { transactionCount: 10, exceptionsCount: 0 },
    });
    const queue = {
      opts: { connection: { url: 'redis://localhost:6379' } },
      getJobs: vi.fn(async (states: string[]) =>
        states.includes('completed') ? [finishedCopy] : [runningCopy],
      ),
      getJob: vi.fn(async () => runningCopy),
      add: vi.fn(async () => ({ id: 'new-job' })),
    };
    const svc = new JobsService(queue as never, queueOf([]) as never);
    const jobs = await svc.listJobs('t1', 'OWNER');
    expect(jobs.filter((j) => j.id === 'job-1')).toHaveLength(1);
    expect(jobs[0]?.status).toBe('done'); // finished truth wins over the stale running copy
  });

  it('empty file blocked friendly before any job exists', async () => {
    expect(() => validateStatementSize(0, 'application/pdf')).toThrow(/empty/i);
    const queue = queueOf([]);
    const controller = new BankingController(
      {
        findStatementByHash: vi.fn(async () => null),
        assertFreePlanAllowsUpload: vi.fn(async () => undefined),
      } as never,
      {
        getObjectSize: vi.fn(async () => 0),
        hasObject: vi.fn(async () => true),
        deleteObject: vi.fn(async () => undefined),
        getPresignedUploadUrl: vi.fn(async () => 'https://example.invalid/upload'),
      } as never,
      queue as never,
    );
    const user = { tenantId: 't1', userId: 'u1' } as never;
    await expect(
      controller.getPresignedUrl(user, {
        fileName: 'empty.pdf',
        mimeType: 'application/pdf',
        fileSize: 0,
      } as never),
    ).rejects.toThrow(/empty/i);
    await expect(
      controller.queueUpload(user, {
        fileName: 'empty.pdf',
        mimeType: 'application/pdf',
        objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
      } as never),
    ).rejects.toThrow(/empty/i);
    expect(queue.add).not.toHaveBeenCalled();
    // Backstop path (job somehow created): bell words stay friendly
    // empty-file words, never generic, and Retry is not offered.
    const emptyReason = 'This file is empty. Nothing was added. Choose a PDF or CSV with rows.';
    expect(friendlyJobError(emptyReason)).toMatch(/file is empty/i);
    expect(isRetryableJobError(emptyReason)).toBe(false);
  });
});

describe('retest-1/2/3 frontend wiring (source, same style as round4)', () => {
  const bell = () =>
    readFileSync(join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'), 'utf8');
  const banking = () =>
    readFileSync(join(process.cwd(), 'frontend/src/app/(dashboard)/banking/page.tsx'), 'utf8');

  it('panel is non-blocking: no full-screen overlay, Escape + outside click close', () => {
    const src = bell();
    expect(src).not.toMatch(/fixed inset-0/);
    expect(src).toMatch(/Escape/);
    expect(src).toMatch(/mousedown|pointerdown/);
    expect(src).toMatch(/w-\[min\(92vw,380px\)\]/); // mobile 360 fits
  });

  it('first load: fast retry, no localStorage read in first render, seen only after true load', () => {
    const src = bell();
    expect(src).toMatch(/nextPollDelayMs/);
    // Hydration: initial state must not read localStorage.
    expect(src).not.toMatch(/useState[^\n]*\n?[^\n]*localStorage\.getItem/);
    expect(src).toMatch(/loadedOk/);
  });

  it('one done toast: banking poll and bell share the same toast id; duplicate card is calm', () => {
    const bank = banking();
    expect(bank).toMatch(/id: `job-statement:\$\{jobId\}`/);
    expect(bank).toMatch(/Already uploaded/);
    expect(bank).toMatch(/Open it/);
    const src = bell();
    expect(src).toMatch(/dedupeJobs/);
    expect(src).toMatch(/mergeJobPercents|monotonic/);
  });
});
