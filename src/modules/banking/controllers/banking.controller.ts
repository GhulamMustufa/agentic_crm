import { InjectQueue } from '@nestjs/bullmq';
import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Inject,
  Sse,
  MessageEvent,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { Observable } from 'rxjs';

import { AuthorizationError, ValidationError } from '../../../core/errors/app-error';
import { CurrentUser } from '../../../core/security/decorators/auth.decorators';
import { JwtAuthGuard } from '../../../core/security/guards/jwt-auth.guard';
import {
  createStatementUploadKey,
  isStatementUploadKey,
  validateStatementSize,
} from '../../../core/storage/statement-upload';
import { OBJECT_STORAGE_TOKEN } from '../../../core/storage/storage.service';
import { presignedUrlSchema, queueStatementUploadSchema } from '../dto/banking.dto';
import {
  NEEDS_BANK_ACCOUNT_MESSAGE,
  UNFINISHED_STATEMENT_MESSAGE,
  existingStatementError,
  isExactDuplicateStatementError,
  isNeedsBankAccountError,
  isPeriodCollisionError,
  isUnfinishedStatementError,
} from '../duplicate-statement';
import { BankProcessingService } from '../services/bank-processing.service';

import type { TenantSessionContext } from '../../../core/context/tenant-context.service';
import type { IObjectStorage } from '../../../core/storage/storage.service';
import type { BankTransactionStatus } from '../domain/bank-transaction.entity';
import type { ExceptionSeverity, ExceptionStatus } from '../domain/exception-item.entity';
import type { ProposalStatus } from '../domain/proposal.entity';
import type {
  CreateBankAccountInput,
  PresignedUrlInput,
  QueueStatementUploadInput,
  CorrectProposalInput,
  RejectProposalInput,
  ResolveExceptionInput,
  BatchResolveExceptionsInput,
  ResolveExceptionClusterInput,
  ResolveExceptionGroupsInput,
  UndoExceptionResolutionsInput,
  PatternBulkPreviewInput,
  ResolvePatternBulkInput,
} from '../dto/banking.dto';

function serializeBigInt(obj: unknown): unknown {
  if (typeof obj === 'bigint') {
    return obj.toString();
  }
  if (obj instanceof Date) {
    return obj.toISOString();
  }
  if (Array.isArray(obj)) {
    return obj.map(serializeBigInt);
  }
  if (obj !== null && typeof obj === 'object') {
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, serializeBigInt(v)]));
  }
  return obj;
}

