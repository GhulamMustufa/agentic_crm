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

  async clearAllData(
    tenantId: string,
    userId: string,
    confirmName?: string,
    confirmPhrase?: string,
  ) {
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
        for (const model of CLEAR_ORDER) {
          deleted[model] = (await models[model]!.deleteMany({ where: { tenantId } })).count;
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
