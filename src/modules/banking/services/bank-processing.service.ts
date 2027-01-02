import * as crypto from 'crypto';

import { Inject, Injectable, Optional, forwardRef, Logger } from '@nestjs/common';

import { AiAccountantService } from './ai-accountant.service';
import {
  FREE_MAX_PDF_PAGES,
  freeLimitReachedMessage,
  freePageLimitMessage,
  getFreePlanUsage,
  isSampleStatement,
  type FreePlanUsage,
} from './free-plan-limit';
import { StatementValidationService } from './statement-validation.service';
import { AppConfigService } from '../../../core/config/config.service';
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../../../core/errors/app-error';
import { AppSettingsService } from '../../../core/settings/app-settings.service';
import { validateStatementSize } from '../../../core/storage/statement-upload';
import { OBJECT_STORAGE_TOKEN, type IObjectStorage } from '../../../core/storage/storage.service';
import { AuditService } from '../../audit/services/audit.service';
import {
  COUNTERPARTY_REPOSITORY_TOKEN,
  type ICounterpartyRepository,
} from '../../counterparties/domain/counterparty.repository.interface';
import {
  INVOICE_REPOSITORY_TOKEN,
  type IInvoiceRepository,
} from '../../invoices/domain/invoice.repository.interface';
import { LedgerService } from '../../ledger/services/ledger.service';
import {
  TENANT_REPOSITORY_TOKEN,
  type ITenantRepository,
} from '../../organization/domain/tenant.repository.interface';
import {
  BANKING_REPOSITORY_TOKEN,
  type IBankingRepository,
  type CreateBankTransactionInput,
  type CreateProposalInput,
  type CreateExceptionInput,
} from '../domain/banking.repository.interface';
import {
  createBankAccountSchema,
  uploadStatementSchema,
  correctProposalSchema,
  rejectProposalSchema,
  resolveExceptionSchema,
  batchResolveExceptionsSchema,
  resolveExceptionClusterSchema,
  resolveExceptionGroupsSchema,
  undoExceptionResolutionsSchema,
  patternBulkPreviewSchema,
  resolvePatternBulkSchema,
  PATTERN_BULK_MAX_ROWS,
} from '../dto/banking.dto';
import {
  ExactDuplicateStatementError,
  NEEDS_BANK_ACCOUNT_MESSAGE,
  NeedsBankAccountStatementError,
  UnfinishedStatementError,
  classifyExistingStatement,
  existingStatementError,
} from '../duplicate-statement';
import { CsvStatementParser } from '../parsers/csv-statement.parser';
import { ImageStatementParser } from '../parsers/image-statement.parser';
import { PdfStatementParser, MalformedPdfError } from '../parsers/pdf-statement.parser';
import { isStatementSummaryLine, stripStatementSummarySuffix } from '../parsers/statement-summary';
import { logMemoryDiagnostics } from '../utils/memory-diagnostics';
import { cleanBankPayee } from '../utils/payee-cleaner';

import type { AiClassificationResult } from './ai-accountant.service';
import type { BankAccountEntity } from '../domain/bank-account.entity';
import type { BankStatementEntity, BankStatementStatus } from '../domain/bank-statement.entity';
import type {
  BankTransactionEntity,
  BankTransactionStatus,
} from '../domain/bank-transaction.entity';
import type { ExceptionItemEntity } from '../domain/exception-item.entity';
import type { ProposalEntity, AiDecisionEvidence } from '../domain/proposal.entity';
import type {
  CreateBankAccountInput,
  UploadStatementInput,
  CorrectProposalInput,
  RejectProposalInput,
  ResolveExceptionInput,
  BatchResolveExceptionsInput,
  ResolveExceptionClusterInput,
  ResolveExceptionGroupsInput,
  UndoExceptionResolutionsInput,
  PatternBulkPreviewInput,
  ResolvePatternBulkInput,
  PatternBulkPattern,
} from '../dto/banking.dto';

/** A user stop is not a failure: it must pass through parse and
 * categorizing untouched — no FAILED record, no AI_FAILURE, no
 * auto-retry. Saved rows stay as the retry checkpoint. */
export function isStoppedByUserError(err: unknown): boolean {
  return err instanceof Error && /stopped by you/i.test(err.message);
}

