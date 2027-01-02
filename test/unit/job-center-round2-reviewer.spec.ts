import { describe, expect, it, vi } from 'vitest';

import {
  BankingController,
  plainStatementError,
} from '../../src/modules/banking/controllers/banking.controller';
import { StatementProcessor } from '../../src/modules/banking/queues/statement.processor';
import {
  JobsService,
  friendlyJobError,
  isAlreadyUploadedJobError,
  isRetryableJobError,
  mapJob,
} from '../../src/modules/jobs/jobs.service';
import { WorkspaceClearProcessor } from '../../src/modules/organization/queues/workspace-clear.processor';

/** Reviewer round 2 BLOCKs: written first, run red, then fixed. */

const NEEDS_ACCOUNT =
  'This statement was already uploaded and needs a bank account assigned. Check Statement History.';
const PERIOD =
  'A statement for 2026-01-01 to 2026-01-31 was already uploaded for this account. Check Statement History below.';
const EXACT =
  'This statement was already uploaded. Check Statement History — no need to upload it again.';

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

const ownerRepo = (roleCode: string | null, status = 'ACTIVE') => ({
  findMembership: vi.fn(async () =>
    roleCode === null ? null : { tenantId: 't1', userId: 'owner2', roleCode, status },
  ),
});

describe('round2-2 duplicate regex masks actionable failures', () => {
  it('only the exact duplicate sentence is already-uploaded Done', () => {
    expect(isAlreadyUploadedJobError(EXACT)).toBe(true);
    expect(isAlreadyUploadedJobError(NEEDS_ACCOUNT)).toBe(false);
    expect(isAlreadyUploadedJobError(PERIOD)).toBe(false);
    expect(isAlreadyUploadedJobError('Date collision: period overlaps')).toBe(false);
    expect(
      isAlreadyUploadedJobError(
        'Statement covering period 2026-01-01 to 2026-01-31 already exists for bank account Operating',
      ),
    ).toBe(false);
  });

  it.each([
    [NEEDS_ACCOUNT, /bank account/i],
    [PERIOD, /these dates|for this account/i],
  ])('bell: actionable failure stays Failed with true words: %s', async (reason, words) => {
    const job = fakeJob({ getState: async () => 'failed', failedReason: reason, finishedOn: 9000 });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('failed');
    expect(mapped.resultText).toBeUndefined();
    expect(mapped.errorText).toMatch(words);
    expect(friendlyJobError(reason)).toMatch(words);
    expect(plainStatementError(reason)).toMatch(words);
    expect(plainStatementError(reason)).not.toMatch(/no need to upload it again/i);
  });

  it('needs-account cannot blind-retry (round 3: no assign tap); period collision cannot either', () => {
    expect(isRetryableJobError(NEEDS_ACCOUNT)).toBe(false);
    expect(isRetryableJobError(PERIOD)).toBe(false);
    expect(isRetryableJobError(EXACT)).toBe(false);
  });

  it.each([NEEDS_ACCOUNT, PERIOD])(
    'processor: actionable failure is Failed (throws), never calm Done: %s',
    async (reason) => {
      const email = {
        sendStatementReadyEmail: vi.fn(async () => undefined),
        sendStatementFailedEmail: vi.fn(async () => undefined),
      };
      const processor = new StatementProcessor(
        {
          processStatementUpload: vi.fn(async () => {
            throw Object.assign(new Error(reason), { name: 'ConflictError', status: 409 });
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
      await expect(processor.process(job as never)).rejects.toThrow(reason.slice(0, 40));
      expect(email.sendStatementFailedEmail).toHaveBeenCalled();
    },
  );

  it.each([NEEDS_ACCOUNT, PERIOD])(
    'banking job status: actionable failure stays failed, exact duplicate completes: %s',
    async (reason) => {
      const mk = (failedReason: string) =>
        new BankingController(
          {} as never,
          {} as never,
          queueOf([
            fakeJob({
              getState: async () => 'failed',
              failedReason,
              data: { tenantId: 't1', dto: { fileName: 'a.pdf' } },
            }),
          ]) as never,
        );
      const user = { tenantId: 't1', userId: 'u1' } as never;
      const bad = await mk(reason).getJobStatus(user, 'job-1');
      expect(bad.data.state).toBe('failed');
      expect(bad.data.failedReason).toBeTruthy();
      const exact = await mk(EXACT).getJobStatus(user, 'job-1');
      expect(exact.data.state).toBe('completed');
    },
  );
});

describe('round2-3 cancel-waiting retry race (active snapshot)', () => {
  it('statement processor trusts fresh flag over stale snapshot cancel=true', async () => {
    const processor = new StatementProcessor(
      {
        processStatementUpload: vi.fn(async () => ({
          statement: {
            id: 's1',
            fileName: 'a.csv',
            status: 'RECONCILED',
            totalDebitsCents: 0n,
            totalCreditsCents: 0n,
          },
          transactions: [],
          proposals: [],
          exceptions: [],
          lineCount: 3,
          exceptionsCount: 0,
        })),
      } as never,
      { getObject: vi.fn(async () => Buffer.from('a,b\n1,2')) } as never,
      undefined,
      undefined,
      // Retry already cleared the flag in Redis; snapshot is stale.
      { getJob: vi.fn(async () => ({ data: { cancelRequested: false } })) } as never,
    );
    const job = fakeJob({
      data: {
        tenantId: 't1',
        userId: 'u1',
        cancelRequested: true,
        dto: {
          fileName: 'a.csv',
          mimeType: 'text/csv',
          objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
        },
      },
    });
    const result = (await processor.process(job as never)) as Record<string, unknown>;
    expect(result.transactionCount).toBe(3);
  });

  it('clear processor trusts fresh flag over stale snapshot cancel=true', async () => {
    const clearService = {
      clearAllDataAuthorized: vi.fn(async () => ({ deleted: { bankStatement: 1 } })),
    };
    const queue = {
      opts: { connection: {} },
      getJob: vi.fn(async () => ({ data: { cancelRequested: false } })),
      getJobs: vi.fn(async () => []),
    };
    const proc = new WorkspaceClearProcessor(
      clearService as never,
      queue as never,
      { getJobs: vi.fn(async () => []) } as never,
    );
    const job = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      data: { tenantId: 't1', userId: 'owner1', authorizedAt: Date.now(), cancelRequested: true },
    });
    await expect(proc.process(job as never)).resolves.toMatchObject({
      deleted: { bankStatement: 1 },
    });
    expect(clearService.clearAllDataAuthorized).toHaveBeenCalled();
  });

  it('retry rechecks briefly: worker marks stopped-failed just after clear, retry still lands', async () => {
    const states = ['waiting', 'active', 'active', 'failed'];
    let i = 0;
    const job = fakeJob({
      getState: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
      failedReason: 'Stopped by you. Rows saved so far are kept.',
      data: {
        tenantId: 't1',
        userId: 'u1',
        cancelRequested: true,
        cancelRequestedAt: 8000,
        dto: { fileName: 'a.pdf' },
      },
    });
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect(job.retry).toHaveBeenCalledWith(
      'failed',
      expect.objectContaining({ resetAttemptsMade: true }),
    );
  });
});

describe('round2-4 clear retry actor', () => {
  const clearWaiting = () =>
    fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: async () => 'waiting',
      data: {
        tenantId: 't1',
        userId: 'old-owner',
        cancelRequested: true,
        cancelRequestedAt: 8000,
        authorizedAt: 1000,
        confirmName: 'Acme Sdn Bhd',
        confirmPhrase: 'CLEAR ALL DATA',
      },
    });

  it('records the retrying owner as actor, fresh authorization, no confirm words', async () => {
    const job = clearWaiting();
    const repo = ownerRepo('OWNER');
    const svc = new JobsService(queueOf([]) as never, queueOf([job]) as never, repo as never);
    const before = Date.now();
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner2')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect(repo.findMembership).toHaveBeenCalledWith('t1', 'owner2');
    const data = job.data as Record<string, unknown>;
    expect(data.userId).toBe('owner2');
    expect(data.authorizedAt as number).toBeGreaterThanOrEqual(before);
    expect(data.confirmName).toBeUndefined();
    expect(data.confirmPhrase).toBeUndefined();
    expect(data.cancelRequested).toBe(false);
  });

  it.each([
    ['demoted to BOOKKEEPER in DB (stale OWNER role)', ownerRepo('BOOKKEEPER')],
    ['membership gone', ownerRepo(null)],
    ['membership not ACTIVE', ownerRepo('OWNER', 'REVOKED')],
  ])('refused: %s, job left exactly as it was', async (_label, repo) => {
    const job = clearWaiting();
    const svc = new JobsService(queueOf([]) as never, queueOf([job]) as never, repo as never);
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner2')).rejects.toThrow(/owner/i);
    const data = job.data as Record<string, unknown>;
    expect(data.cancelRequested).toBe(true);
    expect(data.userId).toBe('old-owner');
    expect(job.retry).not.toHaveBeenCalled();
  });

  it('refused with no actor userId (fail closed)', async () => {
    const job = clearWaiting();
    const svc = new JobsService(
      queueOf([]) as never,
      queueOf([job]) as never,
      ownerRepo('OWNER') as never,
    );
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER')).rejects.toThrow(/owner/i);
    expect((job.data as Record<string, unknown>).cancelRequested).toBe(true);
  });
});