/** Strip hashes, IDs and raw internals from errors shown to users. */
export function plainStatementError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('file is empty')) {
    return 'This file is empty. Nothing was added. Choose a PDF or CSV with rows.';
  }
  // Actionable duplicates first (reviewer round 2): needs-account
  // and period collisions keep their true next step, never the
  // calm exact-duplicate words.
  if (isNeedsBankAccountError(message)) {
    // No assign tap exists (round 3): honest delete/choose/upload path.
    return NEEDS_BANK_ACCOUNT_MESSAGE;
  }
  if (isUnfinishedStatementError(message)) {
    return UNFINISHED_STATEMENT_MESSAGE;
  }
  if (isPeriodCollisionError(message)) {
    return 'A statement for these dates is already in for this account. Check Statement History first — the other copy may still need finishing. No rows were doubled.';
  }
  if (isExactDuplicateStatementError(message) || lower.includes('duplicate statement')) {
    // Legacy internal duplicate words (hash/IDs stripped). Display
    // only — Done classification stays exact-sentence only.
    return 'This statement was already uploaded. Check Statement History below — no need to upload it again.';
  }
  if (lower.includes('password') || lower.includes('encrypt')) {
    return 'This PDF is password-protected. Please remove the password, or upload a CSV from your bank instead.';
  }
  if (lower.includes('scanned') || lower.includes('no readable text')) {
    return 'This looks like a scanned PDF with no readable text. Please upload the original PDF or a CSV from your bank instead.';
  }
  if (lower.includes('free statements') || lower.includes('free statements can be')) {
    return message;
  }
  if (lower.includes('too many pages') || lower.includes('pages (limit')) {
    return 'This PDF has too many pages (limit 2000). Please split it by month and upload each part.';
  }
  if (
    lower.includes('over 25 mb') ||
    lower.includes('over 15 mb') ||
    lower.includes('over 10 mb') ||
    lower.includes('split it into smaller')
  ) {
    return message.replace('over 15 MB', 'over 25 MB');
  }
  if (lower.includes('do not match') || lower.includes('checksum') || lower.includes('mismatch')) {
    return 'The totals in this statement do not match its opening and closing balance, so nothing was imported. Please check the file, or upload a CSV from your bank instead.';
  }
  if (
    lower.includes('malformed') ||
    lower.includes('damaged') ||
    lower.includes('corrupt') ||
    lower.includes('missing %pdf') ||
    lower.includes('missing eof')
  ) {
    return 'This PDF looks damaged or incomplete. Please download it again from your bank and re-upload.';
  }
  if (lower.includes('object not found') || lower.includes('upload the statement')) {
    return 'The file did not finish uploading. Please try uploading it again.';
  }
  if (lower.includes('no good rows') || lower.includes('bad rows')) {
    return message.length > 900 ? `${message.slice(0, 900)}…` : message;
  }
  // Easy errors we wrote ourselves may pass; anything else is
  // server internals and becomes one safe line (allowlist,
  // round 2 — never cleaned-up raw text).
  const friendly = [
    'stopped by you',
    'could not find any rows',
    'could not finish sorting',
    'could not read this photo',
    'bank file is still being read',
    'old data is being deleted',
  ];
  if (friendly.some((phrase) => lower.includes(phrase))) {
    return message.length > 400 ? `${message.slice(0, 400)}…` : message;
  }
  return 'Something went wrong on our side. Your data is safe. Try again.';
}

@UseGuards(JwtAuthGuard)
@Controller('api/v1/banking')
export class BankingController {
  constructor(
    private readonly bankProcessingService: BankProcessingService,
    @Inject(OBJECT_STORAGE_TOKEN) private readonly storageService: IObjectStorage,
    @InjectQueue('statement-processing') private readonly statementQueue: Queue,
  ) {}

  private requireTenant(user: TenantSessionContext): string {
    if (!user.tenantId) {
      throw new AuthorizationError('Tenant context required for banking operations');
    }
    return user.tenantId;
  }

  // --- Bank Accounts ---
  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  async createBankAccount(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: CreateBankAccountInput,
  ) {
    const tenantId = this.requireTenant(user);
    const account = await this.bankProcessingService.createBankAccount(tenantId, user.userId, dto);
    return { data: serializeBigInt(account) };
  }

  @Get('accounts')
  @HttpCode(HttpStatus.OK)
  async listBankAccounts(@CurrentUser() user: TenantSessionContext) {
    const tenantId = this.requireTenant(user);
    const accounts = await this.bankProcessingService.listBankAccounts(tenantId);
    return { data: serializeBigInt(accounts) };
  }

  @Delete('accounts/:id')
  @HttpCode(HttpStatus.OK)
  async deleteBankAccount(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.deleteBankAccount(tenantId, user.userId, id);
    return { data: result };
  }

  // --- Bank Statements ---
  // The old synchronous base64 upload endpoint was removed in PR 2: files go
  // direct to object storage via presigned-url + queue-upload only.

  @Post('statements/presigned-url')
  @HttpCode(HttpStatus.OK)
  async getPresignedUrl(@CurrentUser() user: TenantSessionContext, @Body() dto: PresignedUrlInput) {
    const tenantId = this.requireTenant(user);
    // Empty file: friendly words before any job can exist (retest).
    if ((dto as PresignedUrlInput)?.fileSize === 0) {
      throw new ValidationError(
        'This file is empty. Nothing was added. Choose a PDF or CSV with rows.',
      );
    }
    const input = presignedUrlSchema.safeParse(dto);
    if (!input.success) {
      throw new ValidationError('Invalid statement upload request');
    }
    if (input.data.fileSize !== undefined) {
      validateStatementSize(input.data.fileSize, input.data.mimeType);
    }
    if (input.data.fileName !== 'sample-statement.csv') {
      await this.bankProcessingService.assertFreePlanAllowsUpload(tenantId, input.data.fileName);
    }
    const objectKey = createStatementUploadKey(tenantId);
    const url = await this.storageService.getPresignedUploadUrl(
      objectKey,
      input.data.mimeType,
      900,
    );
    return {
      data: {
        url,
        objectKey,
      },
    };
  }

