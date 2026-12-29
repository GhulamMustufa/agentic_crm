import type { BankStatementEntity } from '../domain/bank-statement.entity';

/**
 * Free-plan limits (early access). No billing is enforced yet: everyone is
 * on the free plan, so these limits protect AI/server cost while letting
 * users test with real monthly statements.
 *
 * Counting rule: only successfully parsed statements count
 * (PARSED / RECONCILED / NEEDS_REVIEW / EXCEPTION). Failed or still
 * processing uploads never count, and the built-in sample never counts.
 * The month is the Asia/Kuala_Lumpur calendar month.
 */
export const FREE_MONTHLY_STATEMENT_LIMIT = 5;
export const FREE_MAX_PDF_PAGES = 100;

/** SHA-256 of frontend/public/sample-statement.csv (exact sample only). */
export const SAMPLE_STATEMENT_SHA256 =
  'b23efc09c97bb934882c0a5ca5cae214a236ceec0dfee32de3abded49bada98a';

const COUNTED_STATUSES = new Set(['PARSED', 'RECONCILED', 'NEEDS_REVIEW', 'EXCEPTION']);
const KL_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Kuala_Lumpur is UTC+8, no DST.

export function isSampleStatement(
  fileName: string,
  fileSha256?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (metadata?.isSample === true) {
    return true;
  }
  if (fileName === 'sample-statement.csv' && fileSha256 === SAMPLE_STATEMENT_SHA256) {
    return true;
  }
  // QA / demo sample files (sample-good.csv, sample-messy.csv) are free too.
  return /^sample[-_](?!statement\.csv$).*\.csv$/i.test(fileName);
}

/** Start/end (UTC instants) of the Kuala Lumpur calendar month containing `now`. */
export function klMonthWindow(now: Date): { start: Date; end: Date } {
  const kl = new Date(now.getTime() + KL_OFFSET_MS);
  const startKl = Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth(), 1);
  const endKl = Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() + 1, 1);
  return { start: new Date(startKl - KL_OFFSET_MS), end: new Date(endKl - KL_OFFSET_MS) };
}

export interface FreePlanUsage {
  limit: number;
  used: number;
  remaining: number;
  maxPagesPerStatement: number;
  monthStart: string;
  monthEnd: string;
}

export function getFreePlanUsage(
  statements: BankStatementEntity[],
  tenantId: string,
  now: Date = new Date(),
  opts: { limit?: number; maxPages?: number; bonus?: number } = {},
): FreePlanUsage {
  const limit = (opts.limit ?? FREE_MONTHLY_STATEMENT_LIMIT) + Math.max(0, opts.bonus ?? 0);
  const { start, end } = klMonthWindow(now);
  const used = statements.filter(
    (s) =>
      s.tenantId === tenantId &&
      COUNTED_STATUSES.has(s.status) &&
      !isSampleStatement(s.fileName, s.fileSha256, s.metadata as Record<string, unknown> | null) &&
      s.createdAt >= start &&
      s.createdAt < end,
  ).length;
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    maxPagesPerStatement: opts.maxPages ?? FREE_MAX_PDF_PAGES,
    monthStart: start.toISOString(),
    monthEnd: end.toISOString(),
  };
}

export function freeLimitReachedMessage(limit: number = FREE_MONTHLY_STATEMENT_LIMIT): string {
  return `You have used your ${limit} free statements for this month. Early access is free now and your founding price is locked — Pro will open soon. Your limit resets next month.`;
}

export function freePageLimitMessage(
  pageCount: number,
  maxPages: number = FREE_MAX_PDF_PAGES,
): string {
  return `This PDF has ${pageCount.toLocaleString()} pages. Free statements can be up to ${maxPages} pages each. Please upload one month at a time, or a CSV from your bank. Early access is free now and your founding price is locked — big files will be part of Pro.`;
}
