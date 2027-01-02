import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { hasTenantRunningJob } from '../../src/core/queue/tenant-jobs';
import { JobsService, mapJob } from '../../src/modules/jobs/jobs.service';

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

const hangingQueue = () => ({
  opts: { connection: { url: 'redis://localhost:6379' } },
  // Redis never answers: the scan promise never settles.
  getJobs: vi.fn(() => new Promise<never>(() => undefined)),
  getJob: vi.fn(async () => undefined),
  add: vi.fn(async () => ({ id: 'new-job' })),
});

/** Race so a hanging listJobs fails this test fast, not at 30s. */
async function outcomeWithin<T>(work: Promise<T>, ms = 2500): Promise<unknown> {
  return Promise.race([
    work.then(
      (v) => ({ resolved: v }),
      (e: unknown) => e,
    ),
    new Promise((resolve) => setTimeout(() => resolve('still-hanging'), ms)),
  ]);
}

describe('round4-1 listJobs scan timeout: bell fails fast, never hangs', () => {
  it('hanging statement queue: listJobs rejects easy Conflict in under 3s', async () => {
    const svc = new JobsService(hangingQueue() as never, queueOf([]) as never);
    const started = Date.now();
    const outcome = await outcomeWithin(svc.listJobs('t1', 'OWNER'));
    expect(outcome).toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/could not check background jobs.*nothing was changed/i),
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('hanging workspace queue only: still fails closed, no fake partial list', async () => {
    const mine = fakeJob({ id: 's1' });
    const svc = new JobsService(queueOf([mine]) as never, hangingQueue() as never);
    const outcome = await outcomeWithin(svc.listJobs('t1', 'OWNER'));
    expect(outcome).toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/could not check background jobs/i),
    });
  });

  it('hanging getState while mapping: same timeout covers the whole list', async () => {
    const stuck = fakeJob({
      id: 's1',
      getState: vi.fn(() => new Promise<never>(() => undefined)),
    });
    // Scan returns the job without calling getState (real BullMQ
    // getJobs does not need it); mapping is where it hangs.
    const queue = {
      opts: { connection: { url: 'redis://localhost:6379' } },
      getJobs: vi.fn(async (states: string[]) => (states.includes('active') ? [stuck] : [])),
      getJob: vi.fn(async () => stuck),
      add: vi.fn(async () => ({ id: 'new-job' })),
    };
    const svc = new JobsService(queue as never, queueOf([]) as never);
    const outcome = await outcomeWithin(svc.listJobs('t1', 'OWNER'));
    expect(outcome).toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/could not check background jobs/i),
    });
  });

  it('bell fallback: failed list load keeps last true list, never fakes empty', () => {
    const src = readFileSync(
      join(process.cwd(), 'frontend/src/components/shared/job-center.tsx'),
      'utf8',
    );
    // Catch path marks loadFailed (fallback words) and must not
    // clear the last true list into a fake "no jobs" truth.
    expect(src).toMatch(/setLoadFailed\(true\)/);
    expect(src).not.toMatch(/catch[\s\S]{0,300}setJobs\(\[\]\)/);
    expect(src).toMatch(/Jobs will show here in a moment/);
    // A job the user stopped is not an error: calm info toast,
    // never a red error toast for their own stop.
    expect(src).toMatch(/status === 'stopped'[\s\S]{0,400}toast\.info/);
  });
});