describe('round2 LOW empty file, unknown S3 size', () => {
  it('size unknown + object exists but empty: verified before queue, no Failed job', async () => {
    const queue = queueOf([]);
    const controller = new BankingController(
      {
        findStatementByHash: vi.fn(async () => null),
        assertFreePlanAllowsUpload: vi.fn(async () => undefined),
      } as never,
      {
        getObjectSize: vi.fn(async () => null), // S3 Head gave no length
        hasObject: vi.fn(async () => true),
        getObject: vi.fn(async () => Buffer.alloc(0)),
        deleteObject: vi.fn(async () => undefined),
      } as never,
      queue as never,
    );
    await expect(
      controller.queueUpload(
        { tenantId: 't1', userId: 'u1' } as never,
        {
          fileName: 'empty.pdf',
          mimeType: 'application/pdf',
          objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
        } as never,
      ),
    ).rejects.toThrow(/empty/i);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('size unknown + real bytes: verified, then queued once', async () => {
    const queue = queueOf([]);
    const controller = new BankingController(
      {
        findStatementByHash: vi.fn(async () => null),
        assertFreePlanAllowsUpload: vi.fn(async () => undefined),
      } as never,
      {
        getObjectSize: vi.fn(async () => null),
        hasObject: vi.fn(async () => true),
        getObject: vi.fn(async () => Buffer.from('%PDF-real-bytes')),
        deleteObject: vi.fn(async () => undefined),
      } as never,
      queue as never,
    );
    await expect(
      controller.queueUpload(
        { tenantId: 't1', userId: 'u1' } as never,
        {
          fileName: 'real.pdf',
          mimeType: 'application/pdf',
          objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
        } as never,
      ),
    ).resolves.toMatchObject({ data: { status: 'QUEUED' } });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});
