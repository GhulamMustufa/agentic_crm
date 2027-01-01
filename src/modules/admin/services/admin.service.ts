import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { AppConfigService } from '../../../core/config/config.service';
import { AuthorizationError, NotFoundError, ValidationError } from '../../../core/errors/app-error';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AppSettingsService } from '../../../core/settings/app-settings.service';
import { OBJECT_STORAGE_TOKEN, type IObjectStorage } from '../../../core/storage/storage.service';
import { AuditService } from '../../audit/services/audit.service';

export interface AdminActor {
  userId: string;
  email: string;
}

// A workspace counts as TEST only with a clear test/demo/sample marker in its
// name/slug or a test-style owner email. "Latest Foods" must not match.
export function isTestWorkspace(name: string, slug: string, ownerEmails: string[]): boolean {
  const marker = /(^|[\s\-_])(test|demo|sample)([\s\-_]|$)/i;
  if (marker.test(name) || marker.test(slug)) {
    return true;
  }
  return ownerEmails.some((e) => /\+agentic-test@|(^|[+._-])test([+._-]|@)|@example\./i.test(e));
}

/**
 * Admin clear list is SEPARATE from owner clear-all (round 2):
 * changing one must never silently change the other. Audit history
 * stays in both (hash chain); deleting it needs an explicit call.
 */