describe('round4-2 waiting + cancelled maps to Stopped, not running', () => {
  it.each(['waiting', 'delayed', 'prioritized', 'waiting-children'])(
    '%s + cancelRequested: stopped, canRetry true (retest), canCancel false, no generic error',
    async (state) => {
      const job = fakeJob({
        getState: async () => state,
        data: { tenantId: 't1', userId: 'u1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
      });
      const mapped = await mapJob('statement', job as never, 'OWNER');
      expect(mapped.status).toBe('stopped');
      expect(mapped.canRetry).toBe(true); // retest: retry clears the stop flag
      expect(mapped.canCancel).toBe(false);
      expect(mapped.percent).toBeNull(); // never started: no invented progress
      expect(mapped.detail).toMatch(/will not run/i);
      expect(mapped.errorText).toMatch(/will not run/i);
      expect(mapped.errorText).not.toMatch(/something went wrong/i);
    },
  );

  it('clear waiting + cancelled: stopped, owner can retry (retest), non-owner cannot', async () => {
    const job = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      getState: async () => 'waiting',
      data: { tenantId: 't1', userId: 'u1', cancelRequested: true },
    });
    const mapped = await mapJob('clear', job as never, 'OWNER');
    expect(mapped.status).toBe('stopped');
    expect(mapped.canRetry).toBe(true);
    expect(mapped.canCancel).toBe(false);
    expect(mapped.errorText).not.toMatch(/something went wrong/i);
  });

  it('active + cancelled stays working (still writing until safe point)', async () => {
    const job = fakeJob({
      getState: async () => 'active',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).toBe('working');
    expect(mapped.detail).toMatch(/stopping at the next safe point/i);
    expect(mapped.canCancel).toBe(false);
    expect(mapped.canRetry).toBe(false);
  });

  it('waiting without cancel stays waiting and cancellable; failed-stopped can retry', async () => {
    const waiting = await mapJob(
      'statement',
      fakeJob({ getState: async () => 'waiting', progress: undefined }) as never,
    );
    expect(waiting.status).toBe('waiting');
    expect(waiting.canCancel).toBe(true);

    const stopped = await mapJob(
      'statement',
      fakeJob({
        getState: async () => 'failed',
        failedReason: 'Stopped by you. Rows saved so far are kept.',
        finishedOn: 9000,
        data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
      }) as never,
    );
    expect(stopped.status).toBe('stopped');
    expect(stopped.canRetry).toBe(true); // real failed record: retry endpoint accepts it
    expect(stopped.errorText).toMatch(/stopped by you/i);
  });

  it('listJobs: stopped-before-start does not eat the running guarantee or sort as running', async () => {
    const working = fakeJob({ id: 'working', timestamp: 5000 });
    const cancelled = Array.from({ length: 25 }, (_, i) =>
      fakeJob({
        id: `cancelled-${i}`,
        getState: async () => 'waiting',
        timestamp: 1000 + i,
        data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
      }),
    );
    const svc = new JobsService(queueOf([working, ...cancelled]) as never, queueOf([]) as never);
    const jobs = await svc.listJobs('t1', 'OWNER');
    expect(jobs[0]?.id).toBe('working');
    expect(jobs.some((j) => j.id === 'working' && j.status === 'working')).toBe(true);
    expect(jobs.filter((j) => j.status === 'stopped').length).toBeGreaterThan(0);
    expect(jobs.length).toBe(20); // 1 running + finished history capped to fill 20
  });
});

describe('round4-2b unknown state: comment and code agree (fail closed)', () => {
  it('hasTenantRunningJob: cancel-requested + unknown state blocks (cannot tell = block)', async () => {
    const job = fakeJob({
      getState: async () => 'unknown',
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    // Scan found it in a running state; by getState time BullMQ
    // cannot place it. Fail closed, exactly as the comment says.
    const queue = {
      opts: { connection: { url: 'redis://localhost:6379' } },
      getJobs: vi.fn(async () => [job]),
      getJob: vi.fn(async () => job),
      add: vi.fn(async () => ({ id: 'new-job' })),
    };
    await expect(hasTenantRunningJob(queue as never, 't1')).resolves.toBe(true);
  });

  it('hasTenantRunningJob: cancel-requested + getState throws blocks; finished does not', async () => {
    const mk = (getState: () => Promise<string>) => {
      const job = fakeJob({
        getState,
        data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
      });
      return {
        opts: { connection: { url: 'redis://localhost:6379' } },
        getJobs: vi.fn(async () => [job]),
        getJob: vi.fn(async () => job),
        add: vi.fn(async () => ({ id: 'new-job' })),
      };
    };
    await expect(
      hasTenantRunningJob(
        mk(async () => {
          throw new Error('redis gone');
        }) as never,
        't1',
      ),
    ).resolves.toBe(true);
    await expect(hasTenantRunningJob(mk(async () => 'completed') as never, 't1')).resolves.toBe(
      false,
    );
    await expect(hasTenantRunningJob(mk(async () => 'failed') as never, 't1')).resolves.toBe(false);
    await expect(hasTenantRunningJob(mk(async () => 'waiting') as never, 't1')).resolves.toBe(
      false,
    );
    await expect(hasTenantRunningJob(mk(async () => 'active') as never, 't1')).resolves.toBe(true);
  });

  it('mapJob unknown state: never fake waiting/running, no retry, easy words', async () => {
    const job = fakeJob({ getState: async () => 'unknown' });
    const mapped = await mapJob('statement', job as never, 'OWNER');
    expect(mapped.status).not.toBe('waiting');
    expect(mapped.status).not.toBe('working');
    expect(mapped.canRetry).toBe(false);
    expect(mapped.canCancel).toBe(false);
    expect(mapped.errorText).toMatch(/could not check/i);
    expect(mapped.errorText).not.toMatch(/something went wrong/i);
  });
});
