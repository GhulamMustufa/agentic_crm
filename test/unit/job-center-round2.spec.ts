import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { StatementProcessor } from '../../src/modules/banking/queues/statement.processor';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { ClearWriteGuardInterceptor } from '../../src/modules/jobs/clear-write-guard.interceptor';
import { JobsService, friendlyJobError, mapJob } from '../../src/modules/jobs/jobs.service';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';
import { OrganizationController } from '../../src/modules/organization/controllers/organization.controller';
import { WorkspaceClearProcessor } from '../../src/modules/organization/queues/workspace-clear.processor';
import {
  CLEAR_ORDER,
  WorkspaceClearService,
} from '../../src/modules/organization/services/workspace-clear.service';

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

describe('round2-1 owner-only clear cancel/retry', () => {
  it('non-owner cannot cancel or retry a clear job; owner can', async () => {
    const clear = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      data: { tenantId: 't1', userId: 'owner1', authorizedAt: Date.now() },
    });
    const svc = new JobsService(queueOf([]) as never, queueOf([clear]) as never);
    await expect(svc.cancelJob('t1', 'clear', 'c1', 'BOOKKEEPER')).rejects.toThrow(/owner/i);
    await expect(svc.retryJob('t1', 'clear', 'c1', 'CONTROLLER')).rejects.toThrow(/owner/i);
    expect(clear.updateData).not.toHaveBeenCalled();
    const res = await svc.cancelJob('t1', 'clear', 'c1', 'OWNER');
    expect(res.status).toBe('stopping');
  });

  it('list hides clear cancel/retry from non-owners', async () => {
    const clear = fakeJob({
      id: 'c1',
      name: 'clear-all-data',
      data: { tenantId: 't1', userId: 'owner1' },
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Nothing was deleted.',
      finishedOn: 5000,
    });
    const svc = new JobsService(queueOf([]) as never, queueOf([clear]) as never);
    const asBookkeeper = await svc.listJobs('t1', 'BOOKKEEPER');
    expect(asBookkeeper[0]?.canRetry).toBe(false);
    const asOwner = await svc.listJobs('t1', 'OWNER');
    expect(asOwner[0]?.canRetry).toBe(true);
  });
});

describe('round2-2 no confirm words in Redis, owner rechecked at run time', () => {
  it('queue data carries authorizedAt only, never confirm words', async () => {
    const workspaceQueue = queueOf([]);
    const statementQueue = queueOf([]);
    const controller = new OrganizationController(
      {} as never,
      { assertCanClear: vi.fn(async () => undefined) } as never,
      workspaceQueue as never,
      statementQueue as never,
    );
    const user = { tenantId: 't1', userId: 'u1', roleCode: 'OWNER' } as never;
    await controller.clearAllData(user, 't1', {
      confirmName: 'Acme Sdn Bhd',
      confirmPhrase: 'CLEAR ALL DATA',
    });
    const data = (workspaceQueue.add.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(data.confirmName).toBeUndefined();
    expect(data.confirmPhrase).toBeUndefined();
    expect(typeof data.authorizedAt).toBe('number');
  });

  function clearService(role: string) {
    const tx = Object.fromEntries(
      CLEAR_ORDER.map((m) => [m, { deleteMany: vi.fn(async () => ({ count: 1 })) }]),
    );
    const prisma = {
      bankStatement: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (t: unknown) => Promise<void>) => fn(tx)),
    };
    const tenantRepo = {
      findMembership: vi.fn(async () => ({ roleCode: role, status: 'ACTIVE' })),
      findTenantById: vi.fn(async () => ({ legalName: 'Acme Sdn Bhd' })),
    };
    return new WorkspaceClearService(prisma as never, tenantRepo as never);
  }

  it('execution rechecks the user is still OWNER and authorization is fresh', async () => {
    await expect(
      clearService('BOOKKEEPER').clearAllDataAuthorized('t1', 'u1', Date.now()),
    ).rejects.toThrow(/owner/i);
    await expect(
      clearService('OWNER').clearAllDataAuthorized('t1', 'u1', Date.now() - 48 * 3600_000),
    ).rejects.toThrow(/again|expired|old/i);
    await expect(
      clearService('OWNER').clearAllDataAuthorized('t1', 'u1', undefined),
    ).rejects.toThrow();
    const ok = await clearService('OWNER').clearAllDataAuthorized('t1', 'u1', Date.now());
    expect(ok.deleted.bankTransaction).toBe(1);
  });
});