export const ADMIN_CLEAR_ORDER = [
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

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE_TOKEN) private readonly storage: IObjectStorage,
    @Optional() settings?: AppSettingsService,
  ) {
    this.settings = settings ?? new AppSettingsService(prisma);
  }
  private readonly settings: AppSettingsService;

  private adminEmails(): string[] {
    return (this.config.get('ADMIN_EMAILS') || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
  }
  assertAdmin(actor: AdminActor): void {
    // Fail closed: no ADMIN_EMAILS set = nobody is admin.
    if (!actor?.email || !this.adminEmails().includes(actor.email.toLowerCase())) {
      throw new AuthorizationError('Admin access only');
    }
  }
  isAdminEmail(email: string): boolean {
    return this.adminEmails().includes(email.toLowerCase());
  }

  async overview(actor: AdminActor) {
    this.assertAdmin(actor);
    const [companies, users, statements, rows, suspended, invoices] = await Promise.all([
      this.prisma.tenant.count(),
      this.prisma.user.count(),
      this.prisma.bankStatement.count(),
      this.prisma.bankTransaction.count(),
      this.prisma.user.count({ where: { status: 'SUSPENDED' } }),
      this.prisma.invoice.count(),
    ]);
    // Rough estimate only (rules-first, AI on unsure rows): ~$0.02/statement.
    return {
      companies,
      users,
      statements,
      rows,
      suspendedUsers: suspended,
      invoices,
      aiCostEstimateUsd: Math.round(statements * 0.02 * 100) / 100,
    };
  }

  async listCompanies(actor: AdminActor) {
    this.assertAdmin(actor);
    const tenants = await this.prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        memberships: { include: { user: { select: { email: true } } } },
        _count: {
          select: {
            memberships: true,
            bankStatements: true,
            bankTransactions: true,
            invoices: true,
          },
        },
      },
    });
    return tenants.map((t) => ({
      id: t.id,
      name: t.legalName,
      slug: t.slug,
      status: t.status,
      currency: t.baseCurrency,
      createdAt: t.createdAt,
      members: t._count.memberships,
      statements: t._count.bankStatements,
      rows: t._count.bankTransactions,
      invoices: t._count.invoices,
      ownerEmails: t.memberships.map((m) => m.user.email),
      isTest: isTestWorkspace(
        t.legalName,
        t.slug,
        t.memberships.map((m) => m.user.email),
      ),
    }));
  }

  async listUsers(actor: AdminActor) {
    this.assertAdmin(actor);
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        email: true,
        fullName: true,
        status: true,
        isSuperadmin: true,
        createdAt: true,
        _count: { select: { memberships: true } },
      },
    });
    return users.map((u) => ({
      ...u,
      companies: u._count.memberships,
      isAdmin: this.isAdminEmail(u.email),
    }));
  }

  private async setUserStatus(
    actor: AdminActor,
    userId: string,
    confirmEmail: string,
    status: 'SUSPENDED' | 'ACTIVE',
  ) {
    this.assertAdmin(actor);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { memberships: { select: { tenantId: true } } },
    });
    if (!user) {
      throw new NotFoundError('User', userId);
    }
    if (user.id === actor.userId || this.isAdminEmail(user.email)) {
      throw new AuthorizationError('Admin accounts cannot be disabled here');
    }
    if ((confirmEmail || '').trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new ValidationError('Type the exact email to confirm. Nothing changed.');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { status } });
    if (status === 'SUSPENDED') {
      await this.prisma.userSession.updateMany({
        where: { userId, isRevoked: false },
        data: { isRevoked: true },
      });
    }
    this.logger.warn(
      `ADMIN ${status === 'SUSPENDED' ? 'DISABLE' : 'ENABLE'} user=${user.email} by=${actor.email}`,
    );
    for (const m of user.memberships ?? []) {
      await this.audit
        .log({
          tenantId: m.tenantId,
          action: status === 'SUSPENDED' ? 'ADMIN_USER_DISABLED' : 'ADMIN_USER_ENABLED',
          entityType: 'User',
          entityId: user.id,
          actorType: 'USER',
          actorId: actor.userId,
          newState: { email: user.email, status },
        })
        .catch(() => undefined);
    }
    return { id: user.id, email: user.email, status };
  }
  disableUser(actor: AdminActor, userId: string, confirmEmail: string) {
    return this.setUserStatus(actor, userId, confirmEmail, 'SUSPENDED');
  }
  enableUser(actor: AdminActor, userId: string, confirmEmail: string) {
    return this.setUserStatus(actor, userId, confirmEmail, 'ACTIVE');
  }

  private async loadTenant(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { memberships: { include: { user: { select: { email: true } } } } },
    });
    if (!tenant) {
      throw new NotFoundError('Company', tenantId);
    }
    return tenant;
  }

  /** Counts only, deletes nothing. Admin sees the size before confirming. */
  async clearPreview(actor: AdminActor, tenantId: string) {
    this.assertAdmin(actor);
    const tenant = await this.loadTenant(tenantId);
    const emails = tenant.memberships.map((m) => m.user.email);
    const where = { where: { tenantId } };
    const [statements, rows, needOk, invoices, bookEntries, files] = await Promise.all([
      this.prisma.bankStatement.count(where),
      this.prisma.bankTransaction.count(where),
      this.prisma.bankingExceptionItem.count(where),
      this.prisma.invoice.count(where),
      this.prisma.journalEntry.count(where),
      this.statementFileKeys(tenantId).then((k) => k.length),
    ]);
    return {
      id: tenantId,
      name: tenant.legalName,
      isTest: isTestWorkspace(tenant.legalName, tenant.slug, emails),
      statements,
      rows,
      needOk,
      invoices,
      bookEntries,
      files,
    };
  }

  private async statementFileKeys(tenantId: string): Promise<string[]> {
    const statements = await this.prisma.bankStatement.findMany({
      where: { tenantId },
      select: { metadata: true },
    });
    return statements
      .map((s) => (s.metadata as { storedObjectKey?: string } | null)?.storedObjectKey)
      .filter((k: string | undefined): k is string => !!k && k.includes(tenantId));
  }

  /** Deletes this tenant's data only. Company, users, chart stay. */
  private async deleteTenantData(tenantId: string) {
    const fileKeys = await this.statementFileKeys(tenantId);
    const deleted: Record<string, number> = {};
    await this.prisma.$transaction(async (tx) => {
      const models = tx as unknown as Record<
        string,
        { deleteMany: (args: { where: { tenantId: string } }) => Promise<{ count: number }> }
      >;
      for (const model of ADMIN_CLEAR_ORDER) {
        const res = await models[model]!.deleteMany({ where: { tenantId } });
        deleted[model] = res.count;
      }
    });
    // Files after DB commit, best effort; DB rows are the source of truth.
    let filesDeleted = 0;
    for (const key of fileKeys) {
      await this.storage
        .deleteObject(key)
        .then(() => filesDeleted++)
        .catch(() => undefined);
    }
    return { deleted, filesDeleted };
  }

  /**
   * Clear test data for re-testing with different statements.
   * TEST company: type company name. Real company: name + CLEAR ALL DATA.
   * Admin only. User and company stay, so the same login can upload again.
   */
  async clearTestData(
    actor: AdminActor,
    tenantId: string,
    confirmName: string,
    confirmPhrase: string,
  ) {
    this.assertAdmin(actor);
    const tenant = await this.loadTenant(tenantId);
    const emails = tenant.memberships.map((m) => m.user.email);
    const isTest = isTestWorkspace(tenant.legalName, tenant.slug, emails);
    if ((confirmName || '').trim() !== tenant.legalName) {
      throw new ValidationError('Type the exact company name to confirm. Nothing was deleted.');
    }
    if (!isTest && (confirmPhrase || '').trim() !== 'CLEAR ALL DATA') {
      throw new ValidationError(
        'This is a real company. Also type CLEAR ALL DATA to confirm. Nothing was deleted.',
      );
    }
    const { deleted, filesDeleted } = await this.deleteTenantData(tenantId);
    this.logger.warn(
      `ADMIN CLEAR test data workspace=${tenant.legalName} (${tenantId}) by=${actor.email}`,
    );
    await this.audit
      .log({
        tenantId,
        action: 'ADMIN_TEST_DATA_CLEARED',
        entityType: 'Tenant',
        entityId: tenantId,
        actorType: 'USER',
        actorId: actor.userId,
        newState: { deleted, filesDeleted, isTest },
      })
      .catch(() => undefined);
    await this.settings
      .appendAudit({
        at: new Date().toISOString(),
        by: actor.email,
        action: 'TEST_DATA_CLEARED',
        detail: { tenantId, company: tenant.legalName, isTest, filesDeleted },
      })
      .catch(() => undefined);
    return { id: tenantId, name: tenant.legalName, isTest, deleted, filesDeleted };
  }

  async emptyWorkspace(actor: AdminActor, tenantId: string, confirmName: string) {
    this.assertAdmin(actor);
    const tenant = await this.loadTenant(tenantId);
    const emails = tenant.memberships.map((m) => m.user.email);
    if (!isTestWorkspace(tenant.legalName, tenant.slug, emails)) {
      throw new AuthorizationError(
        'Only TEST workspaces can be emptied here. Real company data is protected. Nothing was deleted.',
      );
    }
    if (emails.some((e: string) => this.isAdminEmail(e))) {
      throw new AuthorizationError(
        'This workspace belongs to an admin account. Emptying is blocked.',
      );
    }
    if ((confirmName || '').trim() !== tenant.legalName) {
      throw new ValidationError('Type the exact company name to confirm. Nothing was deleted.');
    }
    const { deleted, filesDeleted } = await this.deleteTenantData(tenantId);
    this.logger.warn(`ADMIN EMPTY workspace=${tenant.legalName} (${tenantId}) by=${actor.email}`);
    await this.audit
      .log({
        tenantId,
        action: 'ADMIN_WORKSPACE_EMPTIED',
        entityType: 'Tenant',
        entityId: tenantId,
        actorType: 'USER',
        actorId: actor.userId,
        newState: { deleted, filesDeleted },
      })
      .catch(() => undefined);
    return { id: tenantId, name: tenant.legalName, deleted, filesDeleted };
  }

  // --- Common operations (PR24): settings, bonus, health, audit ---
  async getSettings(actor: AdminActor) {
    this.assertAdmin(actor);
    return this.settings.get(true);
  }

  async updateSettings(actor: AdminActor, patch: unknown) {
    this.assertAdmin(actor);
    let next;
    try {
      next = await this.settings.update(patch);
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
    await this.settings.appendAudit({
      at: new Date().toISOString(),
      by: actor.email,
      action: 'SETTINGS_UPDATED',
      detail: { patch: patch as Record<string, unknown> },
    });
    return next;
  }

  async addBonus(actor: AdminActor, tenantId: string, amount: number) {
    this.assertAdmin(actor);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      throw new NotFoundError('Company', tenantId);
    }
    let bonusThisMonth: number;
    try {
      bonusThisMonth = await this.settings.addBonus(tenantId, amount);
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
    await this.settings.appendAudit({
      at: new Date().toISOString(),
      by: actor.email,
      action: 'BONUS_STATEMENTS',
      detail: { tenantId, company: tenant.legalName, amount, bonusThisMonth },
    });
    return { id: tenantId, name: tenant.legalName, bonusThisMonth };
  }

  /** Booleans only — never secret values. */
  async health(actor: AdminActor) {
    this.assertAdmin(actor);
    const has = (k: string) => Boolean(this.config.get(k as never));
    const settings = await this.settings.get();
    return {
      ai: {
        gemini: has('GEMINI_API_KEY'),
        groq: has('GROQ_API_KEY'),
        cloudflare: has('CLOUDFLARE_API_TOKEN') && has('CLOUDFLARE_ACCOUNT_ID'),
        deepseek: has('DEEPSEEK_API_KEY'),
        openai: has('OPENAI_API_KEY'),
      },
      emailConfigured: has('RESEND_API_KEY'),
      paymentsEnabled: settings.paymentsEnabled,
      announcementOn: settings.announcementOn,
    };
  }

  async recentAudit(actor: AdminActor) {
    this.assertAdmin(actor);
    return this.settings.recentAudit(20);
  }

  /** Safe public view: banner + pricing numbers + free limit. No secrets. */
  async publicSettings() {
    const s = await this.settings.get();
    return {
      freeMonthlyLimit: s.freeMonthlyLimit,
      freeMaxPdfPages: s.freeMaxPdfPages,
      proPriceUsd: s.proPriceUsd,
      firmPriceUsd: s.firmPriceUsd,
      paymentsEnabled: s.paymentsEnabled,
      announcement: s.announcementOn ? s.announcement : '',
    };
  }
}
