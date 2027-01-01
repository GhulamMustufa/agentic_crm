import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { AuthorizationError, ValidationError } from '../../../core/errors/app-error';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { OBJECT_STORAGE_TOKEN, type IObjectStorage } from '../../../core/storage/storage.service';
import {
  TENANT_REPOSITORY_TOKEN,
  type ITenantRepository,
} from '../domain/tenant.repository.interface';

/** Children first. Company, users, memberships, settings, chart stay.
 * Learned rules (counterparty default category) and approvals
 * (proposal/exception/reconciled/journal) go. Audit history STAYS:
 * it is the hash-chained record of what happened (round 2 safe
 * default; deleting it needs Ghulam's explicit decision). */
export const CLEAR_ORDER = [
  'paymentAllocation',
  'payment',
  'invoiceLine',
  'invoice',
  'reconciledTransaction',
  'proposal',
  'bankingExceptionItem',
  'bankTransaction',
  'bankStatement',
  'bankAccount',
  'journalEntryLine',
  'journalEntry',
  'accountMonthlyBalance',
  'transaction',
  'exception',
  'counterparty',
  'payrollItem',
  'payrollRun',
  'compensationConfig',
  'employee',
  'inventoryAlert',
  'stockMovement',
  'stockBatch',
  'product',
] as const;

export function validateClearConfirm(
  companyName: string,
  typedName?: string,
  phrase?: string,
): string | null {
  if ((typedName || '').trim() !== companyName) {
    return 'Type the exact company name to confirm. Nothing was deleted.';
  }
  if ((phrase || '').trim() !== 'CLEAR ALL DATA') {
    return 'Also type CLEAR ALL DATA to confirm. Nothing was deleted.';
  }
  return null;
}

@Injectable()
export class WorkspaceClearService {
  private readonly logger = new Logger(WorkspaceClearService.name);
  constructor(
    private readonly prisma: PrismaService,
    @Inject(TENANT_REPOSITORY_TOKEN) private readonly tenantRepo: ITenantRepository,
    @Optional() @Inject(OBJECT_STORAGE_TOKEN) private readonly storage?: IObjectStorage,
  ) {}

  /** Fast check before queueing: owner + exact confirm words. */
  async assertCanClear(
    tenantId: string,
    userId: string,
    confirmName?: string,
    confirmPhrase?: string,
  ): Promise<void> {
    const membership = await this.tenantRepo.findMembership(tenantId, userId);
    if (!membership || membership.roleCode !== 'OWNER') {
      throw new AuthorizationError('Only the workspace owner can clear all data.');
    }
    const tenant = await this.tenantRepo.findTenantById(tenantId);
    if (!tenant) {
      throw new ValidationError('Workspace not found. Nothing was deleted.');
    }
    const err = validateClearConfirm(tenant.legalName, confirmName, confirmPhrase);
    if (err) {
      throw new ValidationError(err);
    }
  }

  /** How long a confirmed clear may wait in the queue before the
   * owner must confirm again. Retry re-authorizes (owner-checked). */
  static readonly AUTHORIZATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

  /**
   * Run a queued clear. Confirm words were checked before queueing
   * and are never stored in Redis; here we recheck the user is
   * still OWNER at run time and the confirmation is still fresh.
   */
  async clearAllDataAuthorized(
    tenantId: string,
    userId: string,
    authorizedAt?: number,
    opts?: {
      onProgress?: (p: { percent: number; step: number; totalSteps: number }) => Promise<void>;
      shouldCancel?: () => Promise<boolean>;
    },
  ) {
    const membership = await this.tenantRepo.findMembership(tenantId, userId);
    if (!membership || membership.roleCode !== 'OWNER') {
      throw new AuthorizationError(
        'Only the workspace owner can clear all data. Nothing was deleted.',
      );
    }
    if (
      !authorizedAt ||
      !Number.isFinite(authorizedAt) ||
      Date.now() - authorizedAt > WorkspaceClearService.AUTHORIZATION_MAX_AGE_MS ||
      authorizedAt > Date.now() + 5 * 60 * 1000
    ) {
      throw new ValidationError(
        'This delete confirmation is too old. Please confirm again in Settings. Nothing was deleted.',
      );
    }
    return this.runClear(tenantId, userId, opts);
  }

  async clearAllData(
    tenantId: string,
    userId: string,
    confirmName?: string,
    confirmPhrase?: string,
    opts?: {
      onProgress?: (p: { percent: number; step: number; totalSteps: number }) => Promise<void>;
      shouldCancel?: () => Promise<boolean>;
    },
  ) {
    await this.assertCanClear(tenantId, userId, confirmName, confirmPhrase);
    return this.runClear(tenantId, userId, opts);
  }

  private async runClear(
    tenantId: string,
    userId: string,
    opts?: {
      onProgress?: (p: { percent: number; step: number; totalSteps: number }) => Promise<void>;
      shouldCancel?: () => Promise<boolean>;
    },
  ) {
    const statements = await this.prisma.bankStatement.findMany({
      where: { tenantId },
      select: { metadata: true },
    });
    const fileKeys = statements
      .map((s) => (s.metadata as { storedObjectKey?: string } | null)?.storedObjectKey)
      .filter((k): k is string => !!k && k.includes(tenantId));
    const deleted: Record<string, number> = {};
    await this.prisma.$transaction(
      async (tx) => {
        const models = tx as unknown as Record<
          string,
          { deleteMany: (a: { where: { tenantId: string } }) => Promise<{ count: number }> }
        >;
        for (let i = 0; i < CLEAR_ORDER.length; i++) {
          // Safe cancel point between steps: throwing rolls the whole
          // transaction back, so a stopped clear deletes nothing.
          if (opts?.shouldCancel && (await opts.shouldCancel())) {
            throw new Error('Stopped by you. Nothing was deleted — the clear was rolled back.');
          }
          const model = CLEAR_ORDER[i]!;
          deleted[model] = (await models[model]!.deleteMany({ where: { tenantId } })).count;
          // Progress is best-effort: a Redis hiccup must not roll
          // back a delete that is otherwise fine (round 2).
          await opts
            ?.onProgress?.({
              percent: Math.round(((i + 1) / CLEAR_ORDER.length) * 100),
              step: i + 1,
              totalSteps: CLEAR_ORDER.length,
            })
            .catch(() => undefined);
        }
        // Final cancel check before commit: a stop that landed
        // during the last step still rolls everything back.
        if (opts?.shouldCancel && (await opts.shouldCancel())) {
          throw new Error('Stopped by you. Nothing was deleted — the clear was rolled back.');
        }
      },
      { timeout: 120000 },
    );
    let filesDeleted = 0;
    for (const key of fileKeys) {
      await this.storage
        ?.deleteObject(key)
        .then(() => filesDeleted++)
        .catch(() => undefined);
    }
    this.logger.warn(`WORKSPACE CLEAR ALL tenant=${tenantId} by=${userId}`);
    return { deleted, filesDeleted };
  }
}