describe('round2-3 workspace worker independent of banking worker flag', () => {
  it('startStandalone creates its own worker and fails fast without connection', async () => {
    const svc = { clearAllDataAuthorized: vi.fn(async () => ({ deleted: {} })) };
    const queue = queueOf([]);
    const proc = new WorkspaceClearProcessor(svc as never, queue as never, queueOf([]) as never);
    const made: unknown[] = [];
    const worker = proc.startStandalone(((name: string, fn: unknown, opts: unknown) => {
      made.push({ name, fn, opts });
      return { on: vi.fn(), close: vi.fn(async () => undefined) };
    }) as never);
    expect(worker).toBeDefined();
    expect((made[0] as { name: string }).name).toBe('workspace-jobs');

    const noConn = new WorkspaceClearProcessor(
      svc as never,
      { opts: {}, getJob: vi.fn() } as never,
      queueOf([]) as never,
    );
    expect(() => noConn.startStandalone((() => ({})) as never)).toThrow(/connection|redis/i);
  });
});

describe('round2-4 running jobs never truncated out of the list', () => {
  it('tenant running job beyond first 50 other-tenant jobs still shows', async () => {
    const others = Array.from({ length: 80 }, (_, i) =>
      fakeJob({
        id: `other-${i}`,
        data: { tenantId: 't2', dto: { fileName: 'x.pdf' } },
        timestamp: 1000 + i,
      }),
    );
    const mineRunning = fakeJob({ id: 'mine-running', timestamp: 5000 });
    const mineDone = Array.from({ length: 30 }, (_, i) =>
      fakeJob({
        id: `mine-done-${i}`,
        getState: async () => 'completed',
        finishedOn: 9000 + i,
        timestamp: 2000 + i,
        returnvalue: { transactionCount: 1 },
      }),
    );
    const svc = new JobsService(
      queueOf([...others, ...mineDone, mineRunning]) as never,
      queueOf([]) as never,
    );
    const jobs = await svc.listJobs('t1', 'OWNER');
    expect(jobs.some((j) => j.id === 'mine-running' && j.status === 'working')).toBe(true);
  });
});