  @Post('statements/queue-upload')
  @HttpCode(HttpStatus.ACCEPTED)
  async queueUpload(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: QueueStatementUploadInput,
  ) {
    const tenantId = this.requireTenant(user);
    const input = queueStatementUploadSchema.safeParse(dto);
    if (!input.success) {
      throw new ValidationError('Invalid statement processing request');
    }
    // Duplicate pre-check (round 3): calm exact-duplicate ONLY when
    // truly finished (PARSED/RECONCILED) with an account assigned.
    // NEEDS_REVIEW/unassigned and unfinished copies surface as
    // actionable needs-account/unfinished, never false Done.
    // FAILED/PROCESSING are allowed through: processing resumes.
    if (input.data.fileSha256) {
      const existing = await this.bankProcessingService.findStatementByHash(
        tenantId,
        input.data.fileSha256,
      );
      const duplicateError = existing ? existingStatementError(existing) : null;
      if (duplicateError) {
        throw duplicateError;
      }
    }
    await this.bankProcessingService.assertFreePlanAllowsUpload(
      tenantId,
      input.data.fileName,
      input.data.fileSha256,
    );
    if (!isStatementUploadKey(tenantId, input.data.objectKey)) {
      throw new AuthorizationError('Statement upload is outside the active workspace');
    }
    const objectSize = this.storageService.getObjectSize
      ? await this.storageService.getObjectSize(input.data.objectKey)
      : null;
    if (objectSize === null && !(await this.storageService.hasObject(input.data.objectKey))) {
      throw new ValidationError('Upload the statement before starting processing');
    }
    if (objectSize !== null) {
      try {
        validateStatementSize(objectSize, input.data.mimeType);
      } catch (err) {
        await this.storageService.deleteObject(input.data.objectKey).catch(() => undefined);
        throw err;
      }
    } else {
      // Size unknown (S3 Head gave no length): verify the real
      // bytes before queueing (reviewer round 2 LOW), so an empty
      // or oversized file is refused here with friendly words
      // instead of becoming a false Failed job in the bell.
      try {
        const buffer = await this.storageService.getObject(input.data.objectKey, true);
        validateStatementSize(buffer.length, input.data.mimeType);
      } catch (err) {
        if (err instanceof ValidationError) {
          await this.storageService.deleteObject(input.data.objectKey).catch(() => undefined);
        }
        throw err;
      }
    }
    const job = await this.statementQueue.add(
      'process-statement',
      {
        tenantId,
        userId: user.userId,
        dto: input.data,
      },
      {
        jobId: input.data.objectKey.replaceAll('/', '-'),
        // Safe now: re-processing a statement with saved rows resumes from
        // the checkpoint instead of dying as its own duplicate.
        attempts: 2,
      },
    );

    return {
      data: {
        jobId: job.id,
        status: 'QUEUED',
      },
    };
  }

