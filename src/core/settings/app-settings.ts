/**
 * Common admin operations settings (PR24). Stored in DB (AppSetting table),
 * edited from the Admin page — no code change or deploy needed.
 * Safe defaults = today's behaviour, so nothing changes until admin edits.
 */
export interface AppSettings {
  freeMonthlyLimit: number;
  freeMaxPdfPages: number;
  proPriceUsd: number;
  firmPriceUsd: number;
  paymentsEnabled: boolean;
  announcement: string;
  announcementOn: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  freeMonthlyLimit: 5,
  freeMaxPdfPages: 2000,
  proPriceUsd: 19,
  firmPriceUsd: 49,
  paymentsEnabled: false,
  announcement: '',
  announcementOn: false,
};

const RANGES: Record<string, [number, number]> = {
  freeMonthlyLimit: [0, 1000],
  freeMaxPdfPages: [1, 2000],
  proPriceUsd: [0, 10000],
  firmPriceUsd: [0, 10000],
};

function cleanNumber(key: string, value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  const range = RANGES[key];
  if (!range || !Number.isFinite(n) || n < range[0] || n > range[1]) {
    return undefined;
  }
  return Math.round(n);
}

/** Merge stored JSON over defaults; bad values fall back to defaults. */
export function mergeAppSettings(stored: unknown): AppSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_APP_SETTINGS };
  for (const key of Object.keys(RANGES)) {
    const n = cleanNumber(key, s[key]);
    if (n !== undefined) {
      (out as Record<string, unknown>)[key] = n;
    }
  }
  if (typeof s.paymentsEnabled === 'boolean') {
    out.paymentsEnabled = s.paymentsEnabled;
  }
  if (typeof s.announcementOn === 'boolean') {
    out.announcementOn = s.announcementOn;
  }
  if (typeof s.announcement === 'string') {
    out.announcement = s.announcement.slice(0, 200);
  }
  return out;
}

/** Validate an admin patch. Throws plain Error naming the bad field. */
export function validateAppSettingsPatch(patch: unknown): Partial<AppSettings> {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const out: Partial<AppSettings> = {};
  for (const key of Object.keys(RANGES)) {
    if (p[key] === undefined) {
      continue;
    }
    const n = cleanNumber(key, p[key]);
    if (n === undefined) {
      const range = RANGES[key]!;
      throw new Error(
        `${key} must be a number between ${range[0]} and ${range[1]}. Nothing changed.`,
      );
    }
    (out as Record<string, unknown>)[key] = n;
  }
  for (const key of ['paymentsEnabled', 'announcementOn'] as const) {
    if (p[key] === undefined) {
      continue;
    }
    if (typeof p[key] !== 'boolean') {
      throw new Error(`${key} must be true or false. Nothing changed.`);
    }
    out[key] = p[key] as boolean;
  }
  if (p.announcement !== undefined) {
    if (typeof p.announcement !== 'string' || p.announcement.length > 200) {
      throw new Error('announcement must be text up to 200 characters. Nothing changed.');
    }
    out.announcement = p.announcement.trim();
  }
  return out;
}

const KL_OFFSET_MS = 8 * 60 * 60 * 1000;
/** Bonus statements are per company, per Kuala Lumpur month. */
export function bonusKey(tenantId: string, now: Date = new Date()): string {
  const kl = new Date(now.getTime() + KL_OFFSET_MS);
  const ym = `${kl.getUTCFullYear()}-${String(kl.getUTCMonth() + 1).padStart(2, '0')}`;
  return `bonus:${tenantId}:${ym}`;
}