describe('round2-5 write/upload guard during clear; clear blocked while statement runs', () => {
  it('clear is refused while a statement job runs for the tenant', async () => {
    const running = fakeJob({ id: 's1' });
    const controller = new OrganizationController(
      {} as never,
      { assertCanClear: vi.fn(async () => undefined) } as never,
      queueOf([]) as never,
      queueOf([running]) as never,
    );
    const user = { tenantId: 't1', userId: 'u1', roleCode: 'OWNER' } as never;
    await expect(
      controller.clearAllData(user, 't1', {
        confirmName: 'Acme Sdn Bhd',
        confirmPhrase: 'CLEAR ALL DATA',
      }),
    ).rejects.toThrow(/bank file is still being read/i);
  });

  it('mutating request is refused in easy words while clear runs; reads and cancel pass', async () => {
    const clear = fakeJob({ id: 'c1', name: 'clear-all-data', data: { tenantId: 't1' } });
    const guard = new ClearWriteGuardInterceptor(queueOf([clear]) as never);
    const ctx = (method: string, url: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ method, url, user: { tenantId: 't1', userId: 'u1' } }),
        }),
      }) as never;
    const next = { handle: () => of('ok') };
    await expect(
      guard.intercept(ctx('POST', '/api/v1/banking/statements/queue-upload'), next),
    ).rejects.toThrow(/being deleted/i);
    await expect(guard.intercept(ctx('PATCH', '/api/v1/invoices/1'), next)).rejects.toThrow(
      /being deleted/i,
    );
    await expect(
      guard.intercept(ctx('GET', '/api/v1/banking/accounts'), next),
    ).resolves.toBeDefined();
    await expect(
      guard.intercept(ctx('POST', '/api/v1/jobs/clear/c1/cancel'), next),
    ).resolves.toBeDefined();
  });

  it('statement retry is refused while clear runs, and clear retry while statement runs', async () => {
    const failedStatement = fakeJob({
      id: 's1',
      getState: async () => 'failed',
      failedReason: 'Something went wrong on our side.',
    });
    const clearRunning = fakeJob({ id: 'c1', name: 'clear-all-data', data: { tenantId: 't1' } });
    const svc = new JobsService(
      queueOf([failedStatement]) as never,
      queueOf([clearRunning]) as never,
    );
    await expect(svc.retryJob('t1', 'statement', 's1', 'OWNER')).rejects.toThrow(/being deleted/i);

    const failedClear = fakeJob({
      id: 'c2',
      name: 'clear-all-data',
      data: { tenantId: 't1', authorizedAt: Date.now() },
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Nothing was deleted.',
    });
    const statementRunning = fakeJob({ id: 's2' });
    const svc2 = new JobsService(
      queueOf([statementRunning]) as never,
      queueOf([failedClear]) as never,
      ownerRepo() as never,
    );
    await expect(svc2.retryJob('t1', 'clear', 'c2', 'OWNER', 'owner1')).rejects.toThrow(
      /bank file is still being read/i,
    );
  });
});