  @SkipThrottle()
  @Get('statements/jobs/:id')
  @HttpCode(HttpStatus.OK)
  async getJobStatus(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    const tenantId = this.requireTenant(user);
    const job = await this.statementQueue.getJob(id);
    if (!job || job.data.tenantId !== tenantId) {
      return { data: { id, state: 'not_found' } };
    }
    const state = await job.getState();
    // Duplicate race is calm Done/already-uploaded, never false
    // Failed, whichever screen polls it (retest).
    const duplicateDone = state === 'failed' && isExactDuplicateStatementError(job.failedReason);
    // Round 3: a legacy job that "completed" as NEEDS_REVIEW with
    // zero rows added is not Done. Surface needs-account Failed.
    const needsAccountDone =
      state === 'completed' &&
      (job.returnvalue as { statement?: { status?: string } } | undefined)?.statement?.status ===
        'NEEDS_REVIEW';
    return {
      data: {
        id: job.id,
        state: duplicateDone ? 'completed' : needsAccountDone ? 'failed' : state,
        progress: duplicateDone ? { percent: 100, stage: 'COMPLETE' } : job.progress,
        result: duplicateDone
          ? {
              alreadyUploaded: true,
              statement: {
                id: '',
                fileName: job.data?.dto?.fileName || 'bank file',
                status: 'ALREADY_UPLOADED',
              },
              transactionCount: 0,
              proposalsCount: 0,
              exceptionsCount: 0,
            }
          : state === 'completed' && !needsAccountDone
            ? serializeBigInt(job.returnvalue)
            : null,
        failedReason: needsAccountDone
          ? NEEDS_BANK_ACCOUNT_MESSAGE
          : !duplicateDone && job.failedReason
            ? plainStatementError(job.failedReason)
            : undefined,
      },
    };
  }

  @SkipThrottle()
  @Sse('statements/stream/:id')
  streamJobStatus(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((observer) => {
      let isSubscribed = true;
      const poll = async () => {
        if (!isSubscribed) {
          return;
        }
        try {
          const res = await this.getJobStatus(user, id);
          observer.next({ data: JSON.stringify(res.data) } as MessageEvent);
          if (
            res.data.state === 'completed' ||
            res.data.state === 'failed' ||
            res.data.state === 'not_found'
          ) {
            observer.complete();
            isSubscribed = false;
            return;
          }
        } catch (err: unknown) {
          observer.error(err);
          isSubscribed = false;
          return;
        }
        if (isSubscribed) {
          setTimeout(poll, 1500);
        }
      };

      poll();
      return () => {
        isSubscribed = false;
      };
    });
  }

  @Get('statements/free-usage')
  @HttpCode(HttpStatus.OK)
  async freeUsage(@CurrentUser() user: TenantSessionContext) {
    const tenantId = this.requireTenant(user);
    const usage = await this.bankProcessingService.getFreePlanUsage(tenantId);
    return { data: usage };
  }

  @Get('statements')
  @HttpCode(HttpStatus.OK)
  async listStatements(
    @CurrentUser() user: TenantSessionContext,
    @Query('bankAccountId') bankAccountId?: string,
  ) {
    const tenantId = this.requireTenant(user);
    const statements = await this.bankProcessingService.listStatements(tenantId, bankAccountId);
    return { data: serializeBigInt(statements) };
  }

  @Post('statements/:id/retry')
  @HttpCode(HttpStatus.OK)
  async retryStatement(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.retryStatementProcessing(
      tenantId,
      user.userId,
      id,
    );
    return { data: serializeBigInt(result) };
  }

  // --- Transactions ---
  @Delete('statements/:id')
  @HttpCode(HttpStatus.OK)
  async deleteStatement(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.deleteStatement(tenantId, user.userId, id);
    return { data: result };
  }

