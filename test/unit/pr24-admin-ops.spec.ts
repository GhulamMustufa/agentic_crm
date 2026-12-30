import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_APP_SETTINGS,
  bonusKey,
  mergeAppSettings,
  validateAppSettingsPatch,
} from '../../src/core/settings/app-settings';
import { AppSettingsService } from '../../src/core/settings/app-settings.service';
import { AdminService } from '../../src/modules/admin/services/admin.service';
import { getFreePlanUsage } from '../../src/modules/banking/services/free-plan-limit';

const admin = { userId: 'a1', email: 'boss@example.com' };

function fakeSettingsPrisma() {
  const store = new Map<string, string>();
  return {
    store,
    $executeRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
      if (sql.includes('INSERT INTO "AppSetting"')) {
        store.set(String(args[0]), String(args[1]));
      }
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async (sql: string, ...args: unknown[]) => {
      if (sql.includes('WHERE "key" =')) {
        const v = store.get(String(args[0]));
        return v === undefined ? [] : [{ value: v }];
      }
      return [...store.entries()].map(([key, value]) => ({ key, value }));
    }),
  };
}

describe('app settings defaults + validation', () => {
  it('safe defaults are current 5/2000, payments off, no banner', () => {
    expect(DEFAULT_APP_SETTINGS.freeMonthlyLimit).toBe(5);
    expect(DEFAULT_APP_SETTINGS.freeMaxPdfPages).toBe(2000);
    expect(DEFAULT_APP_SETTINGS.paymentsEnabled).toBe(false);
    expect(DEFAULT_APP_SETTINGS.announcementOn).toBe(false);
    expect(DEFAULT_APP_SETTINGS.proPriceUsd).toBe(19);
    expect(DEFAULT_APP_SETTINGS.firmPriceUsd).toBe(49);
  });
  it('merge ignores bad stored values, keeps good ones', () => {
    const s = mergeAppSettings({ freeMonthlyLimit: 10, freeMaxPdfPages: 'x', proPriceUsd: -1 });
    expect(s.freeMonthlyLimit).toBe(10);
    expect(s.freeMaxPdfPages).toBe(2000);
    expect(s.proPriceUsd).toBe(19);
  });
  it('validate rejects out-of-range plainly, accepts good patch', () => {
    expect(() => validateAppSettingsPatch({ freeMonthlyLimit: -1 })).toThrow(/freeMonthlyLimit/);
    expect(() => validateAppSettingsPatch({ freeMaxPdfPages: 99999 })).toThrow(/freeMaxPdfPages/);
    expect(() => validateAppSettingsPatch({ announcement: 'x'.repeat(201) })).toThrow(
      /announcement/,
    );
    expect(validateAppSettingsPatch({ freeMonthlyLimit: 8, paymentsEnabled: true })).toEqual({
      freeMonthlyLimit: 8,
      paymentsEnabled: true,
    });
  });
  it('bonus key is per company per KL month', () => {
    expect(bonusKey('t1', new Date('2026-12-31T17:00:00Z'))).toBe('bonus:t1:2027-01');
  });
});

describe('settings service storage', () => {
  it('defaults when empty, saves + reads back, bonus adds', async () => {
    const prisma = fakeSettingsPrisma();
    const svc = new AppSettingsService(prisma as never);
    expect((await svc.get()).freeMonthlyLimit).toBe(5);
    await svc.update({
      freeMonthlyLimit: 8,
      announcement: 'Maintenance Sunday',
      announcementOn: true,
    });
    const s = await svc.get(true);
    expect(s.freeMonthlyLimit).toBe(8);
    expect(s.announcement).toBe('Maintenance Sunday');
    expect(await svc.addBonus('t1', 3)).toBe(3);
    expect(await svc.addBonus('t1', 2)).toBe(5);
    expect(await svc.getBonus('t1')).toBe(5);
    expect(await svc.getBonus('other')).toBe(0);
  });
  it('DB failure falls back to defaults, never throws', async () => {
    const svc = new AppSettingsService({
      $executeRawUnsafe: vi.fn(async () => {
        throw new Error('no table');
      }),
      $queryRawUnsafe: vi.fn(async () => {
        throw new Error('no table');
      }),
    } as never);
    expect((await svc.get()).freeMonthlyLimit).toBe(5);
    expect(await svc.getBonus('t1')).toBe(0);
  });
});

describe('free usage with admin limit + bonus', () => {
  it('custom limit and bonus raise remaining', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      tenantId: 't1',
      fileName: 'a.pdf',
      fileSha256: String(i).repeat(64),
      status: 'PARSED',
      createdAt: new Date('2026-12-10T04:00:00Z'),
    }));
    const u = getFreePlanUsage(rows as never, 't1', new Date('2026-12-15T00:00:00Z'), {
      limit: 5,
      maxPages: 50,
      bonus: 3,
    });
    expect(u.limit).toBe(8);
    expect(u.remaining).toBe(3);
    expect(u.maxPagesPerStatement).toBe(50);
  });
});

describe('admin ops', () => {
  function makeAdmin() {
    const prisma = fakeSettingsPrisma() as Record<string, unknown>;
    prisma.tenant = {
      count: vi.fn(async () => 2),
      findUnique: vi.fn(async () => ({ id: 't1', legalName: 'Acme' })),
    };
    prisma.user = { count: vi.fn(async () => 3) };
    prisma.bankStatement = { count: vi.fn(async () => 10) };
    prisma.bankTransaction = { count: vi.fn(async () => 100) };
    prisma.invoice = { count: vi.fn(async () => 4) };
    const settings = new AppSettingsService(prisma as never);
    const config = {
      get: (k: string) =>
        k === 'ADMIN_EMAILS' ? 'boss@example.com' : k === 'GEMINI_API_KEY' ? 'x' : undefined,
    };
    const s = new AdminService(
      prisma as never,
      config as never,
      { log: vi.fn(async () => ({})) } as never,
      { deleteObject: vi.fn(async () => undefined) } as never,
      settings as never,
    );
    return { s, settings };
  }
  it('non-admin cannot read or change settings', async () => {
    const { s } = makeAdmin();
    await expect(s.getSettings({ userId: 'x', email: 'no@example.com' })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(
      s.updateSettings({ userId: 'x', email: 'no@example.com' }, { freeMonthlyLimit: 99 }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('admin updates settings, audit entry recorded, health booleans no secrets', async () => {
    const { s } = makeAdmin();
    const out = await s.updateSettings(admin, { freeMonthlyLimit: 8 });
    expect(out.freeMonthlyLimit).toBe(8);
    const audit = await s.recentAudit(admin);
    expect(audit[0]?.action).toBe('SETTINGS_UPDATED');
    expect(JSON.stringify(audit)).not.toContain('GEMINI');
    const health = await s.health(admin);
    expect(health.ai.gemini).toBe(true);
    expect(health.ai.groq).toBe(false);
    expect(health.emailConfigured).toBe(false);
    expect(JSON.stringify(health)).not.toContain('"x"');
  });
  it('bonus per company + overview stats with AI cost estimate', async () => {
    const { s } = makeAdmin();
    const b = await s.addBonus(admin, 't1', 5);
    expect(b.bonusThisMonth).toBe(5);
    const o = await s.overview(admin);
    expect(o.invoices).toBe(4);
    expect(o.aiCostEstimateUsd).toBeGreaterThan(0);
  });
});