describe('round2-6/7 stopped passthrough, progress best-effort, final cancel check', () => {
  it('statement processor: wrapped error + cancel flag = stopped, no auto-retry, no fail email', async () => {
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
    const bank = {
      processStatementUpload: vi.fn(async () => {
        throw new Error('We could not finish sorting this statement.');
      }),
    };
    const storage = { getObject: vi.fn(async () => Buffer.from('Date,Description,Amount')) };
    const email = {
      sendStatementFailedEmail: vi.fn(async () => undefined),
      sendStatementReadyEmail: vi.fn(async () => undefined),
    };
    const prisma = { user: { findUnique: vi.fn(async () => ({ email: 'a@b.c' })) } };
    const proc = new StatementProcessor(
      bank as never,
      storage as never,
      email as never,
      prisma as never,
      queueOf([job]) as never,
    );
    await expect(proc.process(job as never)).rejects.toThrow(/Stopped by you/);
    expect(email.sendStatementFailedEmail).not.toHaveBeenCalled();
  });

  it('statement processor: progress write failure does not fail the job; final cancel stops it', async () => {
    const dto = {
      fileName: 'a.csv',
      mimeType: 'text/csv',
      objectKey: 'tenants/t1/statements/123e4567-e89b-42d3-a456-426614174000',
    };
    const result = {
      statement: {
        id: 'st1',
        fileName: 'a.csv',
        statementStartDate: null,
        statementEndDate: null,
        pageCount: 1,
        totalDebitsCents: 0n,
        totalCreditsCents: 0n,
      },
      transactions: [],
      exceptions: [],
      lineCount: 3,
      proposalsCount: 0,
      exceptionsCount: 0,
    };
    const job = fakeJob({
      data: { tenantId: 't1', userId: 'u1', dto },
      updateProgress: vi.fn(async () => {
        throw new Error('redis down');
      }),
    });
    const bank = {
      processStatementUpload: vi.fn(
        async (
          _t: string,
          _u: string,
          _d: unknown,
          opts: { onProgress: (p: unknown) => Promise<void> },
        ) => {
          await opts.onProgress({ stage: 'CATEGORIZING', percent: 80, message: 'x', step: 3 });
          return result;
        },
      ),
    };
    const storage = { getObject: vi.fn(async () => Buffer.from('x')) };
    const proc = new StatementProcessor(
      bank as never,
      storage as never,
      undefined,
      undefined,
      queueOf([job]) as never,
    );
    await expect(proc.process(job as never)).resolves.toMatchObject({ transactionCount: 3 });

    // Cancel lands after processing, before done is claimed.
    const job2 = fakeJob({ id: 'job-2', data: { tenantId: 't1', userId: 'u1', dto } });
    const bank2 = {
      processStatementUpload: vi.fn(async () => {
        (job2.data as Record<string, unknown>).cancelRequested = true;
        return result;
      }),
    };
    const proc2 = new StatementProcessor(
      bank2 as never,
      storage as never,
      undefined,
      undefined,
      queueOf([job2]) as never,
    );
    await expect(proc2.process(job2 as never)).rejects.toThrow(/Stopped by you/);
  });

  it('parse-stage stop creates no FAILED statement record', async () => {
    const bankingRepo = {
      findBankStatementByHash: vi.fn(async () => null),
      createBankStatement: vi.fn(async () => ({ id: 'st-x' })),
      createExceptionItem: vi.fn(async () => ({})),
      listTransactionsByStatementId: vi.fn(async () => []),
      listBankStatements: vi.fn(async () => []),
    };
    const pdfParser = {
      parse: vi.fn(async (_c: unknown, opts: { onProgress: (p: unknown) => Promise<void> }) => {
        await opts.onProgress({ pagesDone: 1, totalPages: 10, rowsSoFar: 5 });
        return { transactions: [] };
      }),
    };
    const svc = new BankProcessingService(
      bankingRepo as never,
      {} as never,
      {} as never,
      {} as never,
      { recordEvent: vi.fn(async () => undefined) } as never,
      {} as never,
      {} as never,
      pdfParser as never,
    );
    await expect(
      svc.processStatementUpload(
        't1',
        'u1',
        {
          fileName: 'big.pdf',
          mimeType: 'application/pdf',
          content: Buffer.from('%PDF-1.4 fake'),
        } as never,
        {
          onProgress: async (p) => {
            if (p.pagesDone) {
              throw new Error('Stopped by you. Rows saved so far are kept.');
            }
          },
        },
      ),
    ).rejects.toThrow(/Stopped by you/);
    expect(bankingRepo.createBankStatement).not.toHaveBeenCalled();
    expect(bankingRepo.createExceptionItem).not.toHaveBeenCalled();
  });

  it('categorizing-stage stop is not a false FAILED / AI_FAILURE', async () => {
    const bankingRepo = new InMemoryBankingRepository();
    const counterpartyRepo = new InMemoryCounterpartyRepository();
    const invoiceRepo = new InMemoryInvoiceRepository();
    const ledgerRepo = new InMemoryLedgerRepository();
    const auditService = new AuditService(new InMemoryAuditRepository());
    const ledgerService = new LedgerService(ledgerRepo, auditService);
    const aiAccountant = new AiAccountantService(new AiGatewayService());
    const svc = new BankProcessingService(
      bankingRepo,
      counterpartyRepo,
      invoiceRepo,
      ledgerService,
      auditService,
      aiAccountant,
      new CsvStatementParser(),
      new PdfStatementParser({} as unknown as AiStatementParser),
      undefined,
      undefined,
      undefined,
      new AppConfigService({ NODE_ENV: 'test' }),
    );
    await ledgerService.seedStandardChartOfAccounts('t1');
    await ledgerService.createFiscalYearAndPeriods('t1', 2026);
    const cash = await ledgerService.findAccountByCode('t1', '1010');
    const account = await svc.createBankAccount('t1', 'u1', {
      ledgerAccountId: cash!.id,
      accountName: 'Operating',
      institutionName: 'First National Bank',
      accountType: 'CHECKING',
      currency: 'USD',
      accountNumberLast4: '1234',
    });
    await expect(
      svc.processStatementUpload(
        't1',
        'u1',
        {
          bankAccountId: account.id,
          fileName: 'stop.csv',
          mimeType: 'text/csv',
          content:
            'Date,Description,Amount\n2026-03-01,Opening Deposit,5000.00\n2026-03-05,Office Supplies,-150.00',
        },
        {
          onProgress: async (p) => {
            if (p.stage === 'CATEGORIZING') {
              throw new Error('Stopped by you. Rows saved so far are kept.');
            }
          },
        },
      ),
    ).rejects.toThrow(/Stopped by you/);
    const statements = await bankingRepo.listBankStatements('t1');
    expect(statements).toHaveLength(1);
    expect(statements[0]?.status).not.toBe('FAILED');
    const exceptions = await bankingRepo.listExceptionItems('t1', { status: 'OPEN', limit: 100 });
    expect(exceptions.some((e) => e.exceptionType === 'AI_FAILURE')).toBe(false);
  });
});