  @Get('transactions')
  @HttpCode(HttpStatus.OK)
  async listTransactions(
    @CurrentUser() user: TenantSessionContext,
    @Query('bankAccountId') bankAccountId?: string,
    @Query('status') statusRaw?: string,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
    @Query('search') search?: string,
  ) {
    const tenantId = this.requireTenant(user);
    const page = pageStr ? Math.max(1, parseInt(pageStr, 10)) : 1;
    const requestedSize = pageSizeStr
      ? Math.max(1, parseInt(pageSizeStr, 10))
      : limitStr
        ? Math.max(1, parseInt(limitStr, 10))
        : 100;
    const limit = Math.min(requestedSize, 500); // Safeguard memory by capping at 500
    const offset = offsetStr ? Math.max(0, parseInt(offsetStr, 10)) : (page - 1) * limit;

    const statusMap: Record<string, BankTransactionStatus[]> = {
      AI_MATCHED: ['PROPOSED', 'MATCHED'],
      PENDING_REVIEW: ['UNRECONCILED', 'FLAGGED'],
    };
    const statuses = statusRaw
      ? (statusMap[statusRaw] ?? [statusRaw as BankTransactionStatus])
      : undefined;
    const [items, totals, overall] = await Promise.all([
      this.bankProcessingService.listTransactions(tenantId, {
        bankAccountId,
        statuses,
        limit,
        offset,
        search,
      }),
      // Header totals cover ALL filtered rows, not just this page.
      this.bankProcessingService.aggregateTransactions(tenantId, {
        bankAccountId,
        statuses,
        search,
      }),
      // Sorted % denominator: all rows, unfiltered.
      this.bankProcessingService.aggregateTransactions(tenantId, { bankAccountId }),
    ]);
    const totalCount = totals.totalCount;

    return {
      data: serializeBigInt(items),
      meta: {
        pagination: {
          totalCount,
          page,
          pageSize: limit,
          totalPages: Math.ceil(totalCount / limit) || 1,
        },
        totals: serializeBigInt({
          ...totals,
          overallCount: overall.totalCount,
          overallReconciledCount: overall.reconciledCount,
        }),
      },
    };
  }

  @Post('transactions/:id/undo-approval')
  @HttpCode(HttpStatus.OK)
  async undoTransactionApproval(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.undoTransactionApproval(
      tenantId,
      user.userId,
      id,
    );
    return { data: serializeBigInt(result) };
  }

  // --- Proposals ---
  @Get('proposals')
  @HttpCode(HttpStatus.OK)
  async listProposals(
    @CurrentUser() user: TenantSessionContext,
    @Query('status') status?: ProposalStatus,
  ) {
    const tenantId = this.requireTenant(user);
    const proposals = await this.bankProcessingService.listProposals(tenantId, status);
    return { data: serializeBigInt(proposals) };
  }

  @Post('proposals/:id/approve')
  @HttpCode(HttpStatus.OK)
  async approveProposal(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    const tenantId = this.requireTenant(user);
    const proposal = await this.bankProcessingService.approveProposal(tenantId, user.userId, id);
    return { data: serializeBigInt(proposal) };
  }

  @Post('proposals/:id/correct')
  @HttpCode(HttpStatus.OK)
  async correctProposal(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() dto: CorrectProposalInput,
  ) {
    const tenantId = this.requireTenant(user);
    const proposal = await this.bankProcessingService.correctAndApproveProposal(
      tenantId,
      user.userId,
      id,
      dto,
    );
    return { data: serializeBigInt(proposal) };
  }

  @Post('proposals/:id/reject')
  @HttpCode(HttpStatus.OK)
  async rejectProposal(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() dto: RejectProposalInput,
  ) {
    const tenantId = this.requireTenant(user);
    const proposal = await this.bankProcessingService.rejectProposal(
      tenantId,
      user.userId,
      id,
      dto,
    );
    return { data: serializeBigInt(proposal) };
  }

  // --- Exceptions ---
  @Get('exceptions')
  @HttpCode(HttpStatus.OK)
  async listExceptions(
    @CurrentUser() user: TenantSessionContext,
    @Query('status') status?: ExceptionStatus,
    @Query('severity') severity?: ExceptionSeverity,
    @Query('page') pageStr?: string,
    @Query('pageSize') pageSizeStr?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
    @Query('search') search?: string,
  ) {
    const tenantId = this.requireTenant(user);
    const page = pageStr ? Math.max(1, parseInt(pageStr, 10)) : 1;
    const requestedSize = pageSizeStr
      ? Math.max(1, parseInt(pageSizeStr, 10))
      : limitStr
        ? Math.max(1, parseInt(limitStr, 10))
        : 50;
    const limit = Math.min(requestedSize, 200); // Safeguard memory by capping at 200
    const offset = offsetStr ? Math.max(0, parseInt(offsetStr, 10)) : (page - 1) * limit;

    const [items, totalCount, overallCount] = await Promise.all([
      this.bankProcessingService.listExceptions(tenantId, {
        status,
        severity,
        limit,
        offset,
        search,
      }),
      this.bankProcessingService.countExceptions(tenantId, {
        status,
        severity,
        search,
      }),
      // Button count stays overall; search only narrows the list.
      this.bankProcessingService.countExceptions(tenantId, { status, severity }),
    ]);

    return {
      data: serializeBigInt(items),
      meta: {
        pagination: {
          totalCount,
          overallCount,
          page,
          pageSize: limit,
          totalPages: Math.ceil(totalCount / limit) || 1,
        },
      },
    };
  }

