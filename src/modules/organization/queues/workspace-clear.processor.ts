import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { Job, Queue, UnrecoverableError, Worker } from 'bullmq';

import { hasTenantRunningJob } from '../../../core/queue/tenant-jobs';
import { WorkspaceClearService } from '../services/workspace-clear.service';

export interface ClearJobData {
  tenantId: string;
  userId: string;
  /** When the owner confirmed. Confirm words are never stored. */
  authorizedAt?: number;
  cancelRequested?: boolean;
  cancelRequestedAt?: number;
  /** Round 3 B2: when the owner tapped Retry on a stopped clear. */
  retryRequestedAt?: number;
}

type WorkerFactory = (
  name: string,
  processor: (job: Job<ClearJobData>) => Promise<unknown>,
  opts: { connection: unknown; concurrency: number; lockDuration: number },
) => Worker<ClearJobData>;

/**
 * Clear-all runs in background (Phase 2): confirm returns fast,
 * Job Center shows real step progress, cancel stops at a safe
 * point and rolls back — a stopped clear deletes nothing.
 *
 * Round 2: this worker is independent of BANKING_WORKER_ENABLED.
 * In api-only mode AppModule calls startStandalone() so a queued
 * clear never waits forever for a banking worker that is off.
 */
@Injectable()
@Processor('workspace-jobs', { concurrency: 1, lockDuration: 120000 })
export class WorkspaceClearProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(WorkspaceClearProcessor.name);
  private standaloneWorker?: Worker<ClearJobData>;

  constructor(
    private readonly clearService: WorkspaceClearService,
    @InjectQueue('workspace-jobs') private readonly queue: Queue,
    @Optional() @InjectQueue('statement-processing') private readonly statementQueue?: Queue,
  ) {
    super();
  }

  /** Api-only mode: run the workspace worker here, fail fast if
   * there is no Redis connection to run it on. */
  startStandalone(factory?: WorkerFactory): Worker<ClearJobData> {
    if (this.standaloneWorker) {
      return this.standaloneWorker;
    }
    const connection = (this.queue as unknown as { opts?: { connection?: unknown } }).opts
      ?.connection;
    if (!connection) {
      throw new Error(
        'Workspace clear worker cannot start: no Redis connection configured for workspace-jobs.',
      );
    }
    const make: WorkerFactory =
      factory ??
      ((name, processor, opts) =>
        new Worker(name, processor, opts as never) as Worker<ClearJobData>);
    this.standaloneWorker = make('workspace-jobs', (job) => this.process(job), {
      connection,
      concurrency: 1,
      lockDuration: 120000,
    });
    this.standaloneWorker.on('error', (err) => {
      this.logger.error(`Workspace clear worker error: ${err.message}`);
    });
    this.logger.log('Workspace clear worker started (independent of banking worker)');
    return this.standaloneWorker;
  }

  async onModuleDestroy(): Promise<void> {
    await this.standaloneWorker?.close().catch(() => undefined);
  }

  private async isCancelRequested(job: Job<ClearJobData>): Promise<boolean> {
    try {
      const fresh = await this.queue.getJob(String(job.id));
      if (fresh) {
        const data = fresh.data as ClearJobData | undefined;
        if (!data?.cancelRequested) {
          return false;
        }
        // Round 3 B2: a retry marker newer than the cancel wins.
        return !(
          typeof data.retryRequestedAt === 'number' &&
          data.retryRequestedAt > (data.cancelRequestedAt ?? 0)
        );
      }
    } catch {
      // Cannot verify: fall through to the snapshot.
    }
    return Boolean(job.data.cancelRequested);
  }

  async process(job: Job<ClearJobData>): Promise<unknown> {
    if (job.name !== 'clear-all-data') {
      throw new UnrecoverableError('Unknown workspace job');
    }
    const { tenantId, userId, authorizedAt } = job.data;
    this.logger.warn(`WORKSPACE CLEAR JOB ${job.id} tenant=${tenantId} by=${userId}`);
    try {
      // Cancelled while waiting: stop before deleting anything,
      // leaving a true Stopped record that can retry. Fresh
      // Redis flag is truth (reviewer round 2): a retry may have
      // cleared it after this worker took its snapshot.
      if (await this.isCancelRequested(job)) {
        throw new UnrecoverableError('Stopped by you. Nothing was deleted.');
      }
      // Recheck at run time: a statement job that started after
      // this clear was queued must finish first.
      if (this.statementQueue && (await hasTenantRunningJob(this.statementQueue, tenantId))) {
        throw new UnrecoverableError(
          'A bank file is still being read. Wait for it to finish, then retry the delete from Background jobs.',
        );
      }
      const result = await this.clearService.clearAllDataAuthorized(
        tenantId,
        userId,
        authorizedAt,
        {
          onProgress: async (p) => {
            // Best-effort: progress must never fail the delete.
            await job.updateProgress({ ...p, stage: 'DELETING' }).catch(() => undefined);
          },
          shouldCancel: () => this.isCancelRequested(job),
        },
      );
      await job.updateProgress({ percent: 100, stage: 'COMPLETE' }).catch(() => undefined);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Stopped / owner / stale confirm / statement running will
      // fail the same way on auto-retry: no false retry loop.
      // Round 3: a timed-out background-job check (B1) also stops
      // here in easy words; the owner retries from Background jobs.
      // A cancelled waiting statement no longer blocks this (B2).
      if (
        /stopped by you|owner can clear|confirm again|bank file is still being read|could not check background jobs/i.test(
          message,
        )
      ) {
        throw new UnrecoverableError(message);
      }
      throw error;
    }
  }
}