describe('round2-8 friendly error allowlist', () => {
  it('raw internals never pass through; known easy errors stay', () => {
    expect(
      friendlyJobError('PrismaClientKnownRequestError P2002 unique constraint failed on tenant_id'),
    ).not.toMatch(/Prisma|P2002|constraint/);
    expect(friendlyJobError('connect ECONNREFUSED 10.0.0.5:5432 at TCPConnectWrap')).not.toMatch(
      /ECONNREFUSED|10\.0\.0\.5/,
    );
    expect(friendlyJobError('This PDF is password-protected. Please remove the password.')).toMatch(
      /password/i,
    );
    expect(
      friendlyJobError('Stopped by you. Nothing was deleted — the clear was rolled back.'),
    ).toMatch(/Stopped by you/);
  });
});

describe('round2-9 waiting cancel keeps a Stopped record; retry only recoverable', () => {
  it('waiting cancel sets stop flag instead of deleting the job record', async () => {
    const waiting = fakeJob({ getState: async () => 'waiting' });
    const svc = new JobsService(queueOf([waiting]) as never, queueOf([]) as never);
    const res = await svc.cancelJob('t1', 'statement', 'job-1', 'BOOKKEEPER');
    expect(waiting.remove).not.toHaveBeenCalled();
    expect(waiting.updateData).toHaveBeenCalledWith(
      expect.objectContaining({ cancelRequested: true }),
    );
    expect(res.status).toBe('stopping');
    const mapped = await mapJob('statement', waiting as never);
    expect(mapped.canCancel).toBe(false);
    expect(mapped.detail).toMatch(/will not run/i); // round3 B2 truthful waiting-cancel words
  });

  it('unrecoverable failures cannot retry; stopped can', async () => {
    const dup = fakeJob({
      getState: async () => 'failed',
      failedReason: 'This statement was already uploaded.',
      finishedOn: 5000,
    });
    const svc = new JobsService(queueOf([dup]) as never, queueOf([]) as never);
    await expect(svc.retryJob('t1', 'statement', 'job-1', 'OWNER')).rejects.toThrow(
      /cannot be retried|upload/i,
    );
    expect((await mapJob('statement', dup as never)).canRetry).toBe(false);

    const stopped = fakeJob({
      getState: async () => 'failed',
      failedReason: 'Stopped by you. Rows saved so far are kept.',
      finishedOn: 5000,
      data: { tenantId: 't1', cancelRequested: true, dto: { fileName: 'a.pdf' } },
    });
    const svc2 = new JobsService(queueOf([stopped]) as never, queueOf([]) as never);
    await expect(svc2.retryJob('t1', 'statement', 'job-1', 'OWNER')).resolves.toMatchObject({
      status: 'waiting',
    });
  });
});