  @Post('exceptions/batch-resolve')
  @HttpCode(HttpStatus.OK)
  async batchResolveExceptions(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: BatchResolveExceptionsInput,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.batchResolveExceptions(
      tenantId,
      user.userId,
      dto,
    );
    return { data: serializeBigInt(result) };
  }

  @Get('exceptions/clusters')
  @HttpCode(HttpStatus.OK)
  async getExceptionClusters(
    @CurrentUser() user: TenantSessionContext,
    @Query('search') search?: string,
  ) {
    const tenantId = this.requireTenant(user);
    // Groups follow the top page search, same as the list below.
    const clusters = await this.bankProcessingService.getExceptionClusters(tenantId, search);
    return { data: serializeBigInt(clusters) };
  }

  @Post('exceptions/resolve-cluster')
  @HttpCode(HttpStatus.OK)
  async resolveExceptionCluster(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: ResolveExceptionClusterInput,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.resolveExceptionCluster(
      tenantId,
      user.userId,
      dto,
    );
    return { data: serializeBigInt(result) };
  }

  @Post('exceptions/resolve-groups')
  @HttpCode(HttpStatus.OK)
  async resolveExceptionGroups(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: ResolveExceptionGroupsInput,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.resolveExceptionGroups(
      tenantId,
      user.userId,
      dto,
    );
    return { data: serializeBigInt(result) };
  }

  // Pattern bulk: client sends pattern + limit only; server selects rows.
  @Post('exceptions/pattern-preview')
  @HttpCode(HttpStatus.OK)
  async getPatternBulkPreview(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: PatternBulkPreviewInput,
  ) {
    const tenantId = this.requireTenant(user);
    const preview = await this.bankProcessingService.getPatternBulkPreview(tenantId, dto);
    return { data: serializeBigInt(preview) };
  }

  @Post('exceptions/resolve-pattern')
  @HttpCode(HttpStatus.OK)
  async resolvePatternBulk(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: ResolvePatternBulkInput,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.resolvePatternBulk(tenantId, user.userId, dto);
    return { data: serializeBigInt(result) };
  }

  @Post('exceptions/undo-batch')
  @HttpCode(HttpStatus.OK)
  async undoExceptionResolutions(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: UndoExceptionResolutionsInput,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.undoExceptionResolutions(
      tenantId,
      user.userId,
      dto,
    );
    return { data: serializeBigInt(result) };
  }

  @Post('exceptions/:id/resolve')
  @HttpCode(HttpStatus.OK)
  async resolveException(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() dto: ResolveExceptionInput,
  ) {
    const tenantId = this.requireTenant(user);
    const exception = await this.bankProcessingService.resolveException(
      tenantId,
      user.userId,
      id,
      dto,
    );
    // Server truth for screen counts after approve/dismiss.
    const remainingCount = await this.bankProcessingService.countExceptions(tenantId, {
      status: 'OPEN',
    });
    return { data: serializeBigInt({ ...exception, remainingCount }) };
  }

  @Post('exceptions/:id/undo')
  @HttpCode(HttpStatus.OK)
  async undoExceptionResolution(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
  ) {
    const tenantId = this.requireTenant(user);
    const result = await this.bankProcessingService.undoExceptionResolution(
      tenantId,
      user.userId,
      id,
    );
    return { data: serializeBigInt(result) };
  }
}
