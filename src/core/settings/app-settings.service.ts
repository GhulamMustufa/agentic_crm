import { Injectable, Logger } from '@nestjs/common';

import {
  DEFAULT_APP_SETTINGS,
  bonusKey,
  mergeAppSettings,
  validateAppSettingsPatch,
  type AppSettings,
} from './app-settings';
import { PrismaService } from '../prisma/prisma.service';

export interface AdminAuditEntry {
  at: string;
  by: string;
  action: string;
  detail: Record<string, unknown>;
}

const SETTINGS_KEY = 'app_settings';
const AUDIT_KEY = 'admin_audit';
const CACHE_MS = 30_000;

/**
 * DB-backed settings via raw SQL so it works before/without a Prisma client
 * regen; table is created lazily (migration file also included for record).
 * Every read fails safe to defaults — settings must never break uploads.
 */
@Injectable()
export class AppSettingsService {
  private readonly logger = new Logger(AppSettingsService.name);
  private cache: { at: number; value: AppSettings } | null = null;
  private tableReady: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private ensureTable(): Promise<void> {
    if (!this.tableReady) {
      this.tableReady = this.prisma
        .$executeRawUnsafe(
          'CREATE TABLE IF NOT EXISTS "AppSetting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)',
        )
        .then(() => undefined)
        .catch((e: Error) => {
          this.tableReady = null;
          throw e;
        });
    }
    return this.tableReady;
  }

  private async readKey(key: string): Promise<string | null> {
    await this.ensureTable();
    const rows = await this.prisma.$queryRawUnsafe<Array<{ value: string }>>(
      'SELECT "value" FROM "AppSetting" WHERE "key" = $1',
      key,
    );
    return rows[0]?.value ?? null;
  }

  private async writeKey(key: string, value: string): Promise<void> {
    await this.ensureTable();
    await this.prisma.$executeRawUnsafe(
      'INSERT INTO "AppSetting" ("key", "value", "updatedAt") VALUES ($1, $2, CURRENT_TIMESTAMP) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = CURRENT_TIMESTAMP',
      key,
      value,
    );
  }

  async get(force = false): Promise<AppSettings> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_MS) {
      return this.cache.value;
    }
    try {
      const raw = await this.readKey(SETTINGS_KEY);
      const value = mergeAppSettings(raw ? JSON.parse(raw) : null);
      this.cache = { at: Date.now(), value };
      return value;
    } catch (e) {
      this.logger.warn(`Settings read failed, using defaults: ${(e as Error).message}`);
      return { ...DEFAULT_APP_SETTINGS };
    }
  }

  async update(patch: unknown): Promise<AppSettings> {
    const clean = validateAppSettingsPatch(patch);
    const next = mergeAppSettings({ ...(await this.get(true)), ...clean });
    await this.writeKey(SETTINGS_KEY, JSON.stringify(next));
    this.cache = { at: Date.now(), value: next };
    return next;
  }

  async getBonus(tenantId: string, now: Date = new Date()): Promise<number> {
    try {
      const raw = await this.readKey(bonusKey(tenantId, now));
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch {
      return 0;
    }
  }

  /** Add bonus statements for this KL month. Total never goes below 0. */
  async addBonus(tenantId: string, amount: number, now: Date = new Date()): Promise<number> {
    const delta = Math.round(Number(amount));
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1000) {
      throw new Error(
        'Bonus must be a whole number between -1000 and 1000, not zero. Nothing changed.',
      );
    }
    const total = Math.max(0, (await this.getBonus(tenantId, now)) + delta);
    await this.writeKey(bonusKey(tenantId, now), String(total));
    return total;
  }

  async appendAudit(entry: AdminAuditEntry): Promise<void> {
    try {
      const raw = await this.readKey(AUDIT_KEY);
      const list: AdminAuditEntry[] = raw ? JSON.parse(raw) : [];
      list.unshift(entry);
      await this.writeKey(AUDIT_KEY, JSON.stringify(list.slice(0, 100)));
    } catch (e) {
      this.logger.warn(`Admin audit write failed: ${(e as Error).message}`);
    }
    this.logger.warn(`ADMIN ${entry.action} by=${entry.by} ${JSON.stringify(entry.detail)}`);
  }

  async recentAudit(limit = 20): Promise<AdminAuditEntry[]> {
    try {
      const raw = await this.readKey(AUDIT_KEY);
      const list: AdminAuditEntry[] = raw ? JSON.parse(raw) : [];
      return list.slice(0, limit);
    } catch {
      return [];
    }
  }
}
