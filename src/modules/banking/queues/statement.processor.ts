import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';

import { EmailService } from '../../../core/email/email.service';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { isStatementUploadKey } from '../../../core/storage/statement-upload';
import { OBJECT_STORAGE_TOKEN } from '../../../core/storage/storage.service';
import { BankProcessingService } from '../services/bank-processing.service';
import { logMemoryDiagnostics } from '../utils/memory-diagnostics';

import type { IObjectStorage } from '../../../core/storage/storage.service';
import type { QueueStatementUploadInput } from '../dto/banking.dto';

interface StatementJobData {
  tenantId: string;
  userId: string;
  dto: QueueStatementUploadInput;
  cancelRequested?: boolean;
}

export const STATEMENT_STOPPED_MESSAGE =
  'Stopped by you. Rows saved so far are kept — Retry continues from them, no duplicates.';

@Processor('statement-processing', {
  concurrency: 1,
  lockDuration: 120000,
  stalledInterval: 30000,
  maxStalledCount: 1,
})
export class StatementProcessor extends WorkerHost {
  private readonly logger = new Logger(StatementProcessor.name);

  /** Job ids already emailed (best-effort dedupe within this process). */
  private readonly emailedJobs = new Set<string>();

  constructor(
    private readonly bankProcessingService: BankProcessingService,
    @Inject(OBJECT_STORAGE_TOKEN) private readonly storageService: IObjectStorage,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly prisma?: PrismaService,
    @InjectQueue('statement-processing') private readonly queue?: Queue,
  ) {
    super();
  }

