import { describe, expect, it, vi } from 'vitest';

import { JobsService, mapJob } from '../../src/modules/jobs/jobs.service';
import {
  CLEAR_ORDER,
  WorkspaceClearService,
} from '../../src/modules/organization/services/workspace-clear.service';

function fakeJob(partial: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    name: 'process-statement',
    data: { tenantId: 't1', userId: 'u1', dto: { fileName: 'maybank.pdf' } },
    progress: { percent: 25, pagesDone: 325, totalPages: 1275, rowsSoFar: 3400 },
    timestamp: 1000,
    processedOn: 2000,
    finishedOn: undefined,
    failedReason: undefined,
    returnvalue: undefined,
    getState: vi.fn(async () => 'active'),
    remove: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    updateData: vi.fn(async () => undefined),
    ...partial,
  };
}

describe('Phase2 mapJob (gold heavy file)', () => {
  it('active statement job: working, real percent + page detail', async () => {
    const mapped = await mapJob('statement', fakeJob() as never);
    expect(mapped.status).toBe('working');
    expect(mapped.percent).toBe(25);
    expect(mapped.detail).toContain('Page 325 of 1,275');
    expect(mapped.title).toContain('maybank.pdf');
    expect(mapped.canCancel).toBe(true);
    expect(mapped.canRetry).toBe(false);
  });

  it('waiting/done/failed/stopped states', async () => {
    const waiting = await mapJob(
      'statement',
      fakeJob({ getState: async () => 'waiting', progress: undefined }) as never,
    );
    expect(waiting.status).toBe('waiting');
    expect(waiting.percent).toBeNull(); // never fake percent

    const done = await mapJob(
      'clear',
      fakeJob({
        name: 'clear-all-data',
        data: { tenantId: 't1', userId: 'u1' },
        getState: async () => 'completed',
        progress: { percent: 100 },
        finishedOn: 9000,
        returnvalue: { deleted: { bankTransaction: 13781 }, filesDeleted: 1 },
      }) as never,
    );
    expect(done.status).toBe('done');
    expect(done.percent).toBe(100);
    expect(done.resultText).toContain('13,781');

    const stopped = await mapJob(
      'statement',
      fakeJob({
        getState: async () => 'failed',
        failedReason: 'Stopped by you. Rows saved so far are kept.',
        finishedOn: 9000,
      }) as never,
    );
    expect(stopped.status).toBe('stopped');
    expect(stopped.canRetry).toBe(true);

    const failed = await mapJob(
      'statement',
      fakeJob({
        getState: async () => 'failed',
        failedReason: 'boom stack trace 500',
        finishedOn: 9000,
      }) as never,
    );
    expect(failed.status).toBe('failed');
    expect(failed.errorText).not.toContain('stack');
    expect(failed.canRetry).toBe(true);
  });
});

describe('Phase2 JobsService tenant safety + cancel/retry', () => {
  function service(statementJobs: unknown[], clearJobs: unknown[] = []) {
    const mkQueue = (jobs: unknown[]) => ({
      getJobs: vi.fn(async (states: string[]) => {
        const out: unknown[] = [];
        for (const j of jobs) {
          const st = await (j as { getState: () => Promise<string> }).getState();
          if (states.includes(st)) {
            out.push(j);
          }
        }
        return out;
      }),
      getJob: vi.fn(async (id: string) => jobs.find((j) => (j as { id: string }).id === id)),
    });
    return new JobsService(mkQueue(statementJobs) as never, mkQueue(clearJobs) as never);
  }

  it('list shows only own tenant jobs', async () => {
    const mine = fakeJob();
    const theirs = fakeJob({ id: 'job-2', data: { tenantId: 't2', dto: {} } });
    const svc = service([mine, theirs]);
    const jobs = await svc.listJobs('t1');
    expect(jobs.map((j) => j.id)).toEqual(['job-1']);
  });

  it('cancel waiting job keeps a Stopped record; cancel active sets stop flag', async () => {
    const waiting = fakeJob({ getState: async () => 'waiting' });
    const svc = service([waiting]);
    const res = await svc.cancelJob('t1', 'statement', 'job-1');
    // Round 2: record stays so Background jobs shows Stopped + Retry.
    expect(waiting.remove).not.toHaveBeenCalled();
    expect(waiting.updateData).toHaveBeenCalledWith(
      expect.objectContaining({ cancelRequested: true }),
    );
    expect(res.status).toBe('stopping');

    const active = fakeJob();
    const svc2 = service([active]);
    const res2 = await svc2.cancelJob('t1', 'statement', 'job-1');
    expect(active.updateData).toHaveBeenCalledWith(
      expect.objectContaining({ cancelRequested: true }),
    );
    expect(res2.status).toBe('stopping');
  });

  it('cancel/retry other tenant job is refused', async () => {
    const theirs = fakeJob({ data: { tenantId: 't2', dto: {} } });
    const svc = service([theirs]);
    await expect(svc.cancelJob('t1', 'statement', 'job-1')).rejects.toThrow();
    await expect(svc.retryJob('t1', 'statement', 'job-1')).rejects.toThrow();
  });

  it('retry failed job clears cancel flag and retries', async () => {
    const failed = fakeJob({
      getState: async () => 'failed',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const svc = service([failed]);
    const res = await svc.retryJob('t1', 'statement', 'job-1');
    expect(failed.updateData).toHaveBeenCalledWith(
      expect.objectContaining({ cancelRequested: false }),
    );
    expect(failed.retry).toHaveBeenCalled();
    expect(res.status).toBe('waiting');
  });
});

describe('Phase2 clear-all progress + safe cancel', () => {
  function clearService() {
    const deletedModels: string[] = [];
    const tx = Object.fromEntries(
      CLEAR_ORDER.map((m) => [
        m,
        {
          deleteMany: vi.fn(async () => {
            deletedModels.push(m);
            return { count: 3 };
          }),
        },
      ]),
    );
    const prisma = {
      bankStatement: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (t: unknown) => Promise<void>) => fn(tx)),
    };
    const tenantRepo = {
      findMembership: vi.fn(async () => ({ roleCode: 'OWNER' })),
      findTenantById: vi.fn(async () => ({ legalName: 'Acme Sdn Bhd' })),
    };
    return {
      svc: new WorkspaceClearService(prisma as never, tenantRepo as never),
      deletedModels,
    };
  }

  it('reports real progress per step', async () => {
    const { svc } = clearService();
    const seen: number[] = [];
    await svc.clearAllData('t1', 'u1', 'Acme Sdn Bhd', 'CLEAR ALL DATA', {
      onProgress: async (p) => {
        seen.push(p.percent);
      },
    });
    expect(seen.length).toBe(CLEAR_ORDER.length);
    expect(seen[seen.length - 1]).toBe(100);
    expect(seen[0]).toBeGreaterThan(0);
  });

  it('cancel mid-clear throws stopped, transaction rolls back', async () => {
    const { svc, deletedModels } = clearService();
    let checks = 0;
    await expect(
      svc.clearAllData('t1', 'u1', 'Acme Sdn Bhd', 'CLEAR ALL DATA', {
        shouldCancel: async () => ++checks > 2,
      }),
    ).rejects.toThrow(/Stopped by you/);
    expect(deletedModels.length).toBeLessThan(CLEAR_ORDER.length);
  });
});
