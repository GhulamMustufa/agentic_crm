import { describe, expect, it, vi } from 'vitest';

import {
  BankingController,
  plainStatementError,
} from '../../src/modules/banking/controllers/banking.controller';
import {
  classifyExistingStatement,
  isNeedsBankAccountError,
} from '../../src/modules/banking/duplicate-statement';
import { StatementProcessor } from '../../src/modules/banking/queues/statement.processor';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import {
  JobsService,
  friendlyJobError,
  isRetryableJobError,
  mapJob,
} from '../../src/modules/jobs/jobs.service';

/** Reviewer round 3 BLOCKs B1/B2: written first, run red, then fixed. */

const SHA = 'a'.repeat(64);
const OBJECT_KEY = 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000';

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

describe('B1 exact duplicate only when truly finished + account assigned', () => {
  it.each([
    [{ status: 'PARSED', bankAccountId: 'acc-1' }, 'exact'],
    [{ status: 'RECONCILED', bankAccountId: 'acc-1' }, 'exact'],
    [{ status: 'NEEDS_REVIEW', bankAccountId: null }, 'needs-account'],
    [{ status: 'PARSED', bankAccountId: null }, 'needs-account'],
    [{ status: 'RECONCILED', bankAccountId: null }, 'needs-account'],
    [{ status: 'NEEDS_REVIEW', bankAccountId: 'acc-1' }, 'unfinished'],
    [{ status: 'EXCEPTION', bankAccountId: 'acc-1' }, 'unfinished'],
    [{ status: 'UPLOADED', bankAccountId: 'acc-1' }, 'unfinished'],
    [{ status: 'FAILED', bankAccountId: null }, 'retryable'],
    [{ status: 'PROCESSING', bankAccountId: 'acc-1' }, 'retryable'],
  ])('classify %o -> %s', (existing, kind) => {
    expect(classifyExistingStatement(existing as never)).toBe(kind);
  });

  const preCheck = (existing: Record<string, unknown> | null) => {
    const queue = queueOf([]);
    const controller = new BankingController(
      {
        findStatementByHash: vi.fn(async () => existing),
        assertFreePlanAllowsUpload: vi.fn(async () => undefined),
      } as never,
      {
        getObjectSize: vi.fn(async () => 100),
        hasObject: vi.fn(async () => true),
        deleteObject: vi.fn(async () => undefined),
      } as never,
      queue as never,
    );
    return { controller, queue };
  };
  const upload = (c: BankingController) =>
    c.queueUpload(
      { tenantId: 't1', userId: 'u1' } as never,
      {
        fileName: 'maybank.pdf',
        mimeType: 'application/pdf',
        objectKey: OBJECT_KEY,
        fileSha256: SHA,
      } as never,
    );

  it('pre-check: NEEDS_REVIEW/unassigned is needs-account, never exact Done, nothing queued', async () => {
    const { controller, queue } = preCheck({
      id: 's1',
      status: 'NEEDS_REVIEW',
      bankAccountId: null,
    });
    await expect(upload(controller)).rejects.toThrow(/needs a bank account/i);
    await expect(upload(controller)).rejects.not.toThrow(/no need to upload it again/i);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('pre-check: PARSED but unassigned is needs-account, not exact', async () => {
    const { controller } = preCheck({ id: 's1', status: 'PARSED', bankAccountId: null });
    await expect(upload(controller)).rejects.toThrow(/needs a bank account/i);
  });

  it('pre-check: EXCEPTION/assigned is unfinished, not exact', async () => {
    const { controller } = preCheck({ id: 's1', status: 'EXCEPTION', bankAccountId: 'acc-1' });
    await expect(upload(controller)).rejects.toThrow(/did not finish/i);
    await expect(upload(controller)).rejects.not.toThrow(/no need to upload it again/i);
  });

  it.each(['PARSED', 'RECONCILED'])(
    'pre-check: %s + account assigned stays calm exact duplicate',
    async (status) => {
      const { controller, queue } = preCheck({ id: 's1', status, bankAccountId: 'acc-1' });
      await expect(upload(controller)).rejects.toThrow(/already uploaded/i);
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('processor service: NEEDS_REVIEW/unassigned hash throws needs-account, not exact', async () => {
    const repo = {
      findBankStatementByHash: vi.fn(async () => ({
        id: 's1',
        status: 'NEEDS_REVIEW',
        bankAccountId: null,
        createdAt: new Date(),
      })),
      listTransactionsByStatementId: vi.fn(async () => []),
      deleteFailedBankStatementWithoutTransactions: vi.fn(async () => false),
      createExceptionItem: vi.fn(async () => ({ id: 'e1' })),
    };
    const service = new BankProcessingService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      { recordEvent: vi.fn(async () => undefined) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.processStatementUpload('t1', 'u1', {
        fileName: 'a.csv',
        mimeType: 'text/csv',
        content: 'Date,Description,Amount\n2026-03-01,Deposit,10.00',
      }),
    ).rejects.toThrow(/needs a bank account/i);
  });

  it('honest words: no promised assign tap; delete copy, choose account, upload again', () => {
    const reason =
      'This statement was already uploaded and needs a bank account assigned. Check Statement History.';
    for (const words of [plainStatementError(reason), friendlyJobError(reason)]) {
      expect(words).toMatch(/needs a bank account/i);
      expect(words).toMatch(/delete/i);
      expect(words).toMatch(/choose the bank account/i);
      expect(words).toMatch(/upload it again/i);
      expect(words).not.toMatch(/assign one in Statement History/i);
      expect(words).not.toMatch(/then Retry/i);
    }
    expect(isNeedsBankAccountError(reason)).toBe(true);
    // Retrying the same job cannot assign an account: no Retry promise.
    expect(isRetryableJobError(reason)).toBe(false);
  });

  it('bell: completed NEEDS_REVIEW zero-rows job is Failed needs-account, no Retry', async () => {
    const job = fakeJob({
      getState: async () => 'completed',
      finishedOn: 9000,
      returnvalue: {
        statement: { id: 's1', fileName: 'a.csv', status: 'NEEDS_REVIEW' },
        transactionCount: 0,
        proposalsCount: 0,
        exceptionsCount: 0,
      },
    });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('failed');
    expect(mapped.errorText).toMatch(/needs a bank account/i);
    expect(mapped.resultText).toBeUndefined();
    expect(mapped.canRetry).toBe(false);
  });

  it('banking status: completed NEEDS_REVIEW zero-rows is failed, not completed Done', async () => {
    const controller = new BankingController(
      {} as never,
      {} as never,
      queueOf([
        fakeJob({
          getState: async () => 'completed',
          data: { tenantId: 't1', dto: { fileName: 'a.csv' } },
          returnvalue: {
            statement: { id: 's1', fileName: 'a.csv', status: 'NEEDS_REVIEW' },
            transactionCount: 0,
            proposalsCount: 0,
            exceptionsCount: 0,
          },
        }),
      ]) as never,
    );
    const res = await controller.getJobStatus({ tenantId: 't1', userId: 'u1' } as never, 'job-1');
    expect(res.data.state).toBe('failed');
    expect(res.data.failedReason).toMatch(/needs a bank account/i);
  });

  it('processor: first upload NEEDS_REVIEW zero rows fails actionable, never Done 0 rows', async () => {
    const email = {
      sendStatementReadyEmail: vi.fn(async () => undefined),
      sendStatementFailedEmail: vi.fn(async () => undefined),
    };
    const processor = new StatementProcessor(
      {
        processStatementUpload: vi.fn(async () => ({
          statement: {
            id: 's1',
            fileName: 'a.csv',
            status: 'NEEDS_REVIEW',
            bankAccountId: null,
            totalDebitsCents: 0n,
            totalCreditsCents: 0n,
          },
          transactions: [],
          proposals: [],
          exceptions: [],
        })),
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
        dto: { fileName: 'a.csv', mimeType: 'text/csv', objectKey: OBJECT_KEY },
      },
    });
    await expect(processor.process(job as never)).rejects.toThrow(/needs a bank account/i);
    expect(email.sendStatementFailedEmail).toHaveBeenCalled();
    expect(email.sendStatementReadyEmail).not.toHaveBeenCalled();
  });
});

describe('B2 retry recheck only retries stopped-by-you (clear: stale snapshot too)', () => {
  const stoppedWaiting = (partial: Record<string, unknown> = {}) =>
    fakeJob({
      data: {
        tenantId: 't1',
        userId: 'u1',
        cancelRequested: true,
        cancelRequestedAt: 8000,
        dto: { fileName: 'a.pdf' },
      },
      ...partial,
    });

  it('fast unrecoverable failure in window is NOT resurrected; truthful refusal', async () => {
    const states = ['waiting', 'active', 'failed'];
    let i = 0;
    const job = stoppedWaiting({
      getState: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
      failedReason: 'This PDF is password-protected. Please remove the password.',
    });
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).rejects.toThrow(
      /password/i,
    );
    expect(job.retry).not.toHaveBeenCalled();
  });

  it('stopped-failed after >500ms is still handled (longer bounded window + marker)', async () => {
    let calls = 0;
    let recheckStarted = 0;
    const job = stoppedWaiting({
      getState: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return 'waiting'; // stopped before start
        }
        if (!recheckStarted) {
          recheckStarted = Date.now();
        }
        // Worker marks stopped-failed only after >500ms (rollback).
        return Date.now() - recheckStarted < 750 ? 'active' : 'failed';
      }),
      failedReason: 'Stopped by you. Rows saved so far are kept — Retry continues from them.',
    });
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    const before = Date.now();
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect(Date.now() - before).toBeGreaterThan(500);
    expect(job.retry).toHaveBeenCalledWith(
      'failed',
      expect.objectContaining({ resetAttemptsMade: true }),
    );
    const data = job.data as Record<string, unknown>;
    expect(data.cancelRequested).toBe(false);
    expect(typeof data.retryRequestedAt).toBe('number');
  });

  it('re-fetches fresh job/reason: stale snapshot reason does not decide', async () => {
    // The object retryJob first loads says password; the fresh
    // Redis record (what the queue returns on recheck) says stopped.
    let fetches = 0;
    const fresh = stoppedWaiting({
      getState: vi.fn(async () => 'failed'),
      failedReason: 'Stopped by you. Nothing was deleted.',
      data: { tenantId: 't1', userId: 'u1', cancelRequested: false, dto: { fileName: 'a.pdf' } },
    });
    const stale = stoppedWaiting({
      getState: vi.fn(async () => (fetches <= 1 ? 'waiting' : 'active')),
      failedReason: 'This PDF is password-protected.',
    });
    const queue = queueOf([stale]);
    queue.getJob = vi.fn(async () => {
      fetches += 1;
      return (fetches === 1 ? stale : fresh) as never;
    });
    const svc = new JobsService(queue as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect(fresh.retry).toHaveBeenCalled();
    expect(stale.retry).not.toHaveBeenCalled();
  });

  it('clear: stale-confirm snapshot failure in window retries with fresh owner auth', async () => {
    const states = ['waiting', 'active', 'failed'];
    let i = 0;
    const job = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
      failedReason:
        'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.',
      data: {
        tenantId: 't1',
        userId: 'old-owner',
        cancelRequested: true,
        cancelRequestedAt: 8000,
        authorizedAt: 1000,
      },
    });
    const repo = {
      findMembership: vi.fn(async () => ({
        tenantId: 't1',
        userId: 'owner2',
        roleCode: 'OWNER',
        status: 'ACTIVE',
      })),
    };
    const svc = new JobsService(queueOf([]) as never, queueOf([job]) as never, repo as never);
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner2')).resolves.toMatchObject({
      status: 'waiting',
    });
    expect(job.retry).toHaveBeenCalled();
    const data = job.data as Record<string, unknown>;
    expect(data.userId).toBe('owner2');
    expect(typeof data.retryRequestedAt).toBe('number');
  });

  it('clear: fast unrecoverable failure in window is NOT resurrected', async () => {
    const states = ['waiting', 'failed'];
    let i = 0;
    const job = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
      failedReason: 'Database connection lost while deleting.',
      data: {
        tenantId: 't1',
        userId: 'old-owner',
        cancelRequested: true,
        cancelRequestedAt: 8000,
        authorizedAt: 1000,
      },
    });
    const repo = {
      findMembership: vi.fn(async () => ({
        tenantId: 't1',
        userId: 'owner2',
        roleCode: 'OWNER',
        status: 'ACTIVE',
      })),
    };
    const svc = new JobsService(queueOf([]) as never, queueOf([job]) as never, repo as never);
    await expect(svc.retryJob('t1', 'clear', 'c1', 'OWNER', 'owner2')).rejects.toThrow(
      /something went wrong|try again/i,
    );
    expect(job.retry).not.toHaveBeenCalled();
  });

  it('user cancels again during window: stopped failure is not retried over the new cancel', async () => {
    const states = ['waiting', 'active', 'failed'];
    let i = 0;
    const job = stoppedWaiting({
      getState: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
      failedReason: 'Stopped by you. Rows saved so far are kept.',
    });
    const origUpdate = job.updateData as (d: unknown) => Promise<void>;
    job.updateData = vi.fn(async (d: unknown) => {
      await origUpdate(d);
      // A fresh cancel lands after the retry cleared the flag.
      (job.data as Record<string, unknown>).cancelRequested = true;
      (job.data as Record<string, unknown>).cancelRequestedAt = Date.now() + 1000;
    });
    const svc = new JobsService(queueOf([job]) as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'BOOKKEEPER')).rejects.toThrow(
      /stopped/i,
    );
    expect(job.retry).not.toHaveBeenCalled();
  });
});