  async process(job: Job<StatementJobData, unknown, string>): Promise<unknown> {
    logMemoryDiagnostics(this.logger, { stage: 'JOB_START', jobId: job.id });
    this.logger.log(`Processing statement job ${job.id} for tenant ${job.data.tenantId}`);

    const { tenantId, userId, dto } = job.data;
    let maxRowsSoFar = 0;

    try {
      // Cancelled while waiting: stop before touching anything,
      // leaving a true Stopped record that can retry (round 2).
      if (job.data.cancelRequested || (await this.isCancelRequested(job))) {
        throw new UnrecoverableError(STATEMENT_STOPPED_MESSAGE);
      }
      // 1. Download from S3/Neon Object Storage
      this.logger.debug(`Downloading object ${dto.objectKey} from storage...`);
      await this.reportProgress(job, {
        stage: 'DOWNLOADING',
        percent: 15,
        message: 'Downloading statement from secure storage...',
        step: 1,
      });
      if (!isStatementUploadKey(tenantId, dto.objectKey)) {
        throw new UnrecoverableError('Statement upload is outside the active workspace');
      }
      const buffer = await this.storageService.getObject(dto.objectKey, true);
      logMemoryDiagnostics(this.logger, { stage: 'DOWNLOAD_COMPLETE', jobId: job.id });

      // 2. Format content for parser (pass Buffer directly for PDF to prevent Base64 heap amplification)
      const content = dto.mimeType === 'text/csv' ? buffer.toString('utf-8') : buffer;

      // 3. Process with fine-grained progress tracking and lightweight result mode
      this.logger.debug(`Parsing statement ${dto.fileName}...`);
      const result = await this.bankProcessingService.processStatementUpload(
        tenantId,
        userId,
        {
          bankAccountId: dto.bankAccountId,
          fileName: dto.fileName,
          mimeType: dto.mimeType,
          content,
          manualBankName: dto.manualBankName,
          manualAccountType: dto.manualAccountType,
          manualAccountNumberLast4: dto.manualAccountNumberLast4,
        },
        {
          lightweightResult: true,
          jobId: job.id,
          storedObjectKey: dto.objectKey,
          onProgress: async (progress) => {
            // Safe cancel point: stop between parse batches. Saved
            // rows stay as checkpoint; Retry resumes, no duplicates.
            if (await this.isCancelRequested(job)) {
              throw new UnrecoverableError(STATEMENT_STOPPED_MESSAGE);
            }
            // Early results: rows-so-far only ever grows for the user.
            const rowsSoFar =
              typeof progress.rowsSoFar === 'number'
                ? Math.max(progress.rowsSoFar, maxRowsSoFar)
                : undefined;
            if (rowsSoFar !== undefined) {
              maxRowsSoFar = rowsSoFar;
            }
            await this.reportProgress(
              job,
              rowsSoFar === undefined ? progress : { ...progress, rowsSoFar },
            );
          },
        },
      );

      // Final cancel check: a stop that landed during the last
      // batch is honoured instead of claiming Done (round 2).
      if (await this.isCancelRequested(job)) {
        throw new UnrecoverableError(STATEMENT_STOPPED_MESSAGE);
      }
      await this.reportProgress(job, {
        stage: 'COMPLETE',
        percent: 100,
        message: 'Statement processing complete',
        step: 4,
      });

      await this.notifyUser(job, userId, 'ready', {
        rows: result.lineCount ?? result.transactions.length,
        needOk: result.exceptionsCount ?? result.exceptions.length,
      });

      logMemoryDiagnostics(this.logger, { stage: 'JOB_COMPLETE', jobId: job.id });
      this.logger.log(`Successfully processed statement job ${job.id}`);

      return {
        statement: {
          id: result.statement.id,
          fileName: result.statement.fileName,
          status: result.statement.status,
          statementStartDate: result.statement.statementStartDate,
          statementEndDate: result.statement.statementEndDate,
          pageCount: result.statement.pageCount,
          totalDebitsCents: result.statement.totalDebitsCents.toString(),
          totalCreditsCents: result.statement.totalCreditsCents.toString(),
        },
        transactionCount: result.lineCount ?? result.transactions.length,
        proposalsCount: result.proposalsCount ?? result.proposals.length,
        exceptionsCount: result.exceptionsCount ?? result.exceptions.length,
      };
    } catch (error: unknown) {
      const err = error as
        { message?: string; stack?: string; status?: number; name?: string } | undefined;
      this.logger.error(
        `Failed to process statement job ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );

      // A stop request wins even if a layer wrapped the stopped
      // error in other words: no auto-retry, no false Failed
      // email for a job the user stopped (round 2).
      if (await this.isCancelRequested(job)) {
        throw new UnrecoverableError(STATEMENT_STOPPED_MESSAGE);
      }
      // Prevent retrying non-retryable domain exceptions (e.g. duplicate files, missing storage objects, validation errors, OOM crashes)
      const errorMsg = String(err?.message || '');
      const isUnrecoverable =
        errorMsg.includes('Stopped by you') ||
        errorMsg.includes('Duplicate statement') ||
        errorMsg.includes('Date collision') ||
        errorMsg.includes('Period collision') ||
        errorMsg.includes('checksum') ||
        errorMsg.includes('Object not found') ||
        errorMsg.includes('heap out of memory') ||
        errorMsg.includes('Allocation failed') ||
        errorMsg.includes('exceeds the maximum supported limit') ||
        errorMsg.includes('password-protected') ||
        errorMsg.includes('scanned PDF') ||
        errorMsg.includes('too many pages') ||
        errorMsg.includes('over 25 MB') ||
        errorMsg.includes('damaged or incomplete') ||
        errorMsg.includes('do not match its opening and closing balance') ||
        err?.status === 400 ||
        err?.status === 409 ||
        err?.name === 'ConflictError' ||
        err?.name === 'BadRequestError';

      const attempts = job.opts?.attempts ?? 1;
      const isFinalAttempt = isUnrecoverable || (job.attemptsMade ?? 0) + 1 >= attempts;
      if (isFinalAttempt && !errorMsg.includes('Stopped by you')) {
        await this.notifyUser(job, userId, 'failed');
      }

      if (isUnrecoverable) {
        throw new UnrecoverableError(errorMsg);
      }

      throw error; // Let BullMQ handle network/transient retries
    }
  }

  /** Progress is best-effort: a Redis hiccup must not fail a
   * statement that is otherwise fine (round 2). The cancel check
   * above it stays strict. */
  private async reportProgress(
    job: Job<StatementJobData, unknown, string>,
    progress: Record<string, unknown>,
  ): Promise<void> {
    await job.updateProgress(progress as never).catch(() => undefined);
  }

  private async isCancelRequested(job: Job<StatementJobData>): Promise<boolean> {
    try {
      const fresh = await this.queue?.getJob(String(job.id));
      return Boolean((fresh?.data as StatementJobData | undefined)?.cancelRequested);
    } catch {
      return false;
    }
  }

  /** Best-effort email. Never fails the job; no key = EmailService logs only. */
  private async notifyUser(
    job: Job<StatementJobData, unknown, string>,
    userId: string,
    kind: 'ready' | 'failed',
    counts?: { rows: number; needOk: number },
  ): Promise<void> {
    const key = `${job.id}:${kind}`;
    if (!this.emailService || !this.prisma || this.emailedJobs.has(key)) {
      return;
    }
    this.emailedJobs.add(key);
    try {
      const user = await (
        this.prisma as unknown as {
          user: { findUnique: (a: unknown) => Promise<{ email: string } | null> };
        }
      ).user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (!user?.email) {
        return;
      }
      if (kind === 'ready') {
        await this.emailService.sendStatementReadyEmail(
          user.email,
          counts ?? { rows: 0, needOk: 0 },
        );
      } else {
        await this.emailService.sendStatementFailedEmail(user.email);
      }
    } catch (err) {
      this.logger.warn(
        `Statement ${kind} email not sent for job ${job.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