export function computeSha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function computeTransactionHash(
  tenantId: string,
  bankAccountId: string,
  date: string,
  amountCents: bigint,
  description: string,
  sourceSequence?: number,
): string {
  const seqPart = sourceSequence !== undefined ? `:${sourceSequence}` : '';
  const payload = `${tenantId}:${bankAccountId}:${date}:${amountCents.toString()}:${description.trim()}${seqPart}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

interface PatternBulkRow {
  exceptionId: string;
  direction: 'INFLOW' | 'OUTFLOW';
  currency: string;
  amountCents: bigint;
  ownName: boolean;
}

@Injectable()
export class BankProcessingService {
  private readonly validationService: StatementValidationService;

  constructor(
    @Inject(BANKING_REPOSITORY_TOKEN)
    private readonly bankingRepo: IBankingRepository,
    @Inject(COUNTERPARTY_REPOSITORY_TOKEN)
    private readonly counterpartyRepo: ICounterpartyRepository,
    @Inject(INVOICE_REPOSITORY_TOKEN)
    private readonly invoiceRepo: IInvoiceRepository,
    @Inject(forwardRef(() => LedgerService))
    private readonly ledgerService: LedgerService,
    @Inject(forwardRef(() => AuditService))
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => AiAccountantService))
    private readonly aiAccountant: AiAccountantService,
    @Inject(forwardRef(() => CsvStatementParser))
    private readonly csvParser: CsvStatementParser,
    @Inject(forwardRef(() => PdfStatementParser))
    private readonly pdfParser: PdfStatementParser,
    @Optional()
    @Inject(forwardRef(() => ImageStatementParser))
    private readonly imageParser?: ImageStatementParser,
    @Optional()
    @Inject(forwardRef(() => StatementValidationService))
    validationService?: StatementValidationService,
    @Optional()
    @Inject(OBJECT_STORAGE_TOKEN)
    private readonly storage?: IObjectStorage,
    @Optional() private readonly config?: AppConfigService,
    @Optional() private readonly appSettings?: AppSettingsService,
    // Company + owner names for the own-name pattern. Optional so unit
    // tests and older wiring keep working; without it the own-name
    // pattern simply matches nothing and says so in the preview.
    @Optional()
    @Inject(TENANT_REPOSITORY_TOKEN)
    private readonly tenantRepo?: ITenantRepository,
  ) {
    this.validationService = validationService ?? new StatementValidationService();
  }

  private readonly logger = new Logger(BankProcessingService.name);
  private readonly processingLocks = new Set<string>();

  private get reviewOnly(): boolean {
    return this.config?.get('BANKING_REVIEW_ONLY') ?? false;
  }

  private requirePostingEnabled(): void {
    if (this.reviewOnly) {
      throw new UnprocessableEntityError('Ledger posting is disabled in banking review-only mode');
    }
  }

  // --- Bank Account Management ---
  async createBankAccount(
    tenantId: string,
    userId: string,
    rawDto: CreateBankAccountInput,
  ): Promise<BankAccountEntity> {
    const parseResult = createBankAccountSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Bank Account validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // Verify linked ledger account exists
    const ledgerAcc = await this.ledgerService.getAccountById(tenantId, dto.ledgerAccountId);
    if (!ledgerAcc) {
      throw new NotFoundError('Chart of Accounts item', dto.ledgerAccountId);
    }

    const account = await this.bankingRepo.createBankAccount({
      tenantId,
      ledgerAccountId: dto.ledgerAccountId,
      accountName: dto.accountName,
      institutionName: dto.institutionName,
      accountType: dto.accountType,
      currency: dto.currency,
      accountNumberLast4: dto.accountNumberLast4,
    });

    await this.auditService.recordEvent({
      tenantId,
      action: 'BANK_ACCOUNT_CREATED',
      entityType: 'BANK_ACCOUNT',
      entityId: account.id,
      actorType: 'USER',
      actorId: userId,
      newState: {
        accountName: account.accountName,
        institutionName: account.institutionName,
        accountNumberLast4: account.accountNumberLast4,
      },
    });

    return account;
  }

  async findStatementByHash(
    tenantId: string,
    fileSha256: string,
  ): Promise<BankStatementEntity | null> {
    return this.bankingRepo.findBankStatementByHash(tenantId, fileSha256);
  }

  async getFreePlanUsage(tenantId: string): Promise<FreePlanUsage> {
    const statements = await this.bankingRepo.listBankStatements(tenantId);
    // Admin settings (DB) override code defaults; bonus adds this month.
    const settings = this.appSettings ? await this.appSettings.get() : null;
    const bonus = this.appSettings ? await this.appSettings.getBonus(tenantId) : 0;
    return getFreePlanUsage(statements, tenantId, new Date(), {
      limit: settings?.freeMonthlyLimit,
      maxPages: settings?.paymentsEnabled ? settings.freeMaxPdfPages : FREE_MAX_PDF_PAGES,
      bonus,
    });
  }

  /** Throws a plain message when the free monthly limit is already used up. Sample never counts. */
  async assertFreePlanAllowsUpload(
    tenantId: string,
    fileName: string,
    fileSha256?: string | null,
  ): Promise<void> {
    if (isSampleStatement(fileName, fileSha256)) {
      return;
    }
    const usage = await this.getFreePlanUsage(tenantId);
    if (usage.remaining <= 0) {
      throw new ValidationError(freeLimitReachedMessage(usage.limit));
    }
  }

  async listBankAccounts(tenantId: string): Promise<BankAccountEntity[]> {
    const accounts = await this.bankingRepo.listBankAccounts(tenantId);
    if (!this.bankingRepo.getBankAccountSummaries) {
      return accounts;
    }
    const summaries = await this.bankingRepo.getBankAccountSummaries(tenantId);
    return accounts.map((acc) => {
      const sum = summaries.get(acc.id);
      if (!sum) {
        return acc;
      }
      const latest = sum.latestStatementBalanceCents;
      return {
        ...acc,
        // Balance must reflect the statement, never a stale stored RM0.
        currentBalanceCents: latest ?? sum.approvedNetCents,
        reconciledBalanceCents: sum.approvedNetCents,
        statementNetCents: sum.statementNetCents,
        approvedNetCents: sum.approvedNetCents,
        latestStatementBalanceCents: latest,
        balanceSource:
          latest !== null
            ? ('STATEMENT' as const)
            : sum.rowCount > 0
              ? ('APPROVED' as const)
              : ('NONE' as const),
        rowCount: sum.rowCount,
        waitingCount: sum.waitingCount,
      };
    });
  }

  async getBankAccountById(tenantId: string, id: string): Promise<BankAccountEntity | null> {
    return this.bankingRepo.findBankAccountById(tenantId, id);
  }

  /** Delete an uploaded statement + its unapproved rows. Approved rows block it. */
  async deleteStatement(
    tenantId: string,
    userId: string,
    statementId: string,
  ): Promise<{ deleted: boolean; transactionCount: number; fileName: string }> {
    const statement = await this.bankingRepo.findBankStatementById(tenantId, statementId);
    if (!statement) {
      throw new NotFoundError('Statement', statementId);
    }
    const result = await this.bankingRepo.deleteBankStatementCascade(tenantId, statementId);
    if (!result.deleted) {
      throw new ConflictError(
        'This statement cannot be deleted because some rows are already approved and in your books. Undo those rows first, then delete.',
      );
    }
    await this.auditService.recordEvent({
      tenantId,
      action: 'STATEMENT_DELETED',
      entityType: 'BANK_STATEMENT',
      entityId: statementId,
      actorType: 'USER',
      actorId: userId,
      previousState: { fileName: statement.fileName, transactionCount: result.transactionCount },
    });
    return {
      deleted: true,
      transactionCount: result.transactionCount,
      fileName: statement.fileName,
    };
  }

  /** Delete a bank account only when empty (no statements, no rows). */
  async deleteBankAccount(
    tenantId: string,
    userId: string,
    accountId: string,
  ): Promise<{ deleted: boolean; accountName: string }> {
    const account = await this.bankingRepo.findBankAccountById(tenantId, accountId);
    if (!account) {
      throw new NotFoundError('Bank Account', accountId);
    }
    const result = await this.bankingRepo.deleteEmptyBankAccount(tenantId, accountId);
    if (!result.deleted) {
      throw new ConflictError(
        'This bank account still has statements. Delete those statements first, then delete the account.',
      );
    }
    await this.auditService.recordEvent({
      tenantId,
      action: 'BANK_ACCOUNT_DELETED',
      entityType: 'BANK_ACCOUNT',
      entityId: accountId,
      actorType: 'USER',
      actorId: userId,
      previousState: { accountName: account.accountName },
    });
    return { deleted: true, accountName: account.accountName };
  }

  // --- Bank Statement Ingestion & Pipeline Orchestration ---
  async processStatementUpload(
    tenantId: string,
    userId: string,
    rawDto: UploadStatementInput,
    options?: {
      simulateAiTimeout?: boolean;
      simulateAiFailure?: boolean;
      lightweightResult?: boolean;
      jobId?: string | number;
      /** Object already in storage (queue flow): keep it, don't re-upload a copy. */
      storedObjectKey?: string;
      onProgress?: (progress: {
        stage: string;
        percent: number;
        message: string;
        step: number;
        pagesDone?: number;
        totalPages?: number;
        rowsSoFar?: number;
      }) => Promise<void> | void;
    },
  ): Promise<{
    statement: BankStatementEntity;
    transactions: BankTransactionEntity[];
    proposals: ProposalEntity[];
    exceptions: ExceptionItemEntity[];
    lineCount?: number;
    proposalsCount?: number;
    exceptionsCount?: number;
  }> {
    const parseResult = uploadStatementSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Statement upload validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // 1. Validate Bank Account (if provided)
    validateStatementSize(
      Buffer.isBuffer(dto.content)
        ? dto.content.length
        : Buffer.byteLength(dto.content, dto.mimeType === 'text/csv' ? 'utf8' : 'base64'),
      dto.mimeType,
    );
    let bankAccount: BankAccountEntity | null = null;
    if (dto.bankAccountId) {
      bankAccount = await this.bankingRepo.findBankAccountById(tenantId, dto.bankAccountId);
      if (!bankAccount) {
        throw new NotFoundError('Bank Account', dto.bankAccountId);
      }
    }

    const lockKey = `${tenantId}:${dto.bankAccountId || 'unassigned'}`;
    if (this.processingLocks.has(lockKey)) {
      throw new ConflictError(
        `Concurrent statement processing already in progress for bank account ${bankAccount?.accountName || 'unassigned'}`,
      );
    }
    this.processingLocks.add(lockKey);

    try {
      await options?.onProgress?.({
        stage: 'EXTRACTING',
        percent: 25,
        message: 'Extracting document text and layout...',
        step: 1,
      });

      // 2. Compute File SHA-256 for exact statement duplicate detection
      const fileSha256 = computeSha256(dto.content);
      const existingByHash = await this.bankingRepo.findBankStatementByHash(tenantId, fileSha256);
      if (
        existingByHash &&
        (existingByHash.status === 'FAILED' || existingByHash.status === 'PROCESSING')
      ) {
        const savedRows = await this.bankingRepo.listTransactionsByStatementId(
          tenantId,
          existingByHash.id,
        );
        if (savedRows.length > 0) {
          // Checkpoint resume: rows already saved, finish classification
          // instead of failing as a duplicate of itself.
          return this.resumeStatementProcessing(tenantId, userId, existingByHash, options);
        }
      }
      if (existingByHash) {
        // Round 3: calm exact-duplicate ONLY when truly finished
        // with an account. NEEDS_REVIEW/unassigned and unfinished
        // copies are actionable failures, never false Done.
        const duplicateError = existingStatementError(existingByHash);
        if (duplicateError) {
          if (classifyExistingStatement(existingByHash) === 'exact') {
            // Flag Duplicate Statement Exception (exact copy only;
            // needs-account already has its UNASSIGNED item).
            const exception = await this.bankingRepo.createExceptionItem({
              tenantId,
              entityType: 'STATEMENT',
              entityId: existingByHash.id,
              exceptionType: 'DUPLICATE_STATEMENT',
              severity: 'HIGH',
              reason: `Bank statement with identical cryptographic hash (${fileSha256}) was previously uploaded on ${existingByHash.createdAt.toISOString()}`,
              evidence: [{ fileSha256, previousStatementId: existingByHash.id }],
            });
            void exception;
          }
          throw duplicateError;
        }
        // FAILED/PROCESSING with no saved rows: replace the dead
        // copy. If it cannot be replaced, surface its true kind.
        if (
          !(await this.bankingRepo.deleteFailedBankStatementWithoutTransactions(
            tenantId,
            existingByHash.id,
          ))
        ) {
          throw !existingByHash.bankAccountId
            ? new NeedsBankAccountStatementError()
            : existingByHash.status === 'PROCESSING'
              ? new UnfinishedStatementError()
              : new ExactDuplicateStatementError();
        }
      }

      // Free-plan limit: sample never counts; failed uploads never count
      // because only successfully parsed statements are counted.
      await this.assertFreePlanAllowsUpload(tenantId, dto.fileName, fileSha256);

      // P1 (QA 22 Dec): free 100-page check BEFORE expensive parsing,
      // using the cheap page-tree count when present. Post-parse check
      // below stays as backstop for compressed page trees.
      if (dto.mimeType === 'application/pdf' && !isSampleStatement(dto.fileName, fileSha256)) {
        const buf = Buffer.isBuffer(dto.content)
          ? dto.content
          : Buffer.from(dto.content as string, 'base64');
        const counts = [...buf.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) =>
          Number(m[1]),
        );
        const cheapPages = counts.length ? Math.max(...counts) : 0;
        const s1 = this.appSettings ? await this.appSettings.get() : null;
        const maxPages = s1 && s1.paymentsEnabled ? s1.freeMaxPdfPages : FREE_MAX_PDF_PAGES;
        if (cheapPages > maxPages) {
          throw new ValidationError(freePageLimitMessage(cheapPages, maxPages));
        }
      }

      // 3. Document Extraction (CSV, Image, or PDF)
      let parsedData;
      try {
        if (dto.mimeType === 'text/csv') {
          parsedData = await this.csvParser.parse(dto.content, {
            bankInstitution: bankAccount?.institutionName,
            currency: bankAccount?.currency,
          });
        } else if (dto.mimeType.startsWith('image/')) {
          if (!this.imageParser) {
            throw new ValidationError('Image statement processing parser is not configured');
          }
          parsedData = await this.imageParser.parse(dto.content, {
            bankInstitution: bankAccount?.institutionName,
            currency: bankAccount?.currency,
          });
        } else {
          parsedData = await this.pdfParser.parse(dto.content, {
            onProgress: async ({ pagesDone, totalPages, rowsSoFar }) => {
              await options?.onProgress?.({
                stage: 'EXTRACTING',
                percent: 25 + Math.round((pagesDone / Math.max(1, totalPages)) * 20),
                message: `Reading pages ${pagesDone.toLocaleString()} of ${totalPages.toLocaleString()} (${rowsSoFar.toLocaleString()} rows so far)...`,
                step: 1,
                pagesDone,
                totalPages,
                rowsSoFar,
              });
            },
          });
        }
      } catch (err) {
        if (isStoppedByUserError(err)) {
          throw err;
        }
        // Create temporary statement record in FAILED state for auditing
        const failedStatement = await this.bankingRepo.createBankStatement({
          tenantId,
          bankAccountId: bankAccount?.id || null,
          fileName: dto.fileName,
          fileSha256,
          mimeType: dto.mimeType,
          statementStartDate: new Date(Date.now() - 5000).toISOString(),
          statementEndDate: new Date().toISOString(),
          openingBalanceCents: 0n,
          closingBalanceCents: 0n,
          totalDebitsCents: 0n,
          totalCreditsCents: 0n,
          status: 'FAILED',
        });

        const excType =
          err instanceof MalformedPdfError
            ? 'MALFORMED_PDF'
            : dto.mimeType.startsWith('image/')
              ? 'EXTRACTION_UNCERTAIN'
              : 'MISSING_FIELDS';
        const reason = err instanceof Error ? err.message : 'Unknown parsing failure';

        const exc = await this.bankingRepo.createExceptionItem({
          tenantId,
          entityType: 'STATEMENT',
          entityId: failedStatement.id,
          exceptionType: excType,
          severity: 'HIGH',
          reason: `Failed to extract bank statement: ${reason}`,
        });

        await this.bankingRepo.updateBankStatementStatus(
          tenantId,
          failedStatement.id,
          'FAILED',
          reason,
        );

        void exc;
        if (dto.mimeType.startsWith('image/')) {
          throw new ValidationError(
            'We could not read this photo. Please take a clear, straight photo of the full statement, or upload a PDF or CSV from your bank instead.',
          );
        }
        throw new ValidationError(reason.replace(/^Malformed PDF statement:\s*/i, ''));
      }

      // P1 (QA 22 Dec): 0 rows is a plain failure, never a success that
      // burns a free credit.
      if (!parsedData.transactions || parsedData.transactions.length === 0) {
        throw new ValidationError(
          dto.mimeType.startsWith('image/')
            ? 'We could not find any rows in this photo. Please take a clear, straight photo of the full statement, or upload a PDF or CSV from your bank instead. This did not count against your free statements.'
            : 'We could not find any rows in this statement. Please check the file, or upload a CSV from your bank instead. This did not count against your free statements.',
        );
      }

      // Free-plan page limit, checked once page count is known. Throwing
      // here creates no counted statement, so this upload stays free.
      const s2 = this.appSettings ? await this.appSettings.get() : null;
      const maxPagesAfterParse = s2 && s2.paymentsEnabled ? s2.freeMaxPdfPages : FREE_MAX_PDF_PAGES;
      if (
        !isSampleStatement(dto.fileName, fileSha256) &&
        (parsedData.pageCount || 1) > maxPagesAfterParse
      ) {
        throw new ValidationError(
          freePageLimitMessage(parsedData.pageCount || 1, maxPagesAfterParse),
        );
      }

      // 3.25 Deterministic Financial Validation Engine (Phase 6)
      await options?.onProgress?.({
        stage: 'VALIDATING',
        percent: 50,
        message: 'Verifying mathematical checksums and running balances...',
        step: 2,
      });

      const validation = this.validationService.validate(parsedData);
      if (!validation.isValid) {
        const failedStatement = await this.bankingRepo.createBankStatement({
          tenantId,
          bankAccountId: bankAccount?.id || null,
          fileName: dto.fileName,
          fileSha256,
          mimeType: dto.mimeType,
          statementStartDate: parsedData.startDate || new Date().toISOString(),
          statementEndDate: parsedData.endDate || new Date().toISOString(),
          openingBalanceCents: parsedData.openingBalanceCents,
          closingBalanceCents: parsedData.closingBalanceCents,
          totalDebitsCents: parsedData.totalDebitsCents,
          totalCreditsCents: parsedData.totalCreditsCents,
          pageCount: parsedData.pageCount || 1,
          extractionMode: parsedData.extractionMode || 'NATIVE_TEXT',
          bankDetected: parsedData.bankDetected || dto.manualBankName,
          formatDetected: parsedData.formatDetected,
          parserVersion: parsedData.parserVersion || '2.0.0',
          metadata: {
            ...parsedData.metadata,
            validationIssues: validation.issues,
            validationAudit: validation.auditEvidence,
          },
          status: 'FAILED',
        });

        const exc = await this.bankingRepo.createExceptionItem({
          tenantId,
          entityType: 'STATEMENT',
          entityId: failedStatement.id,
          exceptionType: 'RECONCILIATION_EXCEPTION',
          severity: 'HIGH',
          reason: `Financial reconciliation validation failed: ${validation.failureSummary}`,
          evidence: [validation.auditEvidence, ...validation.issues],
        });

        await this.bankingRepo.updateBankStatementStatus(
          tenantId,
          failedStatement.id,
          'FAILED',
          validation.failureSummary || 'Financial checksum mismatch',
        );

        await this.auditService.recordEvent({
          tenantId,
          action: 'STATEMENT_RECONCILIATION_FAILED',
          entityType: 'STATEMENT',
          entityId: failedStatement.id,
          actorType: 'SYSTEM',
          actorId: userId,
          newState: {
            reason: validation.failureSummary,
            checksumDiscrepancyCents: validation.checksumDiscrepancyCents.toString(),
            exceptionId: exc.id,
          },
        });

        throw new ValidationError(
          `The totals in this statement do not match its opening and closing balance, so nothing was imported. Please check the file, or upload a CSV from your bank instead. [Exception ${exc.id}]`,
        );
      }

      // 3.5 Auto-provision Bank Account if missing.
      // A plain CSV often carries no bank name / account number, so detection
      // alone must not strand the statement with zero transactions: fall back
      // to the tenant's existing account, or create a default Main account.
      if (!bankAccount) {
        const targetBankName = dto.manualBankName || parsedData.bankName;
        const targetAcctLast4 = dto.manualAccountNumberLast4 || parsedData.accountNumberLast4;
        const targetAcctType = dto.manualAccountType || parsedData.accountType || 'CHECKING';
        const accounts = await this.listBankAccounts(tenantId);

        const isSampleUpload =
          isSampleStatement(dto.fileName, fileSha256) ||
          (parsedData.transactions.length > 0 &&
            parsedData.transactions.every((t) => /\bSAMPLE\b/i.test(t.description || '')));
        // Keep detected-bank matching first when the statement identifies one.
        // Last-4 alone is not proof: bank name must match too.
        if (targetBankName && targetAcctLast4 && !isSampleUpload) {
          bankAccount =
            accounts.find(
              (a) =>
                a.accountNumberLast4 === targetAcctLast4 &&
                a.institutionName.toLowerCase().includes(targetBankName.toLowerCase()),
            ) || null;
        }
        if (!bankAccount && isSampleUpload) {
          bankAccount = accounts.find((a) => a.accountName === 'Sample Bank Account') || null;
        }
        // Sole placeholder Main 0000 (auto-created, not a real bank) may be reused.
        if (
          !bankAccount &&
          !isSampleUpload &&
          accounts.length === 1 &&
          accounts[0]!.accountName === 'Main Bank Account' &&
          accounts[0]!.accountNumberLast4 === '0000'
        ) {
          bankAccount = accounts[0]!;
        }
        // Never silently attach an unidentified statement to a real account.
        if (
          !bankAccount &&
          !isSampleUpload &&
          accounts.length > 0 &&
          !(targetBankName && targetAcctLast4)
        ) {
          throw new ValidationError(
            'Choose which bank account this statement belongs to, then upload again. We will not guess and attach it to a real account.',
          );
        }

        if (!bankAccount) {
          const ledgerRes = await this.ledgerService.listAccounts(tenantId);
          const cashAccount = ledgerRes.find(
            (a) => a.accountCode === '1010' || a.subClassification === 'CASH',
          );
          // Without a ledger cash account there is nothing honest to link to,
          // so the statement keeps the NEEDS_REVIEW path below.
          if (cashAccount) {
            const baseCurrency = await this.ledgerService.getTenantBaseCurrency(tenantId);
            const bankNameLower = (targetBankName || '').toLowerCase();
            const isMalaysianBank = [
              'maybank',
              'cimb',
              'rhb',
              'public bank',
              'hong leong',
              'ambank',
              'islam',
            ].some((name) => bankNameLower.includes(name));
            const metadataCurrency = parsedData.metadata?.currency;
            const detectedCurrency =
              (typeof metadataCurrency === 'string' && /^[A-Za-z]{3}$/.test(metadataCurrency)
                ? metadataCurrency.toUpperCase()
                : undefined) ||
              (isMalaysianBank ? 'MYR' : undefined) ||
              baseCurrency ||
              'MYR';

            bankAccount = await this.createBankAccount(tenantId, userId, {
              ledgerAccountId: cashAccount.id,
              accountName: isSampleUpload
                ? 'Sample Bank Account'
                : targetBankName
                  ? `${targetBankName} Account`
                  : 'Main Bank Account',
              institutionName: isSampleUpload ? 'Sample Bank' : targetBankName || 'Main Bank',
              accountType: (['CHECKING', 'SAVINGS', 'CREDIT_CARD'].includes(targetAcctType)
                ? targetAcctType
                : 'CHECKING') as 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD',
              currency: detectedCurrency,
              accountNumberLast4:
                targetAcctLast4 && /^\d{4}$/.test(targetAcctLast4) ? targetAcctLast4 : '0000',
            });
          }
        }
      }

      // 4. Period Collision Detection
      if (bankAccount) {
        const existingByPeriod = await this.bankingRepo.findBankStatementByPeriod(
          tenantId,
          bankAccount.id,
          parsedData.startDate,
          parsedData.endDate,
        );
        if (
          existingByPeriod &&
          !(await this.bankingRepo.deleteFailedBankStatementWithoutTransactions(
            tenantId,
            existingByPeriod.id,
          ))
        ) {
          const exc = await this.bankingRepo.createExceptionItem({
            tenantId,
            entityType: 'STATEMENT',
            entityId: existingByPeriod.id,
            exceptionType: 'DUPLICATE_STATEMENT',
            severity: 'HIGH',
            reason: `Statement covering period ${parsedData.startDate} to ${parsedData.endDate} already exists for bank account ${bankAccount.accountName}`,
          });
          void exc;
          throw new ConflictError(
            `A statement for ${parsedData.startDate} to ${parsedData.endDate} was already uploaded for this account. Check Statement History below.`,
          );
        }
      }

      // 5. Create Bank Statement in PROCESSING state (or NEEDS_REVIEW if no bank account)
      const statementStatus = bankAccount ? 'PROCESSING' : 'NEEDS_REVIEW';
      const statement = await this.bankingRepo.createBankStatement({
        tenantId,
        bankAccountId: bankAccount?.id || null,
        fileName: dto.fileName,
        fileSha256,
        mimeType: dto.mimeType,
        statementStartDate: parsedData.startDate,
        statementEndDate: parsedData.endDate,
        openingBalanceCents: parsedData.openingBalanceCents,
        closingBalanceCents: parsedData.closingBalanceCents,
        totalDebitsCents: parsedData.totalDebitsCents,
        totalCreditsCents: parsedData.totalCreditsCents,
        pageCount: parsedData.pageCount || 1,
        extractionMode:
          parsedData.extractionMode || (dto.mimeType === 'text/csv' ? 'CSV' : 'NATIVE_TEXT'),
        bankDetected: parsedData.bankDetected || dto.manualBankName,
        formatDetected: parsedData.formatDetected,
        parserVersion: parsedData.parserVersion || '2.0.0',
        metadata: {
          ...parsedData.metadata,
          isSample:
            isSampleStatement(dto.fileName, fileSha256) ||
            (parsedData.transactions.length > 0 &&
              parsedData.transactions.every((t) => /\bSAMPLE\b/i.test(t.description || ''))),
          validation: validation.auditEvidence,
          balanceProof: {
            status:
              parsedData.openingBalanceCents === 0n && parsedData.closingBalanceCents === 0n
                ? 'UNKNOWN'
                : validation.checksumMatches && validation.runningBalanceContinuous
                  ? 'MATCH'
                  : 'MISMATCH',
            discrepancyCents: validation.checksumDiscrepancyCents.toString(),
          },
        },
        status: statementStatus,
      });

      if (!bankAccount) {
        await this.bankingRepo.createExceptionItem({
          tenantId,
          entityType: 'STATEMENT',
          entityId: statement.id,
          exceptionType: 'UNASSIGNED_STATEMENT',
          severity: 'HIGH',
          // Honest words (round 4): no assign tap exists.
          reason: NEEDS_BANK_ACCOUNT_MESSAGE,
        });
        // Round 3: zero rows were added, so this is not Done.
        // Fail actionable with the honest path (no assign tap
        // exists): delete this copy, choose the account, re-upload.
        // The NEEDS_REVIEW record + exception above stay visible.
        throw new NeedsBankAccountStatementError();
      }

      // Archive raw document to Object Storage (Neon S3). In the queue flow
      // the original upload object is already stored, so keep that single
      // copy instead of re-uploading the same buffer.
      if (this.storage && !options?.storedObjectKey) {
        const ext = dto.mimeType === 'text/csv' ? 'csv' : 'pdf';
        const storageKey = `${tenantId}/statements/${fileSha256}.${ext}`;
        const fileBuffer = Buffer.isBuffer(dto.content)
          ? dto.content
          : dto.mimeType === 'text/csv'
            ? Buffer.from(dto.content, 'utf-8')
            : Buffer.from(dto.content, 'base64');

        await this.storage
          .putObject(storageKey, fileBuffer, {
            contentType: dto.mimeType,
            metadata: {
              tenantId,
              fileName: dto.fileName,
              statementId: statement.id,
              bankAccountId: bankAccount.id,
            },
          })
          .catch((err: Error) => {
            this.auditService
              .recordEvent({
                tenantId,
                action: 'STORAGE_ARCHIVE_FAILED',
                entityType: 'STATEMENT',
                entityId: statement.id,
                actorType: 'SYSTEM',
                actorId: userId,
                newState: { error: err.message, storageKey },
              })
              .catch(() => {});
          });
      }

      await this.auditService.recordEvent({
        tenantId,
        action: 'STATEMENT_UPLOADED',
        entityType: 'STATEMENT',
        entityId: statement.id,
        actorType: 'USER',
        actorId: userId,
        newState: {
          fileName: statement.fileName,
          fileSha256,
          lineCount: parsedData.transactions.length,
        },
      });

      // 6. Process Transactions & Duplicate Line Detection
      const activeBankAccount = bankAccount;
      const validLinesToPersist: Array<CreateBankTransactionInput> = [];
      const generatedExceptions: ExceptionItemEntity[] = [];
      const seenHashesInBatch = new Set<string>();

      const computedHashes: string[] = [];
      for (let idx = 0; idx < parsedData.transactions.length; idx++) {
        if (idx % 500 === 0 && idx > 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const line = parsedData.transactions[idx]!;
        // Footer totals glued to a memo are cut before hashing, so
        // search and duplicate checks see the real row only.
        line.description = stripStatementSummarySuffix(line.description);
        computedHashes.push(
          computeTransactionHash(
            tenantId,
            activeBankAccount.id,
            line.date,
            line.amountCents,
            line.description,
            line.sourceSequence,
          ),
        );
      }

      const existingTxMap = this.bankingRepo.findBankTransactionsByHashes
        ? await this.bankingRepo.findBankTransactionsByHashes(
            tenantId,
            activeBankAccount.id,
            computedHashes,
          )
        : new Map<string, BankTransactionEntity>();

      const duplicateRows: Array<{
        line: (typeof parsedData.transactions)[number];
        txHash: string;
        existingTxId?: string;
        sourceRowIndex: number;
      }> = [];

      for (let idx = 0; idx < parsedData.transactions.length; idx++) {
        if (idx % 500 === 0 && idx > 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const line = parsedData.transactions[idx]!;
        if (!line.description && isStatementSummaryLine(line.rawPrimaryText || '')) {
          continue;
        }
        const sourceSequence = line.sourceSequence !== undefined ? line.sourceSequence : idx + 1;
        const pageNumber = line.pageNumber !== undefined ? line.pageNumber : 1;
        const txHash = computedHashes[idx]!;

        const existingTx =
          existingTxMap.get(txHash) ??
          (!this.bankingRepo.findBankTransactionsByHashes
            ? await this.bankingRepo.findBankTransactionByHash(tenantId, bankAccount.id, txHash)
            : null);

        if (existingTx || seenHashesInBatch.has(txHash)) {
          duplicateRows.push({
            line,
            txHash,
            existingTxId: existingTx?.id,
            sourceRowIndex: line.sourceRowIndex ?? idx,
          });
          continue;
        }
        seenHashesInBatch.add(txHash);

        validLinesToPersist.push({
          tenantId,
          bankStatementId: statement.id,
          bankAccountId: bankAccount.id,
          pageNumber,
          sourceSequence,
          sourceRowIndex: line.sourceRowIndex ?? idx,
          transactionDate: line.date,
          valueDate: line.valueDate,
          direction: line.direction || (line.amountCents < 0n ? 'DEBIT' : 'CREDIT'),
          amountCents: line.amountCents,
          signedAmountCents: line.amountCents,
          runningBalanceCents: line.runningBalanceCents,
          rawDescription: line.description,
          rawPrimaryText: line.rawPrimaryText || line.description,
          rawContinuationText: line.rawContinuationText,
          rawReferenceText: line.rawReferenceText,
          bankReference: line.bankReference,
          counterpartyAccount: line.counterpartyAccount,
          normalizedPayee: undefined,
          referenceNumber: line.referenceNumber,
          extractionMethod:
            line.extractionMethod || (dto.mimeType === 'text/csv' ? 'CSV' : 'NATIVE_LAYOUT'),
          extractionConfidence: line.extractionConfidence ?? 1.0,
          riskLevel: line.riskLevel || 'LOW',
          sourceEvidence: line.sourceEvidence,
          transactionHash: txHash,
        });
      }

      // Statement totals must match the rows actually saved: duplicate
      // lines skipped above must not be counted twice in the totals.
      if (duplicateRows.length > 0 && this.bankingRepo.updateBankStatementTotals) {
        let savedCredits = 0n;
        let savedDebits = 0n;
        for (const line of validLinesToPersist) {
          if (line.amountCents >= 0n) {
            savedCredits += line.amountCents;
          } else {
            savedDebits += -line.amountCents;
          }
        }
        const updatedStatement = await this.bankingRepo.updateBankStatementTotals(
          tenantId,
          statement.id,
          savedDebits,
          savedCredits,
          statement.openingBalanceCents + savedCredits - savedDebits,
        );
        statement.totalDebitsCents = updatedStatement.totalDebitsCents;
        statement.totalCreditsCents = updatedStatement.totalCreditsCents;
        statement.closingBalanceCents = updatedStatement.closingBalanceCents;
      }

      // Persist in batches so a 10k-row file never holds one giant insert.
      const persistedTransactions: BankTransactionEntity[] = [];
      for (let i = 0; i < validLinesToPersist.length; i += 500) {
        const chunk = validLinesToPersist.slice(i, i + 500);
        persistedTransactions.push(...(await this.bankingRepo.createBankTransactions(chunk)));
        await new Promise((resolve) => setImmediate(resolve));
      }

      // Duplicate warnings link to the real saved row (never a phantom
      // statement-level $0 review item), and counts match saved rows.
      if (duplicateRows.length > 0) {
        const byHash = new Map(persistedTransactions.map((t) => [t.transactionHash, t]));
        const dupInputs: CreateExceptionInput[] = [];
        for (const dup of duplicateRows) {
          const originalId = dup.existingTxId || byHash.get(dup.txHash)?.id;
          if (!originalId) {
            continue;
          }
          dupInputs.push({
            tenantId,
            entityType: 'BANK_TRANSACTION',
            entityId: originalId,
            exceptionType: 'DUPLICATE_TRANSACTION',
            severity: 'MEDIUM',
            reason: `Duplicate row skipped: '${dup.line.description}' on ${dup.line.date}. The first copy is kept; this copy was not saved again.`,
            evidence: [{ transactionHash: dup.txHash, existingTxId: originalId }],
          });
        }
        if (dupInputs.length > 0) {
          const created = this.bankingRepo.createExceptionItems
            ? await this.bankingRepo.createExceptionItems(dupInputs)
            : await Promise.all(dupInputs.map((i) => this.bankingRepo.createExceptionItem(i)));
          generatedExceptions.push(...created);
        }
        const meta = { ...((statement.metadata || {}) as Record<string, unknown>) };
        const skipped = Array.isArray(meta.skippedRows) ? [...(meta.skippedRows as unknown[])] : [];
        for (const dup of duplicateRows) {
          skipped.push({
            row: dup.sourceRowIndex + 2,
            reason: 'duplicate row — first copy kept, this copy skipped',
          });
        }
        meta.keptRowCount = persistedTransactions.length;
        meta.skippedRows = skipped;
        meta.skippedRowCount = skipped.length;
        statement.metadata = meta;
        if (this.bankingRepo.updateBankStatementMetadata) {
          await this.bankingRepo.updateBankStatementMetadata(tenantId, statement.id, meta);
        }
      }

      // 7. Load Tenant Knowledge Base for AI Evaluation
      const allBankAccounts = await this.bankingRepo.listBankAccounts(tenantId);
      const counterparties = await this.counterpartyRepo.list(tenantId);
      const openInvoices = await this.invoiceRepo.listInvoices(tenantId);
      const accounts = await this.ledgerService.listAccounts(tenantId);

      const isLightweight = options?.lightweightResult === true;
      const BATCH_SIZE = 250;
      const totalTxCount = persistedTransactions.length;
      const totalBatches = Math.max(1, Math.ceil(totalTxCount / BATCH_SIZE));
      let totalProposalsCount = 0;
      let totalExceptionsCount = 0;

      const generatedProposals: ProposalEntity[] = [];
      const txCurrency = bankAccount.currency || 'MYR';

      try {
        for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
          const startIdx = batchIdx * BATCH_SIZE;
          const endIdx = Math.min(startIdx + BATCH_SIZE, totalTxCount);
          const chunkTx = persistedTransactions.slice(startIdx, endIdx);

          if (chunkTx.length === 0) {
            break;
          }

          logMemoryDiagnostics(this.logger, {
            stage: 'AI_BATCH_START',
            jobId: options?.jobId,
            batchIndex: batchIdx,
            totalBatches,
            pageCount: parsedData.pageCount,
          });

          const percent = Math.min(93, 75 + Math.round((endIdx / totalTxCount) * 18));
          await options?.onProgress?.({
            stage: 'CATEGORIZING',
            percent,
            message: `Categorizing payees and generating proposals (${endIdx.toLocaleString()} / ${totalTxCount.toLocaleString()})...`,
            step: 3,
          });

          const chunkEvalResults: AiClassificationResult[] = [];
          const chunkProposalInputs: CreateProposalInput[] = [];

          for (let i = 0; i < chunkTx.length; i++) {
            const tx = chunkTx[i]!;
            const evalResult = await this.aiAccountant.evaluateTransaction(
              tenantId,
              tx,
              {
                bankAccount,
                otherBankAccounts: allBankAccounts,
                counterparties,
                openInvoices: openInvoices.filter(
                  (inv) => inv.status === 'POSTED' || inv.status === 'PARTIALLY_PAID',
                ),
                accounts,
              },
              options,
            );
            chunkEvalResults.push(evalResult);

            const absAmount = tx.amountCents >= 0n ? tx.amountCents : -tx.amountCents;
            chunkProposalInputs.push({
              tenantId,
              bankTransactionId: tx.id,
              invoiceId: evalResult.suggestedInvoiceId,
              counterpartyId: evalResult.suggestedCounterpartyId,
              proposalType: evalResult.proposalType,
              debitAccountId: evalResult.suggestedDebitAccountId,
              creditAccountId: evalResult.suggestedCreditAccountId,
              amountCents: absAmount,
              confidenceScore: evalResult.confidenceScore,
              evidence: evalResult.evidence,
              rationale: evalResult.rationale,
              autoPostEligible: evalResult.autoPostEligible,
            });
          }

          logMemoryDiagnostics(this.logger, {
            stage: 'AI_BATCH_COMPLETE',
            jobId: options?.jobId,
            batchIndex: batchIdx,
            totalBatches,
            pageCount: parsedData.pageCount,
          });

          // Batch insert proposals for this chunk
          let chunkCreatedProposals: ProposalEntity[] = [];
          if (chunkProposalInputs.length > 0) {
            if (this.bankingRepo.createProposals) {
              chunkCreatedProposals = await this.bankingRepo.createProposals(chunkProposalInputs);
            } else {
              for (const input of chunkProposalInputs) {
                chunkCreatedProposals.push(await this.bankingRepo.createProposal(input));
              }
            }
          }

          totalProposalsCount += chunkCreatedProposals.length;

          // Deterministic gate & exceptions for this chunk
          const chunkProposedTxIds: string[] = [];
          const chunkExceptionInputs: CreateExceptionInput[] = [];

          for (let i = 0; i < chunkCreatedProposals.length; i++) {
            const proposal = chunkCreatedProposals[i]!;
            const tx = chunkTx[i]!;
            const evalResult = chunkEvalResults[i]!;

            // Safe AI: upload never records a row by itself, however
            // sure the guess is. Every row waits for the user's OK
            // (PR46 retest: 2 rows were Done again after clear-all +
            // re-upload because this gate auto-posted them).
            chunkProposedTxIds.push(tx.id);
            const excType = evalResult.isAmbiguous
              ? 'AMBIGUOUS_TRANSACTION'
              : evalResult.proposalType === 'INVOICE_MATCH'
                ? 'UNMATCHED_PAYMENT'
                : 'EXTRACTION_UNCERTAIN';

            chunkExceptionInputs.push({
              tenantId,
              entityType: 'PROPOSAL',
              entityId: proposal.id,
              exceptionType: excType,
              severity: evalResult.confidenceScore < 0.6 ? 'HIGH' : 'MEDIUM',
              reason: `${evalResult.rationale} (Confidence: ${Math.round(evalResult.confidenceScore * 100)}%)`,
              evidence: [
                ...evalResult.evidence,
                {
                  source: 'TRANSACTION_CONTEXT',
                  rawMemo: tx.rawDescription,
                  pageNumber: tx.pageNumber,
                  sourceSequence: tx.sourceSequence,
                  reason: `Transaction amount: ${tx.amountCents.toString()}, currency: ${txCurrency}`,
                  amountCents: tx.amountCents.toString(),
                  signedAmountCents: tx.signedAmountCents.toString(),
                  currency: txCurrency,
                  transactionDate: tx.transactionDate,
                  bankAccountId: bankAccount.id,
                },
              ],
              proposedResolution: {
                proposalId: proposal.id,
                amountCents: tx.amountCents.toString(),
                signedAmountCents: tx.signedAmountCents.toString(),
                currency: txCurrency,
                transactionDate: tx.transactionDate,
                suggestedDebitAccountId: evalResult.suggestedDebitAccountId,
                suggestedCreditAccountId: evalResult.suggestedCreditAccountId,
              },
            });

            if (!isLightweight) {
              generatedProposals.push(proposal);
            }
          }

          // Batch update transaction status to PROPOSED
          if (chunkProposedTxIds.length > 0) {
            if (this.bankingRepo.updateTransactionStatuses) {
              await this.bankingRepo.updateTransactionStatuses(
                tenantId,
                chunkProposedTxIds,
                'PROPOSED',
              );
            } else {
              for (const txId of chunkProposedTxIds) {
                await this.bankingRepo.updateTransactionStatus(tenantId, txId, 'PROPOSED');
              }
            }
          }

          // Batch persist exception items
          if (chunkExceptionInputs.length > 0) {
            totalExceptionsCount += chunkExceptionInputs.length;
            if (this.bankingRepo.createExceptionItems) {
              const createdExceptions =
                await this.bankingRepo.createExceptionItems(chunkExceptionInputs);
              if (!isLightweight) {
                generatedExceptions.push(...createdExceptions);
              }
            } else {
              for (const excInput of chunkExceptionInputs) {
                const exc = await this.bankingRepo.createExceptionItem(excInput);
                if (!isLightweight) {
                  generatedExceptions.push(exc);
                }
              }
            }
          }

          logMemoryDiagnostics(this.logger, {
            stage: 'BATCH_DB_PERSISTED',
            jobId: options?.jobId,
            batchIndex: batchIdx,
            totalBatches,
            pageCount: parsedData.pageCount,
          });

          // Yield event loop between chunks so BullMQ lock renewal timer can run
          await new Promise((resolve) => setImmediate(resolve));
        }
      } catch (aiErr) {
        if (isStoppedByUserError(aiErr)) {
          // Statement stays PROCESSING with saved rows; Retry resumes.
          throw aiErr;
        }
        // AI Failure / Timeout Recovery
        const errorMsg = aiErr instanceof Error ? aiErr.message : 'AI Processing Error';
        const isTimeout = errorMsg.includes('timed out');
        const excType = isTimeout ? 'AI_TIMEOUT' : 'AI_FAILURE';

        const exc = await this.bankingRepo.createExceptionItem({
          tenantId,
          entityType: 'STATEMENT',
          entityId: statement.id,
          exceptionType: excType,
          severity: 'HIGH',
          reason: `AI Accountant pipeline failed: ${errorMsg}`,
        });
        generatedExceptions.push(exc);

        await this.bankingRepo.updateBankStatementStatus(
          tenantId,
          statement.id,
          'FAILED',
          errorMsg,
        );

        void exc;
        throw new UnprocessableEntityError(
          'We could not finish sorting this statement. Please try uploading it again.',
        );
      }

      // 10. Update Statement status
      await options?.onProgress?.({
        stage: 'RECONCILING',
        percent: 95,
        message: 'Preparing statement for your review...',
        step: 4,
      });

      let refreshedTransactions: BankTransactionEntity[] = [];
      let finalStatus: BankStatementStatus = 'PARSED';

      if (!isLightweight) {
        refreshedTransactions = await this.bankingRepo.listTransactionsByStatementId(
          tenantId,
          statement.id,
        );
        const allReconciled =
          refreshedTransactions.length > 0 &&
          refreshedTransactions.every((t) => t.status === 'RECONCILED');
        finalStatus = allReconciled ? 'RECONCILED' : 'PARSED';
      }

      const updatedStatement = await this.bankingRepo.updateBankStatementStatus(
        tenantId,
        statement.id,
        finalStatus,
      );

      await this.auditService.recordEvent({
        tenantId,
        action: 'STATEMENT_PARSED',
        entityType: 'STATEMENT',
        entityId: statement.id,
        actorType: 'SYSTEM',
        actorId: 'AI_ACCOUNTANT',
        newState: {
          status: finalStatus,
          proposalsCount: totalProposalsCount,
          exceptionsCount: totalExceptionsCount,
        },
      });

      logMemoryDiagnostics(this.logger, {
        stage: 'STATEMENT_COMPLETE',
        jobId: options?.jobId,
        pageCount: parsedData.pageCount,
      });

      return {
        statement: updatedStatement,
        transactions: refreshedTransactions,
        proposals: generatedProposals,
        exceptions: generatedExceptions,
        lineCount: persistedTransactions.length,
        proposalsCount: totalProposalsCount,
        exceptionsCount: totalExceptionsCount,
      };
    } finally {
      this.processingLocks.delete(lockKey);
    }
  }

  /**
   * Safe retry checkpoint: a statement whose rows were already saved but
   * whose classification failed (or the worker died) resumes from the saved
   * rows instead of dying as its own duplicate. Rows/proposals/exceptions
   * that already exist are reused, so re-running is idempotent.
   */
  private async resumeStatementProcessing(
    tenantId: string,
    userId: string,
    statement: BankStatementEntity,
    options?: {
      simulateAiTimeout?: boolean;
      simulateAiFailure?: boolean;
      onProgress?: (progress: {
        stage: string;
        percent: number;
        message: string;
        step: number;
        rowsSoFar?: number;
      }) => Promise<void> | void;
    },
  ): Promise<{
    statement: BankStatementEntity;
    transactions: BankTransactionEntity[];
    proposals: ProposalEntity[];
    exceptions: ExceptionItemEntity[];
    lineCount: number;
    proposalsCount: number;
    exceptionsCount: number;
  }> {
    if (!statement.bankAccountId) {
      throw new NeedsBankAccountStatementError();
    }
    const bankAccount = await this.bankingRepo.findBankAccountById(
      tenantId,
      statement.bankAccountId,
    );
    const transactions = await this.bankingRepo.listTransactionsByStatementId(
      tenantId,
      statement.id,
    );
    const allBankAccounts = await this.bankingRepo.listBankAccounts(tenantId);
    const counterparties = await this.counterpartyRepo.list(tenantId);
    const openInvoices = await this.invoiceRepo.listInvoices(tenantId);
    const accounts = await this.ledgerService.listAccounts(tenantId);
    const openExceptions = await this.bankingRepo.listExceptionItems(tenantId, {
      status: 'OPEN',
      limit: 10000,
    });
    const exceptionProposalIds = new Set(
      openExceptions.filter((e) => e.entityType === 'PROPOSAL').map((e) => e.entityId),
    );

    await this.bankingRepo.updateBankStatementStatus(tenantId, statement.id, 'PROCESSING');
    const proposals: ProposalEntity[] = [];
    const exceptions: ExceptionItemEntity[] = [];
    const txCurrency = bankAccount?.currency || 'MYR';

    let resumedRows = 0;
    for (const tx of transactions) {
      resumedRows++;
      if (resumedRows % 250 === 0) {
        await options?.onProgress?.({
          stage: 'CATEGORIZING',
          percent: 75 + Math.round((resumedRows / Math.max(1, transactions.length)) * 18),
          message: `Resuming from saved rows (${resumedRows.toLocaleString()} / ${transactions.length.toLocaleString()})...`,
          step: 3,
          rowsSoFar: resumedRows,
        });
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (tx.status === 'RECONCILED' || tx.status === 'EXCLUDED') {
        continue;
      }
      let proposal = await this.bankingRepo.findProposalByTransactionId(tenantId, tx.id);
      let evalResult: AiClassificationResult | undefined;
      if (!proposal) {
        evalResult = await this.aiAccountant.evaluateTransaction(
          tenantId,
          tx,
          {
            bankAccount: bankAccount!,
            otherBankAccounts: allBankAccounts,
            counterparties,
            openInvoices: openInvoices.filter(
              (i) => i.status === 'POSTED' || i.status === 'PARTIALLY_PAID',
            ),
            accounts,
          },
          options,
        );
        const absAmount = tx.amountCents >= 0n ? tx.amountCents : -tx.amountCents;
        proposal = await this.bankingRepo.createProposal({
          tenantId,
          bankTransactionId: tx.id,
          invoiceId: evalResult.suggestedInvoiceId,
          counterpartyId: evalResult.suggestedCounterpartyId,
          proposalType: evalResult.proposalType,
          debitAccountId: evalResult.suggestedDebitAccountId,
          creditAccountId: evalResult.suggestedCreditAccountId,
          amountCents: absAmount,
          confidenceScore: evalResult.confidenceScore,
          evidence: evalResult.evidence,
          rationale: evalResult.rationale,
          autoPostEligible: evalResult.autoPostEligible,
        });
      }
      proposals.push(proposal);
      if (proposal.status === 'PROPOSED') {
        if (tx.status !== 'PROPOSED') {
          await this.bankingRepo.updateTransactionStatus(tenantId, tx.id, 'PROPOSED');
        }
        if (!exceptionProposalIds.has(proposal.id)) {
          const exc = await this.bankingRepo.createExceptionItem({
            tenantId,
            entityType: 'PROPOSAL',
            entityId: proposal.id,
            exceptionType: evalResult?.isAmbiguous
              ? 'AMBIGUOUS_TRANSACTION'
              : 'EXTRACTION_UNCERTAIN',
            severity: proposal.confidenceScore < 0.6 ? 'HIGH' : 'MEDIUM',
            reason: `${proposal.rationale} (Confidence: ${Math.round(proposal.confidenceScore * 100)}%)`,
            evidence: [
              {
                source: 'TRANSACTION_CONTEXT',
                rawMemo: tx.rawDescription,
                amountCents: tx.amountCents.toString(),
                signedAmountCents: tx.signedAmountCents.toString(),
                currency: txCurrency,
                transactionDate: tx.transactionDate,
                bankAccountId: statement.bankAccountId,
              },
            ],
            proposedResolution: {
              proposalId: proposal.id,
              amountCents: tx.amountCents.toString(),
              signedAmountCents: tx.signedAmountCents.toString(),
              currency: txCurrency,
              transactionDate: tx.transactionDate,
              suggestedDebitAccountId: proposal.debitAccountId,
              suggestedCreditAccountId: proposal.creditAccountId,
            },
          });
          exceptions.push(exc);
          exceptionProposalIds.add(proposal.id);
        }
      }
    }

    const updated = await this.bankingRepo.updateBankStatementStatus(
      tenantId,
      statement.id,
      'PARSED',
    );
    await this.auditService.recordEvent({
      tenantId,
      action: 'STATEMENT_PROCESSING_RESUMED',
      entityType: 'STATEMENT',
      entityId: statement.id,
      actorType: 'USER',
      actorId: userId,
      newState: { status: 'PARSED', lineCount: transactions.length },
    });
    return {
      statement: updated,
      transactions,
      proposals,
      exceptions,
      lineCount: transactions.length,
      proposalsCount: proposals.length,
      exceptionsCount: exceptions.length,
    };
  }

  // --- Deterministic 6-Stage Gate & Posting ---
  private async executeDeterministicGateAndPost(
    tenantId: string,
    userId: string,
    proposal: ProposalEntity,
    transaction: BankTransactionEntity,
  ): Promise<void> {
    this.requirePostingEnabled();
    // Stage 1: Active Accounts Validation in COA
    const debitAcc = await this.ledgerService.getAccountById(tenantId, proposal.debitAccountId);
    const creditAcc = await this.ledgerService.getAccountById(tenantId, proposal.creditAccountId);
    if (!debitAcc || !creditAcc || !debitAcc.isActive || !creditAcc.isActive) {
      throw new UnprocessableEntityError(
        'Gate Failed: Debit or Credit account is inactive or not found',
      );
    }

    // Stage 2: Accounting Period Verification
    const period = await this.ledgerService.getPeriodByDate(tenantId, transaction.transactionDate);
    if (!period || period.status !== 'OPEN') {
      throw new UnprocessableEntityError('Gate Failed: Accounting period is closed or missing');
    }

    // Stage 3: Double-Entry Math Invariant Check
    if (proposal.amountCents <= 0n) {
      throw new UnprocessableEntityError('Gate Failed: Proposal amount must be positive');
    }

    // Stage 4: Post to Authoritative General Ledger
    const evidenceList = (
      Array.isArray(proposal.evidence) ? proposal.evidence : []
    ) as AiDecisionEvidence[];
    const gatewayEvidence = evidenceList.find((e) => e.source === 'PAYMENT_GATEWAY_NET_PAYOUT');
    const batchEvidence = evidenceList.find((e) => e.source === 'BATCH_INVOICE_SETTLEMENT');

    let journalLines: Array<{
      accountId: string;
      debitCents: bigint;
      creditCents: bigint;
      memo: string;
    }>;

    if (gatewayEvidence && gatewayEvidence.feeCents && gatewayEvidence.grossAmountCents) {
      const feeCents = BigInt(gatewayEvidence.feeCents);
      const grossAmountCents = BigInt(gatewayEvidence.grossAmountCents);

      let feeAccountId = gatewayEvidence.feeAccountId;
      if (!feeAccountId) {
        const feeAccount = await this.ledgerService.ensureAccount(
          tenantId,
          '6030',
          'Bank Charges & Payment Processing Fees',
          'EXPENSE',
          'EXPENSE',
        );
        feeAccountId = feeAccount.id;
      }
      const feeAccount = await this.ledgerService.getAccountById(tenantId, feeAccountId);
      const feeAccName = feeAccount?.name || 'Payment Processing Fees';

      // Deterministic 3-Line Double Entry:
      // Line 1: Debit Operating Cash (Net Received)
      // Line 2: Debit Merchant Processing Fees (Expense)
      // Line 3: Credit Accounts Receivable (Gross Invoice Total)
      journalLines = [
        {
          accountId: proposal.debitAccountId,
          debitCents: proposal.amountCents,
          creditCents: 0n,
          memo: `Debit Cash: ${debitAcc.name}`,
        },
        {
          accountId: feeAccountId,
          debitCents: feeCents,
          creditCents: 0n,
          memo: `Debit Fee: ${feeAccName}`,
        },
        {
          accountId: proposal.creditAccountId,
          debitCents: 0n,
          creditCents: grossAmountCents,
          memo: `Credit AR: ${creditAcc.name}`,
        },
      ];
    } else {
      journalLines = [
        {
          accountId: proposal.debitAccountId,
          debitCents: proposal.amountCents,
          creditCents: 0n,
          memo: `Debit: ${debitAcc.name}`,
        },
        {
          accountId: proposal.creditAccountId,
          debitCents: 0n,
          creditCents: proposal.amountCents,
          memo: `Credit: ${creditAcc.name}`,
        },
      ];
    }

    const entry = await this.ledgerService.postJournalEntry(tenantId, userId, {
      entryDate: transaction.transactionDate,
      description: `Reconciliation: ${transaction.rawDescription} (Ref: ${transaction.referenceNumber || 'N/A'})`,
      sourceType: 'BANK_RECONCILIATION',
      sourceId: transaction.id,
      lines: journalLines,
    });

    // Stage 5: If Invoice Matched, settle invoice amount due
    if (
      batchEvidence &&
      batchEvidence.batchAllocations &&
      batchEvidence.batchAllocations.length > 0
    ) {
      for (const alloc of batchEvidence.batchAllocations) {
        const inv = await this.invoiceRepo.findInvoiceById(tenantId, alloc.invoiceId);
        if (inv) {
          const allocCents = BigInt(alloc.allocatedCents);
          const newDue = inv.amountDueCents > allocCents ? inv.amountDueCents - allocCents : 0n;
          await this.invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, newDue);
          await this.invoiceRepo.updateInvoiceStatus(
            tenantId,
            inv.id,
            newDue === 0n ? 'PAID' : 'PARTIALLY_PAID',
          );
        }
      }
    } else if (proposal.invoiceId) {
      const inv = await this.invoiceRepo.findInvoiceById(tenantId, proposal.invoiceId);
      if (inv) {
        const effectiveSettledCents =
          gatewayEvidence && gatewayEvidence.grossAmountCents
            ? BigInt(gatewayEvidence.grossAmountCents)
            : proposal.amountCents;

        const newDue =
          inv.amountDueCents > effectiveSettledCents
            ? inv.amountDueCents - effectiveSettledCents
            : 0n;
        await this.invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, newDue);
        await this.invoiceRepo.updateInvoiceStatus(
          tenantId,
          inv.id,
          newDue === 0n ? 'PAID' : 'PARTIALLY_PAID',
        );
      }
    }

    // Stage 6: Mark Reconciled Proof Record
    await this.bankingRepo.createReconciledTransaction({
      tenantId,
      bankTransactionId: transaction.id,
      journalEntryId: entry.id,
      reconciliationMethod: 'AUTO_HIGH_CONFIDENCE',
      confidenceScore: proposal.confidenceScore,
      reconciledByUserId: userId,
    });

    await this.bankingRepo.updateTransactionStatus(tenantId, transaction.id, 'RECONCILED');
    // Save approved category on the row so All rows shows what was
    // picked, not the old AI suggestion.
    const isOutflowRow = transaction.direction === 'DEBIT' || transaction.signedAmountCents < 0n;
    const categoryAcc = isOutflowRow ? debitAcc : creditAcc;
    if (categoryAcc && this.bankingRepo.updateTransactionCategories) {
      await this.bankingRepo.updateTransactionCategories(tenantId, [
        {
          id: transaction.id,
          categorySuggestion: `${categoryAcc.accountCode} - ${categoryAcc.name}`,
        },
      ]);
    }
    await this.bankingRepo.updateProposalStatus(tenantId, proposal.id, 'APPROVED', {
      postedJournalEntryId: entry.id,
      userId,
    });
  }

  // --- Human Approval & Correction Actions ---
  async approveProposal(
    tenantId: string,
    userId: string,
    proposalId: string,
  ): Promise<ProposalEntity> {
    this.requirePostingEnabled();
    const proposal = await this.bankingRepo.findProposalById(tenantId, proposalId);
    if (!proposal) {
      throw new NotFoundError('Proposal', proposalId);
    }
    if (proposal.status !== 'PROPOSED') {
      throw new UnprocessableEntityError(`Cannot approve proposal in status '${proposal.status}'`);
    }

    const tx = await this.bankingRepo.findBankTransactionById(tenantId, proposal.bankTransactionId);
    if (!tx) {
      throw new NotFoundError('Bank Transaction', proposal.bankTransactionId);
    }

    // 6-Stage Gate Execution
    await this.executeDeterministicGateAndPost(tenantId, userId, proposal, tx);

    await this.auditService.recordEvent({
      tenantId,
      action: 'PROPOSAL_APPROVED',
      entityType: 'PROPOSAL',
      entityId: proposal.id,
      actorType: 'USER',
      actorId: userId,
      newState: {
        status: 'APPROVED',
        reconciledTransactionId: tx.id,
      },
    });

    return (await this.bankingRepo.findProposalById(tenantId, proposal.id))!;
  }

  async correctAndApproveProposal(
    tenantId: string,
    userId: string,
    proposalId: string,
    rawDto: CorrectProposalInput,
  ): Promise<ProposalEntity> {
    this.requirePostingEnabled();
    const parseResult = correctProposalSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Correction validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const proposal = await this.bankingRepo.findProposalById(tenantId, proposalId);
    if (!proposal) {
      throw new NotFoundError('Proposal', proposalId);
    }
    if (proposal.status !== 'PROPOSED') {
      throw new UnprocessableEntityError(`Cannot correct proposal in status '${proposal.status}'`);
    }

    const tx = await this.bankingRepo.findBankTransactionById(tenantId, proposal.bankTransactionId);
    if (!tx) {
      throw new NotFoundError('Bank Transaction', proposal.bankTransactionId);
    }

    // Apply human corrections
    const updated = await this.bankingRepo.updateProposalStatus(tenantId, proposalId, 'MODIFIED', {
      modifications: {
        debitAccountId: dto.debitAccountId,
        creditAccountId: dto.creditAccountId,
      },
    });

    // Post to ledger with updated accounts
    await this.executeDeterministicGateAndPost(tenantId, userId, updated, tx);

    await this.auditService.recordEvent({
      tenantId,
      action: 'PROPOSAL_CORRECTED',
      entityType: 'PROPOSAL',
      entityId: proposal.id,
      actorType: 'USER',
      actorId: userId,
      previousState: {
        debitAccountId: proposal.debitAccountId,
        creditAccountId: proposal.creditAccountId,
      },
      newState: {
        debitAccountId: updated.debitAccountId,
        creditAccountId: updated.creditAccountId,
        notes: dto.notes,
      },
    });

    return (await this.bankingRepo.findProposalById(tenantId, proposal.id))!;
  }

  async rejectProposal(
    tenantId: string,
    userId: string,
    proposalId: string,
    rawDto: RejectProposalInput,
  ): Promise<ProposalEntity> {
    const parseResult = rejectProposalSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Rejection validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const proposal = await this.bankingRepo.findProposalById(tenantId, proposalId);
    if (!proposal) {
      throw new NotFoundError('Proposal', proposalId);
    }
    if (proposal.status !== 'PROPOSED') {
      throw new UnprocessableEntityError(`Cannot reject proposal in status '${proposal.status}'`);
    }

    const rejected = await this.bankingRepo.updateProposalStatus(tenantId, proposalId, 'REJECTED', {
      userId,
    });
    await this.bankingRepo.updateTransactionStatus(
      tenantId,
      proposal.bankTransactionId,
      'EXCLUDED',
    );

    await this.auditService.recordEvent({
      tenantId,
      action: 'PROPOSAL_REJECTED',
      entityType: 'PROPOSAL',
      entityId: proposal.id,
      actorType: 'USER',
      actorId: userId,
      newState: { status: 'REJECTED', reason: dto.reason },
    });

    return rejected;
  }

  // --- Failure Recovery & Retries ---
  async retryStatementProcessing(
    tenantId: string,
    _userId: string,
    statementId: string,
  ): Promise<{ statement: BankStatementEntity }> {
    const statement = await this.bankingRepo.findBankStatementById(tenantId, statementId);
    if (!statement) {
      throw new NotFoundError('Bank Statement', statementId);
    }

    // Increment retry count
    await this.bankingRepo.incrementStatementRetryCount(tenantId, statementId);

    // Unreconciled transactions for this statement
    const transactions = await this.bankingRepo.listTransactionsByStatementId(
      tenantId,
      statementId,
    );
    const unreconciled = transactions.filter(
      (t) => t.status === 'UNRECONCILED' || t.status === 'PROPOSED',
    );

    if (!statement.bankAccountId) {
      throw new Error(
        `Cannot run AI classification on statement ${statementId} because it has no assigned bank account.`,
      );
    }

    const bankAccount = await this.bankingRepo.findBankAccountById(
      tenantId,
      statement.bankAccountId,
    );
    const allBankAccounts = await this.bankingRepo.listBankAccounts(tenantId);
    const counterparties = await this.counterpartyRepo.list(tenantId);
    const openInvoices = await this.invoiceRepo.listInvoices(tenantId);
    const accounts = await this.ledgerService.listAccounts(tenantId);

    for (const tx of unreconciled) {
      try {
        const evalResult = await this.aiAccountant.evaluateTransaction(tenantId, tx, {
          bankAccount: bankAccount!,
          otherBankAccounts: allBankAccounts,
          counterparties,
          openInvoices: openInvoices.filter(
            (i) => i.status === 'POSTED' || i.status === 'PARTIALLY_PAID',
          ),
          accounts,
        });

        const absAmount = tx.amountCents >= 0n ? tx.amountCents : -tx.amountCents;

        let proposal = await this.bankingRepo.findProposalByTransactionId(tenantId, tx.id);
        if (!proposal) {
          proposal = await this.bankingRepo.createProposal({
            tenantId,
            bankTransactionId: tx.id,
            invoiceId: evalResult.suggestedInvoiceId,
            counterpartyId: evalResult.suggestedCounterpartyId,
            proposalType: evalResult.proposalType,
            debitAccountId: evalResult.suggestedDebitAccountId,
            creditAccountId: evalResult.suggestedCreditAccountId,
            amountCents: absAmount,
            confidenceScore: evalResult.confidenceScore,
            evidence: evalResult.evidence,
            rationale: evalResult.rationale,
            autoPostEligible: evalResult.autoPostEligible,
          });
        }

        // Retry/re-sort also never auto-posts: user approves first.
      } catch {
        // Continue with next
      }
    }

    const updated = await this.bankingRepo.updateBankStatementStatus(
      tenantId,
      statementId,
      'PARSED',
    );
    return { statement: updated };
  }

  // --- Exception Center Management ---
  async listExceptions(
    tenantId: string,
    options?: {
      status?: 'OPEN' | 'RESOLVED' | 'DISMISSED';
      severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
      search?: string;
    },
  ): Promise<ExceptionItemEntity[]> {
    return this.bankingRepo.listExceptionItems(tenantId, options);
  }

  async countExceptions(
    tenantId: string,
    options?: {
      status?: 'OPEN' | 'RESOLVED' | 'DISMISSED';
      severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      search?: string;
    },
  ): Promise<number> {
    if (this.bankingRepo.countExceptionItems) {
      return this.bankingRepo.countExceptionItems(tenantId, options);
    }
    const all = await this.bankingRepo.listExceptionItems(tenantId, options);
    return all.length;
  }

  /**
   * Put a user-picked category on the correct side of the entry.
   * Money out: debit the category, credit the bank.
   * Money in: debit the bank, credit the category (revenue is
   * credit-normal, so crediting it makes revenue positive).
   * Direction comes from the bank row itself, never from whether a
   * debit account exists — every proposal has one.
   */
  private async applyPickedCategory(
    tenantId: string,
    proposal: ProposalEntity,
    targetAccountId: string,
  ): Promise<void> {
    const tx = await this.bankingRepo.findBankTransactionById(tenantId, proposal.bankTransactionId);
    const isOutflow = tx ? tx.direction === 'DEBIT' || tx.signedAmountCents < 0n : true;
    await this.bankingRepo.updateProposalStatus(tenantId, proposal.id, 'PROPOSED', {
      modifications: {
        debitAccountId: isOutflow ? targetAccountId : proposal.debitAccountId,
        creditAccountId: isOutflow ? proposal.creditAccountId : targetAccountId,
      },
    });
  }

  /**
   * Direction guard for a user-picked category (single or split).
   * Money out: expense or Personal. Money in: Sales, Personal, or
   * Customer Accounts Receivable (1200, a customer paying an
   * invoice). Cash/bank asset codes, liabilities, equity and
   * danger categories can never be a picked category here - that
   * would record money backwards or against itself.
   */
  private assertPickedCategoryDirection(
    account: { classification?: string; accountCode?: string; name?: string },
    isOutflow: boolean,
  ): void {
    const code = account.accountCode || '';
    if (code === '3020') {
      return;
    }
    if (this.isDangerBulkCategory(account.name, code)) {
      throw new ValidationError(
        'That category cannot be used here. Please pick what it was for, or Personal. Nothing was recorded.',
      );
    }
    if (isOutflow) {
      if (account.classification !== 'EXPENSE') {
        throw new ValidationError(
          'This row is money out, so that category cannot be used. Pick what it was for (money out), or Personal. Nothing was recorded.',
        );
      }
      return;
    }
    if (account.classification === 'REVENUE' || code === '1200') {
      return;
    }
    throw new ValidationError(
      'This row is money in, so that category cannot be used. Pick what it was for (money in), or Personal. Nothing was recorded.',
    );
  }

  async resolveException(
    tenantId: string,
    userId: string,
    exceptionId: string,
    rawDto: ResolveExceptionInput,
  ): Promise<ExceptionItemEntity> {
    const parseResult = resolveExceptionSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Exception resolution validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const exc = await this.bankingRepo.findExceptionItemById(tenantId, exceptionId);
    if (!exc) {
      throw new NotFoundError('Exception Item', exceptionId);
    }
    if (dto.status === 'RESOLVED' && exc.entityType === 'PROPOSAL') {
      this.requirePostingEnabled();
    }
    if (dto.status === 'RESOLVED' && exc.status === 'RESOLVED') {
      throw new ConflictError('This item was already recorded. Use Undo if you need to change it.');
    }
    // Validate the chosen category BEFORE changing anything, so an unknown
    // code is rejected plainly instead of silently using the AI suggestion.
    if (dto.status === 'RESOLVED') {
      const codesToCheck = [
        ...(dto.accountCode ? [dto.accountCode] : []),
        ...(dto.splits ?? []).flatMap((s) =>
          s.accountCode && !s.accountId ? [s.accountCode] : [],
        ),
      ];
      for (const code of codesToCheck) {
        if (code === '3020') {
          continue;
        }
        if (code === '3010' || code === '3999') {
          throw new ValidationError(
            'That category cannot be used here. Please pick what it was for, or Personal. Nothing was recorded.',
          );
        }
        const acc =
          (await this.ledgerService.findAccountByCode(tenantId, code)) ||
          (BankProcessingService.PICKABLE_CATEGORIES[code]
            ? await this.ensurePickedCategory(tenantId, code)
            : null);
        if (!acc) {
          throw new ValidationError(
            `That category was not found (code ${code}). Nothing was recorded — please pick what it was for from the list.`,
          );
        }
      }
      // Direction guard: a stale category from the previous card
      // (Enter pressed fast) must never post money backwards.
      if ((dto.accountCode || dto.accountId) && exc.entityType === 'PROPOSAL' && exc.entityId) {
        const proposalForDir = await this.bankingRepo.findProposalById(tenantId, exc.entityId);
        const txForDir = proposalForDir
          ? await this.bankingRepo.findBankTransactionById(
              tenantId,
              proposalForDir.bankTransactionId,
            )
          : null;
        if (txForDir) {
          const picked = dto.accountCode
            ? ((await this.ledgerService.findAccountByCode(tenantId, dto.accountCode)) ??
              (BankProcessingService.PICKABLE_CATEGORIES[dto.accountCode]
                ? {
                    classification:
                      BankProcessingService.PICKABLE_CATEGORIES[dto.accountCode]!.classification,
                    accountCode: dto.accountCode,
                    name: BankProcessingService.PICKABLE_CATEGORIES[dto.accountCode]!.name,
                  }
                : null))
            : await this.ledgerService.getAccountById(tenantId, dto.accountId!).catch(() => null);
          if (picked) {
            const isOutflow = txForDir.direction === 'DEBIT' || txForDir.signedAmountCents < 0n;
            this.assertPickedCategoryDirection(picked, isOutflow);
          }
        }
      }
      if (dto.accountId) {
        const acc = await this.ledgerService
          .getAccountById(tenantId, dto.accountId)
          .catch(() => null);
        if (!acc) {
          throw new ValidationError(
            'That category was not found. Nothing was recorded — please pick what it was for from the list.',
          );
        }
        if (this.isDangerBulkCategory(acc.name, acc.accountCode)) {
          throw new ValidationError(
            'That category cannot be used here. Please pick what it was for, or Personal. Nothing was recorded.',
          );
        }
      }
    }

    // P0 (QA 22 Dec): single approve must not silently post to Retained
    // Earnings / owner equity when the suggestion is unsure. Same bar as
    // group approve: force a real category pick (Personal 3020 is fine).
    if (
      dto.status === 'RESOLVED' &&
      exc.entityType === 'PROPOSAL' &&
      exc.entityId &&
      !dto.accountCode &&
      !dto.accountId &&
      !(dto.splits && dto.splits.length >= 2)
    ) {
      const proposal = await this.bankingRepo.findProposalById(tenantId, exc.entityId);
      if (proposal && proposal.status === 'PROPOSED') {
        const tx = await this.bankingRepo.findBankTransactionById(
          tenantId,
          proposal.bankTransactionId,
        );
        const isOutflow = tx ? tx.direction === 'DEBIT' || tx.signedAmountCents < 0n : true;
        const suggestedId = isOutflow ? proposal.debitAccountId : proposal.creditAccountId;
        const suggested = suggestedId
          ? await this.ledgerService.getAccountById(tenantId, suggestedId).catch(() => null)
          : null;
        if (!suggested || this.isDangerBulkCategory(suggested.name, suggested.accountCode)) {
          throw new ValidationError(
            'We are not sure about this one yet. Please pick what it was for first, or tap Personal. Nothing was recorded.',
          );
        }
      }
    }

    // If the exception was generated for an accounting proposal, resolve the proposal accordingly
    if (exc.entityType === 'PROPOSAL' && exc.entityId) {
      const proposal = await this.bankingRepo.findProposalById(tenantId, exc.entityId);
      if (proposal && proposal.status === 'PROPOSED') {
        if (dto.status === 'RESOLVED') {
          if (dto.splits && dto.splits.length >= 2) {
            const transaction = await this.bankingRepo.findBankTransactionById(
              tenantId,
              proposal.bankTransactionId,
            );
            if (!transaction) {
              throw new NotFoundError('Bank Transaction', proposal.bankTransactionId);
            }

            let splitsSum = 0n;
            for (const s of dto.splits) {
              const cents = BigInt(s.amountCents);
              if (cents <= 0n) {
                throw new ValidationError('Each split amount must be greater than zero');
              }
              splitsSum += cents;
            }

            if (splitsSum !== proposal.amountCents) {
              throw new ValidationError(
                `Sum of split amounts (${splitsSum} cents) does not equal total transaction amount (${proposal.amountCents} cents)`,
              );
            }

            const splitIsOutflow =
              transaction.direction === 'DEBIT' || transaction.signedAmountCents < 0n;
            const resolvedSplitLines: Array<{
              accountId: string;
              accountCode: string;
              accountName: string;
              amountCents: bigint;
              memo?: string;
            }> = [];
            for (const s of dto.splits) {
              let account: {
                id: string;
                accountCode: string;
                name: string;
                classification: string;
              } | null = null;
              if (s.accountId) {
                account = await this.ledgerService
                  .getAccountById(tenantId, s.accountId)
                  .catch(() => null);
              } else if (s.accountCode === '3020') {
                account = await this.ledgerService.ensureAccount(
                  tenantId,
                  '3020',
                  "Owner's Equity Draw (Personal / Non-Business)",
                  'EQUITY',
                  'EQUITY',
                );
              } else if (s.accountCode) {
                account = await this.ensurePickedCategory(tenantId, s.accountCode);
              }
              if (!account) {
                throw new ValidationError(
                  `Could not resolve GL account for split item with code '${s.accountCode || ''}'. Nothing was recorded.`,
                );
              }
              // Every split line must fit money direction; an
              // accountId cannot bypass the guard a code would hit.
              this.assertPickedCategoryDirection(account, splitIsOutflow);
              resolvedSplitLines.push({
                accountId: account.id,
                accountCode: account.accountCode,
                accountName: account.name,
                amountCents: BigInt(s.amountCents),
                memo: s.memo,
              });
            }

            const bankAcc = await this.bankingRepo.findBankAccountById(
              tenantId,
              transaction.bankAccountId,
            );
            const cashAccount = bankAcc?.ledgerAccountId
              ? await this.ledgerService.getAccountById(tenantId, bankAcc.ledgerAccountId)
              : await this.ledgerService.findAccountByCode(tenantId, '1010');
            if (!cashAccount) {
              throw new ValidationError('Could not resolve GL Cash Account for bank transaction');
            }

            // Direction comes from the bank row itself, never from
            // which account the AI proposal happened to point at.
            const isOutflow = splitIsOutflow;

            let lines: Array<{
              accountId: string;
              debitCents: bigint;
              creditCents: bigint;
              memo?: string;
            }>;

            if (isOutflow) {
              lines = resolvedSplitLines.map((s) => ({
                accountId: s.accountId,
                debitCents: s.amountCents,
                creditCents: 0n,
                memo: s.memo || transaction.rawDescription,
              }));
              lines.push({
                accountId: cashAccount.id,
                debitCents: 0n,
                creditCents: proposal.amountCents,
                memo: transaction.rawDescription,
              });
            } else {
              lines = [
                {
                  accountId: cashAccount.id,
                  debitCents: proposal.amountCents,
                  creditCents: 0n,
                  memo: transaction.rawDescription,
                },
              ];
              for (const s of resolvedSplitLines) {
                lines.push({
                  accountId: s.accountId,
                  debitCents: 0n,
                  creditCents: s.amountCents,
                  memo: s.memo || transaction.rawDescription,
                });
              }
            }

            const isUuid =
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                transaction.id,
              );
            // Retry-safe: if an earlier attempt already posted and
            // linked this row, reuse that entry - never post twice.
            const existingRecon = await this.bankingRepo
              .findReconciliationByTransactionId(tenantId, transaction.id)
              .catch(() => null);
            let entryId = existingRecon?.journalEntryId || proposal.postedJournalEntryId;
            if (!entryId) {
              const entry = await this.ledgerService.postJournalEntry(tenantId, userId, {
                entryDate: transaction.transactionDate,
                description: `Split Reconciliation: ${transaction.rawDescription}`,
                sourceType: 'BANK_RECONCILIATION',
                sourceId: isUuid ? transaction.id : undefined,
                lines,
              });
              entryId = entry.id;
            }
            if (!existingRecon) {
              await this.bankingRepo.createReconciledTransaction({
                tenantId,
                bankTransactionId: transaction.id,
                journalEntryId: entryId,
                reconciliationMethod: 'HUMAN_APPROVED',
                confidenceScore: 1.0,
                reconciledByUserId: userId,
              });
            }
            const entry = { id: entryId };

            await this.bankingRepo.updateTransactionStatus(tenantId, transaction.id, 'RECONCILED');
            // Category label is display only. If saving it fails,
            // the posted split still counts - never report failure
            // after the books were written.
            try {
              if (this.bankingRepo.updateTransactionCategories) {
                const labels = resolvedSplitLines.map(
                  (line) => `${line.accountCode} - ${line.accountName}`,
                );
                if (labels.length) {
                  await this.bankingRepo.updateTransactionCategories(tenantId, [
                    { id: transaction.id, categorySuggestion: labels.join(' + ') },
                  ]);
                }
              }
            } catch (labelErr) {
              this.logger.warn(
                `Split posted for ${transaction.id} but category label was not saved: ${labelErr}`,
              );
            }
            await this.bankingRepo.updateProposalStatus(tenantId, proposal.id, 'APPROVED', {
              postedJournalEntryId: entry.id,
              userId,
            });
          } else {
            try {
              // Apply category / account override if provided
              let targetAccountId = dto.accountId;
              if (!targetAccountId && dto.accountCode) {
                if (dto.accountCode === '3020') {
                  const acc = await this.ledgerService.ensureAccount(
                    tenantId,
                    '3020',
                    "Owner's Equity Draw (Personal / Non-Business)",
                    'EQUITY',
                    'EQUITY',
                  );
                  targetAccountId = acc.id;
                } else {
                  const acc = await this.ensurePickedCategory(tenantId, dto.accountCode);
                  if (acc) {
                    targetAccountId = acc.id;
                  }
                }
              }

              if (targetAccountId) {
                await this.applyPickedCategory(tenantId, proposal, targetAccountId);
              }

              await this.approveProposal(tenantId, userId, proposal.id);
            } catch (gateErr) {
              // Never fake success: if posting failed, the card stays open
              // and the user sees a plain error (QA 22 Dec).
              this.logger.warn(
                `Could not auto-post proposal ${proposal.id} during exception approval: ${gateErr}`,
              );
              if (gateErr instanceof ValidationError) {
                throw gateErr;
              }
              throw new ValidationError(
                'We could not record this row. Nothing was recorded — please pick what it was for and try again.',
              );
            }
          }
        } else if (dto.status === 'DISMISSED') {
          try {
            await this.rejectProposal(tenantId, userId, proposal.id, {
              reason: dto.resolutionNotes || 'Dismissed by supervisor in Exception Center',
            });
          } catch (gateErr) {
            this.logger.warn(
              `Could not reject proposal ${proposal.id} during exception dismissal: ${gateErr}`,
            );
          }
        }
      }
    }

    const updated = await this.bankingRepo.updateExceptionStatus(
      tenantId,
      exceptionId,
      dto.status,
      userId,
    );

    await this.auditService.recordEvent({
      tenantId,
      action: 'EXCEPTION_RESOLVED',
      entityType: 'EXCEPTION_ITEM',
      entityId: exceptionId,
      actorType: 'USER',
      actorId: userId,
      newState: {
        status: dto.status,
        resolutionNotes: dto.resolutionNotes,
      },
    });

    return updated;
  }

  /**
   * Give back an invoice amount an approval settled. Restored due
   * is capped at the invoice total (a retry can never inflate it),
   * and status follows the money: full due back = POSTED (not
   * part-paid), some due back = PARTIALLY_PAID, none = unchanged.
   */
  private async restoreInvoiceDue(
    tenantId: string,
    invoiceId: string,
    amountCents: bigint,
  ): Promise<void> {
    const inv = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
    if (!inv || amountCents <= 0n) {
      return;
    }
    const restoredDue =
      inv.amountDueCents + amountCents > inv.totalCents
        ? inv.totalCents
        : inv.amountDueCents + amountCents;
    await this.invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, restoredDue);
    if (restoredDue >= inv.totalCents && inv.totalCents > 0n) {
      await this.invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'POSTED');
    } else if (restoredDue > 0n) {
      await this.invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PARTIALLY_PAID');
    }
  }

  /**
   * Real Undo for a review-card decision.
   * Approved: posts an append-only reversal journal entry (history is never
   * deleted), removes the reconciliation link, and reopens the proposal,
   * transaction and exception so the card comes back for review.
   * Dismissed: reopens proposal/transaction/exception.
   * Idempotent: undoing an already-open item is a safe no-op.
   */
  async undoExceptionResolution(
    tenantId: string,
    userId: string,
    exceptionId: string,
  ): Promise<{
    exception: ExceptionItemEntity;
    undone: boolean;
    message: string;
    remainingCount: number;
  }> {
    const exc = await this.bankingRepo.findExceptionItemById(tenantId, exceptionId);
    if (!exc) {
      throw new NotFoundError('Exception Item', exceptionId);
    }
    if (exc.status === 'OPEN') {
      return {
        exception: exc,
        undone: false,
        message: 'Already back in your review list.',
        remainingCount: await this.countExceptions(tenantId, { status: 'OPEN' }),
      };
    }
    if (exc.entityType !== 'PROPOSAL' || !exc.entityId) {
      throw new UnprocessableEntityError(
        'This item cannot be undone here. It was not a recorded transaction.',
      );
    }
    const proposal = await this.bankingRepo.findProposalById(tenantId, exc.entityId);
    if (!proposal) {
      throw new NotFoundError('Proposal', exc.entityId);
    }
    const tx = await this.bankingRepo.findBankTransactionById(tenantId, proposal.bankTransactionId);

    if (exc.status === 'RESOLVED' && proposal.status === 'APPROVED') {
      // Reversal must always be allowed, even in review-only mode.
      const journalEntryId =
        proposal.postedJournalEntryId ||
        (tx
          ? (await this.bankingRepo.findReconciliationByTransactionId(tenantId, tx.id))
              ?.journalEntryId
          : undefined);
      if (journalEntryId) {
        // Bulk reversal skips entries already REVERSED, so an Undo
        // retry after a mid-undo failure cannot double-reverse or
        // get stuck on "only POSTED entries can be reversed".
        await this.ledgerService.reverseJournalEntries(tenantId, userId, [
          {
            entryId: journalEntryId,
            reason: `Undo recorded transaction: ${tx?.rawDescription || proposal.id}`,
            reversalDate: tx?.transactionDate,
          },
        ]);
      }
      // Give back any invoice amount this approval settled.
      if (proposal.invoiceId) {
        await this.restoreInvoiceDue(tenantId, proposal.invoiceId, proposal.amountCents);
      }
      if (tx) {
        await this.bankingRepo.deleteReconciliationByTransactionId(tenantId, tx.id);
        await this.bankingRepo.updateTransactionStatus(tenantId, tx.id, 'PROPOSED');
      }
      await this.bankingRepo.updateProposalStatus(tenantId, proposal.id, 'PROPOSED', {
        clearPostedJournalEntry: true,
      });
    } else if (exc.status === 'DISMISSED' && proposal.status === 'REJECTED') {
      if (tx) {
        await this.bankingRepo.updateTransactionStatus(tenantId, tx.id, 'PROPOSED');
      }
      await this.bankingRepo.updateProposalStatus(tenantId, proposal.id, 'PROPOSED', {
        clearPostedJournalEntry: true,
      });
    } else if (proposal.status === 'PROPOSED') {
      // Resolution never posted (e.g. review-only mode): just reopen the card.
      if (tx && tx.status === 'EXCLUDED') {
        await this.bankingRepo.updateTransactionStatus(tenantId, tx.id, 'PROPOSED');
      }
    } else {
      return {
        exception: exc,
        undone: false,
        message: 'Nothing to undo — this item is already back in review.',
        remainingCount: await this.countExceptions(tenantId, { status: 'OPEN' }),
      };
    }

    const reopened = await this.bankingRepo.updateExceptionStatus(tenantId, exceptionId, 'OPEN');
    await this.auditService.recordEvent({
      tenantId,
      action: 'EXCEPTION_RESOLUTION_UNDONE',
      entityType: 'EXCEPTION_ITEM',
      entityId: exceptionId,
      actorType: 'USER',
      actorId: userId,
      previousState: { status: exc.status, proposalStatus: proposal.status },
      newState: { status: 'OPEN', proposalStatus: 'PROPOSED' },
    });
    return {
      exception: reopened,
      undone: true,
      message: 'Undone. The entry was reversed and the card is back in your review list.',
      remainingCount: await this.countExceptions(tenantId, { status: 'OPEN' }),
    };
  }

  /**
   * Balance-proof gate for bulk approve: opening + credits - debits must
   * equal closing for every statement touched. A mismatch (missing/extra
   * rows, sign flip) blocks the whole bulk action with a plain warning;
   * single-row review stays available. Statements with no reported
   * balances (both zero, e.g. plain CSV) have no proof to check.
   */

  /**
   * Standard categories the review UI offers for picking. Some (5020,
   * 6030-6050) are not in the seeded chart, so a user pick was rejected
   * as "pick a category" forever (QA 22 Dec). Picking one creates it.
   */
  private static readonly PICKABLE_CATEGORIES: Record<
    string,
    { name: string; classification: 'ASSET' | 'EQUITY' | 'REVENUE' | 'EXPENSE' }
  > = {
    '1200': { name: 'Customer Accounts Receivable', classification: 'ASSET' },
    '3020': {
      name: "Owner's Equity Draw (Personal / Non-Business)",
      classification: 'EQUITY',
    },
    '4010': { name: 'Sales Revenue', classification: 'REVENUE' },
    '5010': { name: 'Cost of Goods Sold', classification: 'EXPENSE' },
    '5020': { name: 'Subcontractor & Freelancer Fees', classification: 'EXPENSE' },
    '6010': { name: 'General & Administrative Expense', classification: 'EXPENSE' },
    '6020': { name: 'Payroll Expense', classification: 'EXPENSE' },
    '6030': { name: 'Bank & Processing Fees', classification: 'EXPENSE' },
    '6040': { name: 'Professional Services', classification: 'EXPENSE' },
    '6050': { name: 'Travel, Meals & Entertainment', classification: 'EXPENSE' },
    '6060': { name: 'Rent & Utilities', classification: 'EXPENSE' },
    '6070': { name: 'Marketing & Advertising', classification: 'EXPENSE' },
    '6080': { name: 'Delivery & Transport', classification: 'EXPENSE' },
    '6090': { name: 'Staff Pay & Benefits', classification: 'EXPENSE' },
    '4020': { name: 'Service Income', classification: 'REVENUE' },
    '4030': { name: 'Other Income', classification: 'REVENUE' },
    '4040': { name: 'Refunds & Money Back', classification: 'REVENUE' },
  };

  /** Find a picked category, creating standard pickable ones on demand. */
  private async ensurePickedCategory(tenantId: string, code: string) {
    const existing = await this.ledgerService.findAccountByCode(tenantId, code);
    if (existing) {
      return existing;
    }
    const std = BankProcessingService.PICKABLE_CATEGORIES[code];
    if (!std) {
      return null;
    }
    return this.ledgerService.ensureAccount(
      tenantId,
      code,
      std.name,
      std.classification,
      std.classification,
    );
  }

  /** Categories that must never be bulk-approved from a suggestion. */
  private isDangerBulkCategory(name?: string, code?: string): boolean {
    if (code === '3020') {
      return false;
    } // Personal draw is an explicit safe choice
    if (code === '3010' || code === '3999') {
      return true;
    }
    const n = (name || '').trim();
    if (!n) {
      return true;
    }
    return /retained earnings|owner'?s? equity|common stock|opening balance|suspense|uncategor|general expense|general operating expense/i.test(
      n,
    );
  }

  /**
   * Fast bulk approve (23 Dec 2026): many groups, ONE server call.
   * Why it was slow: frontend called once per group, server then did
   * ~20 database queries per row in sequence, and every journal post
   * loaded ALL existing entries just to make the next entry number.
   * Now: bulk-read exceptions/proposals/rows/statements once, validate
   * every group before recording anything, bulk-insert journals,
   * balance once per account+month, bulk-update statuses, rules bulk.
   * Rows stay separate book entries; Undo reverses each one.
   */
  async resolveExceptionGroups(
    tenantId: string,
    userId: string,
    rawDto: ResolveExceptionGroupsInput,
  ): Promise<{
    resolvedCount: number;
    failedCount: number;
    resolvedExceptionIds: string[];
    ruleRemembered: boolean;
  }> {
    const parseResult = resolveExceptionGroupsSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Bulk approve validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;
    this.requirePostingEnabled();

    const allIds = dto.groups.flatMap((g) => g.exceptionIds);
    if (allIds.length > 5000) {
      throw new ValidationError(
        'Too many rows in one approve (max 5,000). Please approve in smaller batches. Nothing was recorded.',
      );
    }
    if (new Set(allIds).size !== allIds.length) {
      throw new ValidationError(
        'The same row was selected twice. Please refresh and try again. Nothing was recorded.',
      );
    }

    // --- Bulk reads: one query per table, not per row ---
    const exceptions = this.bankingRepo.findExceptionItemsByIds
      ? await this.bankingRepo.findExceptionItemsByIds(tenantId, allIds)
      : (
          await Promise.all(
            allIds.map((id) => this.bankingRepo.findExceptionItemById(tenantId, id)),
          )
        ).filter((e): e is ExceptionItemEntity => !!e);
    const exceptionById = new Map(exceptions.map((e) => [e.id, e]));
    const proposalIds = [
      ...new Set(
        exceptions.filter((e) => e.entityType === 'PROPOSAL' && e.entityId).map((e) => e.entityId),
      ),
    ];
    const proposals = this.bankingRepo.findProposalsByIds
      ? await this.bankingRepo.findProposalsByIds(tenantId, proposalIds)
      : (
          await Promise.all(
            proposalIds.map((id) => this.bankingRepo.findProposalById(tenantId, id)),
          )
        ).filter((p): p is ProposalEntity => !!p);
    const proposalById = new Map(proposals.map((p) => [p.id, p]));
    const txIds = [...new Set(proposals.map((p) => p.bankTransactionId))];
    const transactions = this.bankingRepo.findBankTransactionsByIds
      ? await this.bankingRepo.findBankTransactionsByIds(tenantId, txIds)
      : (
          await Promise.all(
            txIds.map((id) => this.bankingRepo.findBankTransactionById(tenantId, id)),
          )
        ).filter((t): t is BankTransactionEntity => !!t);
    const txById = new Map(transactions.map((t) => [t.id, t]));
    const statementIds = [...new Set(transactions.map((t) => t.bankStatementId))];
    const statements = this.bankingRepo.findBankStatementsByIds
      ? await this.bankingRepo.findBankStatementsByIds(tenantId, statementIds)
      : (
          await Promise.all(
            statementIds.map((id) => this.bankingRepo.findBankStatementById(tenantId, id)),
          )
        ).filter((t): t is BankStatementEntity => !!t);

    // Balance proof gate, checked once per statement before recording.
    for (const statement of statements) {
      const proof = (statement.metadata?.balanceProof ?? {}) as { status?: string };
      const computedClosing =
        statement.openingBalanceCents + statement.totalCreditsCents - statement.totalDebitsCents;
      const hasBalances =
        statement.openingBalanceCents !== 0n || statement.closingBalanceCents !== 0n;
      if (
        proof.status === 'MISMATCH' ||
        (hasBalances && computedClosing !== statement.closingBalanceCents)
      ) {
        throw new ValidationError(
          'The totals in this statement do not match its opening and closing balance, so bulk approve is blocked. Please review the rows one by one, or re-upload the statement.',
        );
      }
    }

    const accounts = await this.ledgerService.listAccounts(tenantId);
    const accountById = new Map(accounts.map((a) => [a.id, a]));
    const accountByCode = new Map(accounts.map((a) => [a.accountCode, a]));

    const unsafeTypes = new Set([
      'DUPLICATE',
      'DUPLICATE_TRANSACTION',
      'DUPLICATE_STATEMENT',
      'OUT_OF_BALANCE_TRANSACTION',
      'INVOICE_TOTAL_MISMATCH',
      'UNASSIGNED_STATEMENT',
      'AI_FAILURE',
      'AI_TIMEOUT',
    ]);

    type Row = {
      exceptionId: string;
      proposal: ProposalEntity;
      tx: BankTransactionEntity;
      debitAccountId: string;
      creditAccountId: string;
    };
    const rows: Row[] = [];
    const simpleResolvedIds: string[] = [];
    const ruleTargets: Array<{ payee: string; accountId: string }> = [];
    let failedCount = 0;

    // --- Validate EVERY group before recording ANY row ---
    for (const group of dto.groups) {
      let target = group.accountId
        ? accountById.get(group.accountId)
        : group.accountCode
          ? accountByCode.get(group.accountCode)
          : undefined;
      if (!target && group.accountCode && group.categoryChosenByUser) {
        target = (await this.ensurePickedCategory(tenantId, group.accountCode)) ?? undefined;
        if (target) {
          accountById.set(target.id, target);
          accountByCode.set(target.accountCode, target);
        }
      }
      if (group.categoryChosenByUser) {
        if (!target) {
          throw new ValidationError('Pick what it was for first. Nothing was recorded.');
        }
        if (this.isDangerBulkCategory(target.name, target.accountCode)) {
          throw new ValidationError(
            'That category cannot be used for group approve. Pick what it was for, or Personal. Nothing was recorded.',
          );
        }
        ruleTargets.push({ payee: group.payee, accountId: target.id });
      } else if (target) {
        ruleTargets.push({ payee: group.payee, accountId: target.id });
      }

      let direction: string | null = null;
      let currency: string | null = null;
      for (const exceptionId of group.exceptionIds) {
        const exc = exceptionById.get(exceptionId);
        const proposal =
          exc?.entityType === 'PROPOSAL' && exc.entityId
            ? proposalById.get(exc.entityId)
            : undefined;
        const tx = proposal ? txById.get(proposal.bankTransactionId) : undefined;
        if (!exc || exc.status !== 'OPEN') {
          failedCount++;
          continue;
        }
        if (!proposal || proposal.status !== 'PROPOSED' || !tx) {
          // Legacy exception with no proposal row: old behaviour simply
          // marks it resolved (no journal). Safety rules still apply.
          if (unsafeTypes.has(exc.exceptionType)) {
            throw new ValidationError(
              'Some rows in this group must be checked one by one (possible duplicate or totals problem). Nothing was recorded.',
            );
          }
          const legacy = exc.proposedResolution as Record<string, unknown> | undefined;
          const legacySigned = String(legacy?.signedAmountCents || '0');
          const legacyOutflow = legacySigned.startsWith('-');
          if (group.categoryChosenByUser && target) {
            // Same guard as single row: money-in codes (4010-4040,
            // 1200, Personal) never post on money-out rows, and
            // expense codes never post on money-in rows. Unknown
            // signed amount (0) keeps the old simple-resolve path.
            if (legacySigned !== '0') {
              this.assertPickedCategoryDirection(target, legacyOutflow);
            }
          } else {
            const suggestedId = legacyOutflow
              ? legacy?.suggestedDebitAccountId
              : legacy?.suggestedCreditAccountId;
            const suggested = suggestedId ? accountById.get(String(suggestedId)) : undefined;
            if (!suggested || this.isDangerBulkCategory(suggested.name, suggested.accountCode)) {
              throw new ValidationError(
                'Suggested category is not safe for group approve. Pick what it was for first. Nothing was recorded.',
              );
            }
            const confMatch = exc.reason.match(/Confidence:\s*(\d+)%/i);
            const confidence = confMatch ? Number(confMatch[1]) / 100 : 0;
            if (confidence < 0.9) {
              throw new ValidationError(
                'Not sure enough for group approve (needs 90%+ on every row). Pick what it was for first. Nothing was recorded.',
              );
            }
          }
          simpleResolvedIds.push(exceptionId);
          continue;
        }
        if (unsafeTypes.has(exc.exceptionType)) {
          throw new ValidationError(
            'Some rows in this group must be checked one by one (possible duplicate or totals problem). Nothing was recorded.',
          );
        }
        const isOutflow = tx.direction === 'DEBIT' || tx.signedAmountCents < 0n;
        const dir = isOutflow ? 'OUTFLOW' : 'INFLOW';
        const proposed = exc.proposedResolution as Record<string, unknown> | undefined;
        const cur = String(proposed?.currency || '');
        if (direction && direction !== dir) {
          throw new ValidationError(
            'This group mixes money in and money out, so group approve is blocked. Nothing was recorded.',
          );
        }
        if (currency && cur && currency !== cur) {
          throw new ValidationError(
            'This group mixes currencies, so group approve is blocked. Nothing was recorded.',
          );
        }
        direction = dir;
        currency = cur || currency;

        if (proposal.amountCents <= 0n) {
          throw new ValidationError(
            'A row amount is not valid, so group approve is blocked. Nothing was recorded.',
          );
        }

        let debitAccountId = proposal.debitAccountId;
        let creditAccountId = proposal.creditAccountId;
        if (group.categoryChosenByUser && target) {
          this.assertPickedCategoryDirection(target, isOutflow);
          // Picked category on the correct side (profit-sign fix, 22 Dec).
          if (isOutflow) {
            debitAccountId = target.id;
          } else {
            creditAccountId = target.id;
          }
        } else {
          const suggestedId = isOutflow ? proposal.debitAccountId : proposal.creditAccountId;
          const suggested = accountById.get(suggestedId);
          if (!suggested || this.isDangerBulkCategory(suggested.name, suggested.accountCode)) {
            throw new ValidationError(
              'Suggested category is not safe for group approve. Pick what it was for first. Nothing was recorded.',
            );
          }
          if (target && target.id !== suggested.id) {
            throw new ValidationError(
              'Category does not match the suggestion. Pick what it was for first. Nothing was recorded.',
            );
          }
          const confMatch = exc.reason.match(/Confidence:\s*(\d+)%/i);
          const confidence = confMatch ? Number(confMatch[1]) / 100 : 0;
          if (confidence < 0.9) {
            throw new ValidationError(
              'Not sure enough for group approve (needs 90%+ on every row). Pick what it was for first. Nothing was recorded.',
            );
          }
        }

        for (const accountId of [debitAccountId, creditAccountId]) {
          const account = accountById.get(accountId);
          if (!account || !account.isActive) {
            throw new ValidationError(
              'A category for these rows is missing or inactive. Nothing was recorded — please pick what it was for and try again.',
            );
          }
        }
        rows.push({ exceptionId, proposal, tx, debitAccountId, creditAccountId });
      }
    }

    if (rows.length === 0 && simpleResolvedIds.length === 0) {
      return { resolvedCount: 0, failedCount, resolvedExceptionIds: [], ruleRemembered: false };
    }

    // --- Build journal lines (same shapes as the single-row gate) ---
    const isUuid = (v: string) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
    const journalDtos = rows.map((row) => {
      const evidenceList = (
        Array.isArray(row.proposal.evidence) ? row.proposal.evidence : []
      ) as AiDecisionEvidence[];
      const gatewayEvidence = evidenceList.find((e) => e.source === 'PAYMENT_GATEWAY_NET_PAYOUT');
      const debitAcc = accountById.get(row.debitAccountId)!;
      const creditAcc = accountById.get(row.creditAccountId)!;
      let lines: Array<{
        accountId: string;
        debitCents: bigint;
        creditCents: bigint;
        memo: string;
      }>;
      if (gatewayEvidence?.feeCents && gatewayEvidence?.grossAmountCents) {
        lines = [
          {
            accountId: row.debitAccountId,
            debitCents: row.proposal.amountCents,
            creditCents: 0n,
            memo: `Debit Cash: ${debitAcc.name}`.slice(0, 255),
          },
          {
            accountId: gatewayEvidence.feeAccountId || row.debitAccountId,
            debitCents: BigInt(gatewayEvidence.feeCents),
            creditCents: 0n,
            memo: 'Debit Fee: Payment Processing Fees',
          },
          {
            accountId: row.creditAccountId,
            debitCents: 0n,
            creditCents: BigInt(gatewayEvidence.grossAmountCents),
            memo: `Credit AR: ${creditAcc.name}`.slice(0, 255),
          },
        ];
      } else {
        lines = [
          {
            accountId: row.debitAccountId,
            debitCents: row.proposal.amountCents,
            creditCents: 0n,
            memo: `Debit: ${debitAcc.name}`.slice(0, 255),
          },
          {
            accountId: row.creditAccountId,
            debitCents: 0n,
            creditCents: row.proposal.amountCents,
            memo: `Credit: ${creditAcc.name}`.slice(0, 255),
          },
        ];
      }
      return {
        entryDate: row.tx.transactionDate,
        description:
          `Reconciliation: ${row.tx.rawDescription} (Ref: ${row.tx.referenceNumber || 'N/A'})`.slice(
            0,
            500,
          ),
        sourceType: 'BANK_RECONCILIATION' as const,
        sourceId: isUuid(row.tx.id) ? row.tx.id : undefined,
        lines,
      };
    });

    const entries = await this.ledgerService.postJournalEntries(tenantId, userId, journalDtos);

    // --- Bulk status writes ---
    if (this.bankingRepo.createReconciledTransactions) {
      await this.bankingRepo.createReconciledTransactions(
        rows.map((row, idx) => ({
          tenantId,
          bankTransactionId: row.tx.id,
          journalEntryId: entries[idx]!.id,
          reconciliationMethod: 'HUMAN_APPROVED' as const,
          confidenceScore: 1.0,
          reconciledByUserId: userId,
        })),
      );
    } else {
      for (let idx = 0; idx < rows.length; idx++) {
        await this.bankingRepo.createReconciledTransaction({
          tenantId,
          bankTransactionId: rows[idx]!.tx.id,
          journalEntryId: entries[idx]!.id,
          reconciliationMethod: 'HUMAN_APPROVED',
          confidenceScore: 1.0,
          reconciledByUserId: userId,
        });
      }
    }

    if (this.bankingRepo.updateProposalsApproved) {
      await this.bankingRepo.updateProposalsApproved(
        tenantId,
        userId,
        rows.map((row, idx) => ({
          id: row.proposal.id,
          postedJournalEntryId: entries[idx]!.id,
          debitAccountId: row.debitAccountId,
          creditAccountId: row.creditAccountId,
        })),
      );
    } else {
      for (let idx = 0; idx < rows.length; idx++) {
        await this.bankingRepo.updateProposalStatus(tenantId, rows[idx]!.proposal.id, 'APPROVED', {
          postedJournalEntryId: entries[idx]!.id,
          userId,
          modifications: {
            debitAccountId: rows[idx]!.debitAccountId,
            creditAccountId: rows[idx]!.creditAccountId,
          },
        });
      }
    }

    const txIdsToUpdate = rows.map((r) => r.tx.id);
    if (this.bankingRepo.updateTransactionCategories) {
      await this.bankingRepo.updateTransactionCategories(
        tenantId,
        rows.flatMap((row) => {
          const outflow = row.tx.direction === 'DEBIT' || row.tx.signedAmountCents < 0n;
          const acc = accountById.get(outflow ? row.debitAccountId : row.creditAccountId);
          return acc
            ? [{ id: row.tx.id, categorySuggestion: `${acc.accountCode} - ${acc.name}` }]
            : [];
        }),
      );
    }
    if (this.bankingRepo.updateTransactionStatuses) {
      await this.bankingRepo.updateTransactionStatuses(tenantId, txIdsToUpdate, 'RECONCILED');
    } else {
      for (const id of txIdsToUpdate) {
        await this.bankingRepo.updateTransactionStatus(tenantId, id, 'RECONCILED');
      }
    }

    const resolvedExceptionIds = [...rows.map((r) => r.exceptionId), ...simpleResolvedIds];
    if (this.bankingRepo.updateExceptionStatuses) {
      await this.bankingRepo.updateExceptionStatuses(
        tenantId,
        resolvedExceptionIds,
        'RESOLVED',
        userId,
      );
    } else {
      for (const id of resolvedExceptionIds) {
        await this.bankingRepo.updateExceptionStatus(tenantId, id, 'RESOLVED', userId);
      }
    }

    // Invoice settlement, aggregated per invoice (few, not per row).
    const invoiceSettlements = new Map<string, bigint>();
    for (const row of rows) {
      const evidenceList = (
        Array.isArray(row.proposal.evidence) ? row.proposal.evidence : []
      ) as AiDecisionEvidence[];
      const batchEvidence = evidenceList.find((e) => e.source === 'BATCH_INVOICE_SETTLEMENT');
      const gatewayEvidence = evidenceList.find((e) => e.source === 'PAYMENT_GATEWAY_NET_PAYOUT');
      if (batchEvidence?.batchAllocations?.length) {
        for (const alloc of batchEvidence.batchAllocations) {
          invoiceSettlements.set(
            alloc.invoiceId,
            (invoiceSettlements.get(alloc.invoiceId) ?? 0n) + BigInt(alloc.allocatedCents),
          );
        }
      } else if (row.proposal.invoiceId) {
        const settled = gatewayEvidence?.grossAmountCents
          ? BigInt(gatewayEvidence.grossAmountCents)
          : row.proposal.amountCents;
        invoiceSettlements.set(
          row.proposal.invoiceId,
          (invoiceSettlements.get(row.proposal.invoiceId) ?? 0n) + settled,
        );
      }
    }
    for (const [invoiceId, settled] of invoiceSettlements) {
      const inv = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
      if (inv) {
        const newDue = inv.amountDueCents > settled ? inv.amountDueCents - settled : 0n;
        await this.invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, newDue);
        await this.invoiceRepo.updateInvoiceStatus(
          tenantId,
          inv.id,
          newDue === 0n ? 'PAID' : 'PARTIALLY_PAID',
        );
      }
    }

    // --- Learn rules in bulk ---
    let ruleRemembered = false;
    if (dto.rememberRule && ruleTargets.length > 0) {
      try {
        const uniqueRules = [
          ...new Map(ruleTargets.map((r) => [r.payee.toUpperCase().trim(), r])).values(),
        ];
        const existing = this.counterpartyRepo.findByNormalizedNames
          ? await this.counterpartyRepo.findByNormalizedNames(
              tenantId,
              uniqueRules.map((r) => r.payee.toUpperCase().trim()),
            )
          : (
              await Promise.all(
                uniqueRules.map((r) =>
                  this.counterpartyRepo.findByNormalizedName(
                    tenantId,
                    r.payee.toUpperCase().trim(),
                  ),
                ),
              )
            ).filter((c): c is NonNullable<typeof c> => !!c);
        const existingByName = new Map(existing.map((c) => [c.normalizedName, c]));
        const toCreate = uniqueRules.filter(
          (r) => !existingByName.has(r.payee.toUpperCase().trim()),
        );
        const toUpdate = uniqueRules
          .filter((r) => existingByName.has(r.payee.toUpperCase().trim()))
          .map((r) => ({
            id: existingByName.get(r.payee.toUpperCase().trim())!.id,
            defaultAccountId: r.accountId,
          }));
        if (toCreate.length > 0) {
          const inputs = toCreate.map((r) => ({
            tenantId,
            type: 'VENDOR' as const,
            legalName: r.payee,
            normalizedName: r.payee.toUpperCase().trim(),
            defaultAccountId: r.accountId,
            paymentTermsDays: 30,
          }));
          if (this.counterpartyRepo.createMany) {
            await this.counterpartyRepo.createMany(inputs);
          } else {
            for (const input of inputs) {
              await this.counterpartyRepo.create(input);
            }
          }
        }
        if (toUpdate.length > 0) {
          if (this.counterpartyRepo.updateDefaultAccounts) {
            await this.counterpartyRepo.updateDefaultAccounts(tenantId, toUpdate);
          } else {
            for (const u of toUpdate) {
              await this.counterpartyRepo.update(tenantId, u.id, {
                defaultAccountId: u.defaultAccountId,
              });
            }
          }
        }
        ruleRemembered = true;
      } catch (cpErr) {
        this.logger.warn(`Could not save learned rules in bulk: ${cpErr}`);
      }
    }

    await this.auditService.recordEvent({
      tenantId,
      action: 'EXCEPTIONS_RESOLVED_BULK',
      entityType: 'EXCEPTION_ITEM',
      entityId: resolvedExceptionIds[0]!,
      actorType: 'USER',
      actorId: userId,
      newState: {
        resolvedCount: rows.length + simpleResolvedIds.length,
        groupCount: dto.groups.length,
        payees: dto.groups.map((g) => g.payee),
      },
    });

    return {
      resolvedCount: rows.length + simpleResolvedIds.length,
      failedCount,
      resolvedExceptionIds,
      ruleRemembered,
    };
  }

  /**
   * Fast bulk Undo: one server call, bulk reversal journals, balance
   * once per account+month, bulk status reopen. History never deleted.
   */
  async undoExceptionResolutions(
    tenantId: string,
    userId: string,
    rawDto: UndoExceptionResolutionsInput,
  ): Promise<{ undoneCount: number; failedCount: number }> {
    const parseResult = undoExceptionResolutionsSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Bulk undo validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const ids = [...new Set(parseResult.data.exceptionIds)];

    const exceptions = this.bankingRepo.findExceptionItemsByIds
      ? await this.bankingRepo.findExceptionItemsByIds(tenantId, ids)
      : (
          await Promise.all(ids.map((id) => this.bankingRepo.findExceptionItemById(tenantId, id)))
        ).filter((e): e is ExceptionItemEntity => !!e);
    const proposalIds = [
      ...new Set(
        exceptions
          .filter((e) => e.entityType === 'PROPOSAL' && e.entityId && e.status !== 'OPEN')
          .map((e) => e.entityId),
      ),
    ];
    const proposals = this.bankingRepo.findProposalsByIds
      ? await this.bankingRepo.findProposalsByIds(tenantId, proposalIds)
      : (
          await Promise.all(
            proposalIds.map((id) => this.bankingRepo.findProposalById(tenantId, id)),
          )
        ).filter((p): p is ProposalEntity => !!p);
    const proposalById = new Map(proposals.map((p) => [p.id, p]));
    const txIds = [...new Set(proposals.map((p) => p.bankTransactionId))];
    const transactions = this.bankingRepo.findBankTransactionsByIds
      ? await this.bankingRepo.findBankTransactionsByIds(tenantId, txIds)
      : (
          await Promise.all(
            txIds.map((id) => this.bankingRepo.findBankTransactionById(tenantId, id)),
          )
        ).filter((t): t is BankTransactionEntity => !!t);
    const txById = new Map(transactions.map((t) => [t.id, t]));

    type UndoRow = {
      exceptionId: string;
      proposal: ProposalEntity;
      tx?: BankTransactionEntity;
      journalEntryId?: string;
    };
    const undoRows: UndoRow[] = [];
    let failedCount = 0;
    for (const exc of exceptions) {
      if (exc.status === 'OPEN') {
        continue;
      }
      const proposal = exc.entityId ? proposalById.get(exc.entityId) : undefined;
      if (!proposal) {
        failedCount++;
        continue;
      }
      const tx = txById.get(proposal.bankTransactionId);
      if (exc.status === 'RESOLVED' && proposal.status === 'APPROVED') {
        undoRows.push({
          exceptionId: exc.id,
          proposal,
          tx,
          journalEntryId: proposal.postedJournalEntryId,
        });
      } else if (
        (exc.status === 'DISMISSED' && proposal.status === 'REJECTED') ||
        proposal.status === 'PROPOSED'
      ) {
        undoRows.push({ exceptionId: exc.id, proposal, tx });
      }
    }
    // Rows whose journal id only lives on the reconciliation link.
    const missingJournal = undoRows.filter(
      (r) => !r.journalEntryId && r.tx && r.proposal.status === 'APPROVED',
    );
    if (missingJournal.length > 0 && this.bankingRepo.findReconciliationsByTransactionIds) {
      const recons = await this.bankingRepo.findReconciliationsByTransactionIds(
        tenantId,
        missingJournal.map((r) => r.tx!.id),
      );
      const byTx = new Map(recons.map((r) => [r.bankTransactionId, r.journalEntryId]));
      for (const row of missingJournal) {
        row.journalEntryId = byTx.get(row.tx!.id);
      }
    }

    const reversals = undoRows.filter((r) => r.journalEntryId);
    if (reversals.length > 0) {
      await this.ledgerService.reverseJournalEntries(
        tenantId,
        userId,
        reversals.map((r) => ({
          entryId: r.journalEntryId!,
          reason: `Undo recorded transaction: ${r.tx?.rawDescription || r.proposal.id}`,
          reversalDate: r.tx?.transactionDate,
        })),
      );
    }

    // Give back invoice amounts, aggregated per invoice.
    const invoiceGiveBack = new Map<string, bigint>();
    for (const row of undoRows) {
      if (row.proposal.invoiceId && row.proposal.status === 'APPROVED') {
        invoiceGiveBack.set(
          row.proposal.invoiceId,
          (invoiceGiveBack.get(row.proposal.invoiceId) ?? 0n) + row.proposal.amountCents,
        );
      }
    }
    for (const [invoiceId, amount] of invoiceGiveBack) {
      await this.restoreInvoiceDue(tenantId, invoiceId, amount);
    }

    const undoTxIds = undoRows.map((r) => r.tx?.id).filter((v): v is string => !!v);
    if (this.bankingRepo.deleteReconciliationsByTransactionIds) {
      await this.bankingRepo.deleteReconciliationsByTransactionIds(tenantId, undoTxIds);
    } else {
      for (const id of undoTxIds) {
        await this.bankingRepo.deleteReconciliationByTransactionId(tenantId, id);
      }
    }
    if (this.bankingRepo.updateTransactionStatuses) {
      await this.bankingRepo.updateTransactionStatuses(tenantId, undoTxIds, 'PROPOSED');
    } else {
      for (const id of undoTxIds) {
        await this.bankingRepo.updateTransactionStatus(tenantId, id, 'PROPOSED');
      }
    }
    const undoProposalIds = undoRows.map((r) => r.proposal.id);
    if (this.bankingRepo.updateProposalsStatusBulk) {
      await this.bankingRepo.updateProposalsStatusBulk(tenantId, undoProposalIds, 'PROPOSED', {
        clearPostedJournalEntry: true,
      });
    } else {
      for (const id of undoProposalIds) {
        await this.bankingRepo.updateProposalStatus(tenantId, id, 'PROPOSED', {
          clearPostedJournalEntry: true,
        });
      }
    }
    const undoExceptionIds = undoRows.map((r) => r.exceptionId);
    if (this.bankingRepo.updateExceptionStatuses) {
      await this.bankingRepo.updateExceptionStatuses(tenantId, undoExceptionIds, 'OPEN');
    } else {
      for (const id of undoExceptionIds) {
        await this.bankingRepo.updateExceptionStatus(tenantId, id, 'OPEN');
      }
    }

    if (undoRows.length > 0) {
      await this.auditService.recordEvent({
        tenantId,
        action: 'EXCEPTION_RESOLUTIONS_UNDONE_BULK',
        entityType: 'EXCEPTION_ITEM',
        entityId: undoExceptionIds[0]!,
        actorType: 'USER',
        actorId: userId,
        newState: { undoneCount: undoRows.length },
      });
    }
    return { undoneCount: undoRows.length, failedCount };
  }

  async batchResolveExceptions(
    tenantId: string,
    userId: string,
    rawDto: BatchResolveExceptionsInput,
  ): Promise<{
    resolvedCount: number;
    failedCount: number;
    results: Array<{ id: string; success: boolean; error?: string }>;
  }> {
    const parseResult = batchResolveExceptionsSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Batch exception resolution validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;
    if (dto.status === 'RESOLVED') {
      const result = await this.resolveExceptionGroups(tenantId, userId, {
        groups: [
          {
            payee: 'Batch',
            accountCode: dto.accountCode,
            exceptionIds: dto.exceptionIds,
            categoryChosenByUser: dto.categoryChosenByUser,
          },
        ],
        rememberRule: false,
      });
      const resolvedSet = new Set(result.resolvedExceptionIds);
      return {
        resolvedCount: result.resolvedCount,
        failedCount: result.failedCount,
        results: dto.exceptionIds.map((id) => ({
          id,
          success: resolvedSet.has(id),
          ...(resolvedSet.has(id) ? {} : { error: 'Row was not recorded' }),
        })),
      };
    }
    const results: Array<{ id: string; success: boolean; error?: string }> = [];
    let resolvedCount = 0;
    let failedCount = 0;

    for (const exceptionId of dto.exceptionIds) {
      try {
        await this.resolveException(tenantId, userId, exceptionId, {
          status: dto.status,
          resolutionNotes: dto.resolutionNotes,
          accountCode: dto.categoryChosenByUser ? dto.accountCode : undefined,
        });
        results.push({ id: exceptionId, success: true });
        resolvedCount++;
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : 'Resolution failed';
        this.logger.warn(`Failed to resolve exception ${exceptionId} in batch: ${errorMsg}`);
        results.push({ id: exceptionId, success: false, error: errorMsg });
        failedCount++;
      }
    }

    return {
      resolvedCount,
      failedCount,
      results,
    };
  }

  // --- Pattern bulk approve (23 Dec 2026) ---
  // First statement: almost every payee name is new, so remembering
  // names does not help. Approve by pattern instead:
  //   money in under limit  -> Sales
  //   money out under limit -> picked expense category
  //   own name / own transfer -> Personal
  // The client sends only pattern + limit + currency (+ expense
  // category). The server re-selects matching OPEN rows for this
  // tenant and runs the same guards as smart bulk. Big rows, danger
  // types (duplicate / totals / unassigned), other currencies and
  // other tenants are never included. A danger suggestion (e.g.
  // Retained Earnings) is never posted to — the pattern category the
  // user picked is what gets recorded. Own-name rows are kept out of
  // Sales/Expense so patterns never overlap.

  private static readonly PATTERN_UNSAFE_TYPES = new Set([
    'DUPLICATE',
    'DUPLICATE_TRANSACTION',
    'DUPLICATE_STATEMENT',
    'OUT_OF_BALANCE_TRANSACTION',
    'INVOICE_TOTAL_MISMATCH',
    'UNASSIGNED_STATEMENT',
    'AI_FAILURE',
    'AI_TIMEOUT',
  ]);

  /** Lowercase word tokens, company suffixes removed. */
  private normalizeNameTokens(name: string): string[] {
    const suffixes = new Set([
      'sdn',
      'bhd',
      'berhad',
      'llc',
      'ltd',
      'limited',
      'inc',
      'corp',
      'company',
      'co',
    ]);
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((t) => t.length > 0 && !suffixes.has(t));
  }

  /**
   * Own-name match: payee equals company/owner name, or every word of
   * the shorter name appears in the longer (whole words only, so
   * "Ali" never matches "Alice"). Short names need 5+ letters total.
   */
  private isOwnName(payee: string, ownNames: string[]): boolean {
    const payeeTokens = this.normalizeNameTokens(payee);
    if (payeeTokens.length === 0) {
      return false;
    }
    const payeeSet = new Set(payeeTokens);
    for (const own of ownNames) {
      const ownTokens = this.normalizeNameTokens(own);
      if (ownTokens.length === 0 || ownTokens.join('').length < 5) {
        continue;
      }
      if (ownTokens.every((t) => payeeSet.has(t))) {
        return true;
      }
      const ownSet = new Set(ownTokens);
      if (payeeTokens.join('').length >= 5 && payeeTokens.every((t) => ownSet.has(t))) {
        return true;
      }
    }
    return false;
  }

  /** Company legal name + member names, when tenant data is available. */
  private async ownNamesForTenant(tenantId: string): Promise<{ names: string[]; known: boolean }> {
    if (!this.tenantRepo) {
      return { names: [], known: false };
    }
    try {
      const [tenant, members] = await Promise.all([
        this.tenantRepo.findTenantById(tenantId),
        this.tenantRepo.listTenantMembers(tenantId),
      ]);
      const names = [
        ...(tenant?.legalName ? [tenant.legalName] : []),
        ...members
          .map((m) => m.user?.fullName)
          .filter((n): n is string => !!n && n.trim().length > 0),
      ];
      return { names, known: names.length > 0 };
    } catch (err) {
      this.logger.warn(`Could not load own names for pattern bulk: ${err}`);
      return { names: [], known: false };
    }
  }

  /**
   * Select every OPEN row under the limit that a pattern may take.
   * Pages through all open rows (first statements can have 10k+),
   * bulk-reading proposals/transactions per page. Amount, direction
   * and currency come from the proposal/transaction/bank account on
   * the server — never from the client.
   */
  private async selectPatternBulkRows(
    tenantId: string,
    maxAmountCents: number,
    search?: string,
  ): Promise<{ rows: PatternBulkRow[]; ownNameKnown: boolean; truncated: boolean }> {
    const { names: ownNames, known: ownNameKnown } = await this.ownNamesForTenant(tenantId);
    const bankAccounts = await this.bankingRepo.listBankAccounts(tenantId);
    const currencyByAccountId = new Map(
      bankAccounts.map((a) => [a.id, (a.currency || '').toUpperCase()]),
    );
    const maxCents = BigInt(maxAmountCents);
    const rows: PatternBulkRow[] = [];
    const pageSize = 1000;
    // Safety stop far above real first statements (13,751 rows seen).
    const maxScan = 30000;
    let offset = 0;
    while (offset < maxScan) {
      const page = await this.bankingRepo.listExceptionItems(tenantId, {
        status: 'OPEN',
        limit: pageSize,
        offset,
        // Pattern follows the top search, same as groups and list:
        // searching DUITNOW must never approve non-DUITNOW rows.
        search: search?.trim() || undefined,
      });
      if (page.length === 0) {
        break;
      }
      offset += page.length;
      const candidates = page.filter(
        (e) =>
          e.entityType === 'PROPOSAL' &&
          !!e.entityId &&
          !BankProcessingService.PATTERN_UNSAFE_TYPES.has(e.exceptionType),
      );
      if (candidates.length > 0) {
        const proposalIds = [...new Set(candidates.map((e) => e.entityId))];
        const proposals = this.bankingRepo.findProposalsByIds
          ? await this.bankingRepo.findProposalsByIds(tenantId, proposalIds)
          : (
              await Promise.all(
                proposalIds.map((id) => this.bankingRepo.findProposalById(tenantId, id)),
              )
            ).filter((p): p is ProposalEntity => !!p);
        const proposalById = new Map(proposals.map((p) => [p.id, p]));
        const txIds = [
          ...new Set(
            proposals.filter((p) => p.status === 'PROPOSED').map((p) => p.bankTransactionId),
          ),
        ];
        const transactions = this.bankingRepo.findBankTransactionsByIds
          ? await this.bankingRepo.findBankTransactionsByIds(tenantId, txIds)
          : (
              await Promise.all(
                txIds.map((id) => this.bankingRepo.findBankTransactionById(tenantId, id)),
              )
            ).filter((t): t is BankTransactionEntity => !!t);
        const txById = new Map(transactions.map((t) => [t.id, t]));

        for (const exc of candidates) {
          const proposal = proposalById.get(exc.entityId);
          if (!proposal || proposal.status !== 'PROPOSED') {
            continue;
          }
          const tx = txById.get(proposal.bankTransactionId);
          if (!tx) {
            continue;
          }
          const amountCents = proposal.amountCents;
          // Under the limit only. Big rows (>= limit) stay one by one.
          if (amountCents <= 0n || amountCents >= maxCents) {
            continue;
          }
          const proposed = exc.proposedResolution as Record<string, unknown> | undefined;
          const currency =
            currencyByAccountId.get(tx.bankAccountId) ||
            String(proposed?.currency || '').toUpperCase();
          if (!currency) {
            continue; // Unknown currency: never mix, never guess.
          }
          const isOutflow = tx.direction === 'DEBIT' || tx.signedAmountCents < 0n;
          rows.push({
            exceptionId: exc.id,
            direction: isOutflow ? 'OUTFLOW' : 'INFLOW',
            currency,
            amountCents,
            ownName: this.isOwnName(cleanBankPayee(tx.rawDescription), ownNames),
          });
        }
      }
      if (page.length < pageSize) {
        break;
      }
    }
    // Scan cap hit: counts are a floor, not the full truth. Say so
    // instead of silently under-counting (pattern cap, round 2).
    let truncated = false;
    if (offset >= maxScan) {
      const extra = await this.bankingRepo.listExceptionItems(tenantId, {
        status: 'OPEN',
        limit: 1,
        offset: maxScan,
        search: search?.trim() || undefined,
      });
      truncated = extra.length > 0;
    }
    return { rows, ownNameKnown, truncated };
  }

  private patternRowsFor(
    rows: PatternBulkRow[],
    pattern: PatternBulkPattern,
    currency?: string,
  ): PatternBulkRow[] {
    return rows.filter((r) => {
      if (currency && r.currency !== currency) {
        return false;
      }
      if (pattern === 'MONEY_IN_SALES') {
        return r.direction === 'INFLOW' && !r.ownName;
      }
      if (pattern === 'MONEY_OUT_EXPENSE') {
        return r.direction === 'OUTFLOW' && !r.ownName;
      }
      return r.ownName; // OWN_NAME_PERSONAL: money in or out
    });
  }

  /** Counts + totals per pattern and currency, before any confirm. */
  async getPatternBulkPreview(
    tenantId: string,
    rawDto: PatternBulkPreviewInput,
  ): Promise<{
    maxAmountCents: number;
    ownNameKnown: boolean;
    truncated: boolean;
    maxRowsPerApprove: number;
    patterns: Array<{
      pattern: PatternBulkPattern;
      currency: string;
      count: number;
      totalAmountCents: string;
      profitEffectCents: string;
      batchCount: number;
      batchTotalAmountCents: string;
    }>;
  }> {
    const parseResult = patternBulkPreviewSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Pattern preview validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const { maxAmountCents, search } = parseResult.data;
    const { rows, ownNameKnown, truncated } = await this.selectPatternBulkRows(
      tenantId,
      maxAmountCents,
      search,
    );
    const patterns: PatternBulkPattern[] = [
      'MONEY_IN_SALES',
      'MONEY_OUT_EXPENSE',
      'OWN_NAME_PERSONAL',
    ];
    const result = [];
    for (const pattern of patterns) {
      const byCurrency = new Map<string, PatternBulkRow[]>();
      for (const row of this.patternRowsFor(rows, pattern)) {
        const list = byCurrency.get(row.currency) ?? [];
        list.push(row);
        byCurrency.set(row.currency, list);
      }
      for (const [currency, list] of [...byCurrency.entries()].sort()) {
        const total = list.reduce((sum, r) => sum + r.amountCents, 0n);
        const batch = list.slice(0, PATTERN_BULK_MAX_ROWS);
        const batchTotal = batch.reduce((sum, r) => sum + r.amountCents, 0n);
        result.push({
          pattern,
          currency,
          count: list.length,
          totalAmountCents: total.toString(),
          profitEffectCents:
            pattern === 'MONEY_IN_SALES'
              ? batchTotal.toString()
              : pattern === 'MONEY_OUT_EXPENSE'
                ? (-batchTotal).toString()
                : '0',
          batchCount: batch.length,
          batchTotalAmountCents: batchTotal.toString(),
        });
      }
    }
    return {
      maxAmountCents,
      ownNameKnown,
      truncated,
      maxRowsPerApprove: PATTERN_BULK_MAX_ROWS,
      patterns: result,
    };
  }

  /**
   * Approve one pattern in one call. Server re-selects the rows, then
   * reuses the fast bulk journal writes with the same direction /
   * category / danger guards. At most PATTERN_BULK_MAX_ROWS rows per
   * approve; the rest stay open for the next round and are reported.
   * Names are NOT learned as rules — every name is different, and a
   * learned rule could mis-post a future big row from the same name.
   */
  async resolvePatternBulk(
    tenantId: string,
    userId: string,
    rawDto: ResolvePatternBulkInput,
  ): Promise<{
    resolvedCount: number;
    failedCount: number;
    resolvedExceptionIds: string[];
    totalAmountCents: string;
    remainingCount: number;
    message: string;
  }> {
    const parseResult = resolvePatternBulkSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Pattern approve validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;
    this.requirePostingEnabled();
    const currency = dto.currency.toUpperCase();

    // Category is fixed by pattern on the server. A client cannot
    // turn Sales into an expense, or Expense into Personal/Sales.
    let accountCode: string;
    if (dto.pattern === 'MONEY_IN_SALES') {
      if (dto.accountCode && dto.accountCode !== '4010') {
        throw new ValidationError(
          'Money in under the limit is approved as Sales only. Nothing was recorded.',
        );
      }
      accountCode = '4010';
    } else if (dto.pattern === 'OWN_NAME_PERSONAL') {
      if (dto.accountCode && dto.accountCode !== '3020') {
        throw new ValidationError(
          'Own-name rows are approved as Personal only. Nothing was recorded.',
        );
      }
      accountCode = '3020';
    } else {
      if (!dto.accountCode) {
        throw new ValidationError('Pick what it was for first. Nothing was recorded.');
      }
      const picked =
        (await this.ledgerService.findAccountByCode(tenantId, dto.accountCode)) ??
        (await this.ensurePickedCategory(tenantId, dto.accountCode));
      if (
        !picked ||
        picked.classification !== 'EXPENSE' ||
        this.isDangerBulkCategory(picked.name, picked.accountCode)
      ) {
        throw new ValidationError('Pick what it was for (money out). Nothing was recorded.');
      }
      accountCode = dto.accountCode;
    }

    const { rows, truncated } = await this.selectPatternBulkRows(
      tenantId,
      dto.maxAmountCents,
      dto.search,
    );
    const matching = this.patternRowsFor(rows, dto.pattern, currency);
    const batch = matching.slice(0, PATTERN_BULK_MAX_ROWS);
    const remainingCount = matching.length - batch.length;
    if (batch.length === 0) {
      return {
        resolvedCount: 0,
        failedCount: 0,
        resolvedExceptionIds: [],
        totalAmountCents: '0',
        remainingCount: 0,
        message: 'No rows match this pattern now. Nothing was recorded.',
      };
    }

    // One group per direction (Personal can hold money in + out);
    // never mix directions or currencies inside a group.
    const label =
      dto.pattern === 'MONEY_IN_SALES'
        ? 'Pattern: money in as Sales'
        : dto.pattern === 'MONEY_OUT_EXPENSE'
          ? 'Pattern: money out as Expense'
          : 'Pattern: own name as Personal';
    const groups = (['INFLOW', 'OUTFLOW'] as const)
      .map((direction) => ({
        payee: label,
        accountCode,
        exceptionIds: batch.filter((r) => r.direction === direction).map((r) => r.exceptionId),
        categoryChosenByUser: true,
      }))
      .filter((g) => g.exceptionIds.length > 0);

    const result = await this.resolveExceptionGroups(tenantId, userId, {
      groups,
      rememberRule: false,
    });
    const total = batch.reduce((sum, r) => sum + r.amountCents, 0n);
    return {
      resolvedCount: result.resolvedCount,
      failedCount: result.failedCount,
      resolvedExceptionIds: result.resolvedExceptionIds,
      totalAmountCents: total.toString(),
      remainingCount,
      message:
        (remainingCount > 0
          ? `Approved ${result.resolvedCount.toLocaleString()} rows. ${remainingCount.toLocaleString()} more match this pattern — approve again for the next round.`
          : `Approved ${result.resolvedCount.toLocaleString()} rows.`) +
        (truncated
          ? ' Your review list is very large, so more matching rows may appear after this round.'
          : ''),
    };
  }

  // --- Exception Clustering & Smart Resolution ---
  async getExceptionClusters(
    tenantId: string,
    search?: string,
  ): Promise<
    Array<{
      payee: string;
      count: number;
      totalAmountCents: string;
      currency: string;
      direction: 'INFLOW' | 'OUTFLOW';
      suggestedCategory: string;
      suggestedAccountCode?: string;
      suggestedAccountId?: string;
      averageConfidence: number;
      minConfidence: number;
      bulkSafe: boolean;
      bulkBlockReason?: string;
      exceptionIds: string[];
      rowAmountsCents: string[];
      amountsTruncated: boolean;
    }>
  > {
    // Page through all open rows (cap 30,000 like pattern bulk):
    // stopping at 3,000 silently hid groups on a first statement.
    const openExceptions: ExceptionItemEntity[] = [];
    const seenExceptionIds = new Set<string>();
    for (let offset = 0; offset < 30000; offset += 3000) {
      const page = await this.bankingRepo.listExceptionItems(tenantId, {
        status: 'OPEN',
        limit: 3000,
        offset,
        // Same search fields as the exceptions list, so groups and
        // list agree (e.g. top search DUITNOW groups DUITNOW rows).
        search: search?.trim() || undefined,
      });
      for (const exc of page) {
        if (!seenExceptionIds.has(exc.id)) {
          seenExceptionIds.add(exc.id);
          openExceptions.push(exc);
        }
      }
      if (page.length < 3000) {
        break;
      }
    }
    if (openExceptions.length === 0) {
      return [];
    }

    const accounts = await this.ledgerService.listAccounts(tenantId);
    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    const unsafeTypes = new Set([
      'DUPLICATE',
      'DUPLICATE_TRANSACTION',
      'DUPLICATE_STATEMENT',
      'OUT_OF_BALANCE_TRANSACTION',
      'INVOICE_TOTAL_MISMATCH',
      'UNASSIGNED_STATEMENT',
      'AI_FAILURE',
      'AI_TIMEOUT',
    ]);

    type ClusterAcc = {
      payee: string;
      count: number;
      totalAmountCents: bigint;
      currency: string;
      direction: 'INFLOW' | 'OUTFLOW';
      suggestedAccountId?: string;
      suggestedAccountCode?: string;
      suggestedCategory?: string;
      confidenceSum: number;
      minConfidence: number;
      exceptionIds: string[];
      rowAmounts: Set<string>;
      amountsTruncated: boolean;
    };
    const clusterMap = new Map<string, ClusterAcc>();

    for (const exc of openExceptions) {
      if (unsafeTypes.has(exc.exceptionType)) {
        continue;
      }
      let rawText = '';
      if (Array.isArray(exc.evidence)) {
        for (const ev of exc.evidence) {
          if (ev && typeof ev === 'object' && 'rawDescription' in ev) {
            rawText = String((ev as Record<string, unknown>).rawDescription);
            break;
          }
          if (ev && typeof ev === 'object' && 'matchedValue' in ev) {
            rawText = String((ev as Record<string, unknown>).matchedValue);
            break;
          }
        }
      }
      const payee = cleanBankPayee(rawText || exc.reason);
      const proposed = exc.proposedResolution as Record<string, unknown> | undefined;
      const amountCents = BigInt(String(proposed?.amountCents || '0').replace(/\D/g, '') || '0');
      const currency = String(proposed?.currency || 'USD');
      const direction: 'INFLOW' | 'OUTFLOW' = String(proposed?.signedAmountCents || '0').startsWith(
        '-',
      )
        ? 'OUTFLOW'
        : 'INFLOW';
      const targetAccountId = (
        direction === 'OUTFLOW'
          ? proposed?.suggestedDebitAccountId
          : proposed?.suggestedCreditAccountId
      ) as string | undefined;
      const targetAccount = targetAccountId ? accountMap.get(String(targetAccountId)) : undefined;
      const confMatch = exc.reason.match(/Confidence:\s*(\d+)%/i);
      // Unknown confidence is 0, never invented: it blocks 1-tap bulk.
      const confidence = confMatch ? Number(confMatch[1]) / 100 : 0;

      // Never mix money in/out, currencies, or categories in one group.
      const key = [
        payee.toLowerCase(),
        direction,
        currency,
        targetAccount?.id || 'no-category',
      ].join('|');
      const existing = clusterMap.get(key);
      if (existing) {
        existing.count++;
        existing.totalAmountCents += amountCents;
        existing.confidenceSum += confidence;
        existing.minConfidence = Math.min(existing.minConfidence, confidence);
        existing.exceptionIds.push(exc.id);
        if (existing.rowAmounts.size < 50) {
          existing.rowAmounts.add(amountCents.toString());
        } else if (!existing.rowAmounts.has(amountCents.toString())) {
          existing.amountsTruncated = true;
        }
      } else {
        clusterMap.set(key, {
          payee,
          count: 1,
          totalAmountCents: amountCents,
          currency,
          direction,
          suggestedAccountId: targetAccount?.id,
          suggestedAccountCode: targetAccount?.accountCode,
          suggestedCategory: targetAccount?.name,
          confidenceSum: confidence,
          minConfidence: confidence,
          exceptionIds: [exc.id],
          rowAmounts: new Set([amountCents.toString()]),
          amountsTruncated: false,
        });
      }
    }

    return Array.from(clusterMap.values())
      .map((c) => {
        const danger = this.isDangerBulkCategory(c.suggestedCategory, c.suggestedAccountCode);
        const bulkSafe = !danger && c.minConfidence >= 0.9;
        return {
          payee: c.payee,
          count: c.count,
          totalAmountCents: c.totalAmountCents.toString(),
          currency: c.currency,
          direction: c.direction,
          suggestedCategory: c.suggestedCategory || 'No category yet',
          suggestedAccountCode: c.suggestedAccountCode,
          suggestedAccountId: c.suggestedAccountId,
          averageConfidence: Math.round((c.confidenceSum / c.count) * 100) / 100,
          minConfidence: Math.round(c.minConfidence * 100) / 100,
          bulkSafe,
          bulkBlockReason: bulkSafe
            ? undefined
            : danger
              ? 'Suggested category is not safe for group approve. Pick what it was for first.'
              : 'Not sure enough for group approve (needs 90%+ on every row). Pick a category first.',
          exceptionIds: c.exceptionIds,
          rowAmountsCents: [...c.rowAmounts],
          amountsTruncated: c.amountsTruncated,
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);
  }

  async resolveExceptionCluster(
    tenantId: string,
    userId: string,
    rawDto: ResolveExceptionClusterInput,
  ): Promise<{
    resolvedCount: number;
    failedCount: number;
    payee: string;
    action: string;
    ruleRemembered: boolean;
    resolvedExceptionIds: string[];
  }> {
    const parseResult = resolveExceptionClusterSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Resolve cluster validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;
    if (dto.action === 'APPROVE') {
      this.requirePostingEnabled();
    }

    let targetExceptionIds = dto.exceptionIds;
    if (!targetExceptionIds || targetExceptionIds.length === 0) {
      const clusters = await this.getExceptionClusters(tenantId);
      const match = clusters.find((c) => c.payee.toLowerCase() === dto.payee.toLowerCase());
      targetExceptionIds = match ? match.exceptionIds : [];
    }

    if (dto.action === 'APPROVE') {
      // Fast path: bulk reads/writes, balance once per account+month.
      const result = await this.resolveExceptionGroups(tenantId, userId, {
        groups: [
          {
            payee: dto.payee,
            accountId: dto.accountId,
            accountCode: dto.accountCode,
            exceptionIds: targetExceptionIds,
            categoryChosenByUser: dto.categoryChosenByUser,
          },
        ],
        rememberRule: dto.rememberRule,
      });
      return { ...result, payee: dto.payee, action: dto.action };
    }

    let resolvedCount = 0;
    let failedCount = 0;
    const resolvedExceptionIds: string[] = [];
    for (const excId of targetExceptionIds) {
      try {
        await this.resolveException(tenantId, userId, excId, {
          status: 'DISMISSED',
          resolutionNotes: `Cluster resolved for payee "${dto.payee}".`,
        });
        resolvedCount++;
        resolvedExceptionIds.push(excId);
      } catch {
        failedCount++;
      }
    }
    return {
      resolvedCount,
      failedCount,
      payee: dto.payee,
      action: dto.action,
      ruleRemembered: false,
      resolvedExceptionIds,
    };
  }

  // --- Queries ---
  async listStatements(tenantId: string, bankAccountId?: string): Promise<BankStatementEntity[]> {
    return this.bankingRepo.listBankStatements(tenantId, bankAccountId);
  }

  async listProposals(
    tenantId: string,
    status?: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'MODIFIED',
  ): Promise<ProposalEntity[]> {
    return this.bankingRepo.listProposals(tenantId, status);
  }

  async countTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      search?: string;
    },
  ): Promise<number> {
    if (this.bankingRepo.countTransactions) {
      return this.bankingRepo.countTransactions(tenantId, options);
    }
    const all = await this.bankingRepo.listTransactions(tenantId, options);
    return all.length;
  }

  async aggregateTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      search?: string;
    },
  ) {
    if (this.bankingRepo.aggregateTransactions) {
      return this.bankingRepo.aggregateTransactions(tenantId, options);
    }
    const all = await this.bankingRepo.listTransactions(tenantId, options);
    let inflow = 0n;
    let outflow = 0n;
    let reconciled = 0;
    for (const t of all) {
      if (t.signedAmountCents >= 0n) {
        inflow += t.signedAmountCents;
      } else {
        outflow += -t.signedAmountCents;
      }
      if (t.status === 'RECONCILED') {
        reconciled += 1;
      }
    }
    return {
      totalCount: all.length,
      inflowCents: inflow,
      outflowCents: outflow,
      netCents: inflow - outflow,
      reconciledCount: reconciled,
    };
  }

  async listTransactions(
    tenantId: string,
    options?: {
      bankAccountId?: string;
      status?: BankTransactionStatus;
      statuses?: BankTransactionStatus[];
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
      search?: string;
    },
  ): Promise<BankTransactionEntity[]> {
    return this.bankingRepo.listTransactions(tenantId, options);
  }

  /** Undo approval by bank transaction id (for All-rows Undo button). */
  async undoTransactionApproval(tenantId: string, userId: string, transactionId: string) {
    const proposal = await this.bankingRepo.findProposalByTransactionId(tenantId, transactionId);
    if (!proposal) {
      throw new NotFoundError('Proposal', transactionId);
    }
    let exc = await this.bankingRepo.findExceptionByEntity?.(tenantId, 'PROPOSAL', proposal.id);
    if (!exc) {
      if (proposal.status !== 'APPROVED' && proposal.status !== 'REJECTED') {
        // Calm answer, not an error: row is still waiting for OK.
        const tx = await this.bankingRepo.findBankTransactionById(
          tenantId,
          proposal.bankTransactionId,
        );
        exc = await this.bankingRepo.createExceptionItem({
          tenantId,
          entityType: 'PROPOSAL',
          entityId: proposal.id,
          exceptionType: 'EXTRACTION_UNCERTAIN',
          severity: 'MEDIUM',
          reason: 'Waiting for your OK.',
          evidence: [
            {
              source: 'TRANSACTION_CONTEXT',
              rawMemo: tx?.rawDescription,
              amountCents: tx?.amountCents.toString(),
              signedAmountCents: tx?.signedAmountCents.toString(),
              transactionDate: tx?.transactionDate,
            },
          ],
          proposedResolution: { proposalId: proposal.id },
        });
        return {
          exception: exc,
          undone: false,
          message: 'Already back in your review list.',
          remainingCount: await this.countExceptions(tenantId, { status: 'OPEN' }),
        };
      }
      // Done row with no review card: older uploads auto-recorded
      // some rows, so no card was ever made and Undo said "no
      // approval to undo" (PR46 retest). Make the card, mark it
      // recorded, then undo through the normal path.
      const tx = await this.bankingRepo.findBankTransactionById(
        tenantId,
        proposal.bankTransactionId,
      );
      exc = await this.bankingRepo.createExceptionItem({
        tenantId,
        entityType: 'PROPOSAL',
        entityId: proposal.id,
        exceptionType: 'EXTRACTION_UNCERTAIN',
        severity: 'MEDIUM',
        reason: 'Recorded before review cards existed. Undo puts it back for your OK.',
        evidence: [
          {
            source: 'TRANSACTION_CONTEXT',
            rawMemo: tx?.rawDescription,
            amountCents: tx?.amountCents.toString(),
            signedAmountCents: tx?.signedAmountCents.toString(),
            transactionDate: tx?.transactionDate,
          },
        ],
        proposedResolution: { proposalId: proposal.id },
      });
      exc = await this.bankingRepo.updateExceptionStatus(
        tenantId,
        exc.id,
        proposal.status === 'REJECTED' ? 'DISMISSED' : 'RESOLVED',
        userId,
      );
    }
    return this.undoExceptionResolution(tenantId, userId, exc.id);
  }

  async getStatementUploadResult(
    tenantId: string,
    statementId: string,
  ): Promise<{
    statement: BankStatementEntity;
    transactions: BankTransactionEntity[];
    proposals: ProposalEntity[];
    exceptions: ExceptionItemEntity[];
    lineCount: number;
    proposalsCount: number;
    exceptionsCount: number;
  } | null> {
    const statement = await this.bankingRepo.findBankStatementById(tenantId, statementId);
    if (!statement) {
      return null;
    }
    const metadata = (statement.metadata || {}) as Record<string, unknown>;
    const lineCount = (metadata.transactionCount as number) || 0;
    const proposalsCount = (metadata.proposalsCount as number) || lineCount;
    const exceptionsCount = (metadata.exceptionsCount as number) || 0;

    return {
      statement,
      transactions: [],
      proposals: [],
      exceptions: [],
      lineCount,
      proposalsCount,
      exceptionsCount,
    };
  }

  async findRecentStatement(
    tenantId: string,
    fileName?: string,
  ): Promise<BankStatementEntity | null> {
    const statements = await this.bankingRepo.listBankStatements(tenantId);
    if (!statements || statements.length === 0) {
      return null;
    }
    if (fileName) {
      const match = statements.find((s) => s.fileName === fileName);
      if (match) {
        return match;
      }
    }
    return statements[0] || null;
  }
}
