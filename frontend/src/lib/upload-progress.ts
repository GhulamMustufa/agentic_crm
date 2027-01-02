import { friendlyText, translateError } from './friendly-error';

/**
 * Plain-words helpers for large statement uploads.
 * Pure functions only — no money maths beyond adding up amounts the
 * server already sent, for display in group cards.
 */

/** Optional progress fields the backend may send. All optional on purpose:
 * older jobs send only percent/stage, large-PDF jobs may add page/part counts. */
export interface UploadProgressFields {
  percent?: number;
  stage?: string;
  step?: number;
  message?: string;
  pagesDone?: number;
  totalPages?: number;
  page?: number;
  pageCount?: number;
  batchesDone?: number;
  totalBatches?: number;
  batch?: number;
  batchCount?: number;
  rowsDone?: number;
  totalRows?: number;
  rowsSoFar?: number;
}

function pair(done?: number, total?: number): [number, number] | null {
  if (
    typeof done !== 'number' ||
    typeof total !== 'number' ||
    !Number.isFinite(done) ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return null;
  }
  return [Math.min(Math.max(0, Math.floor(done)), total), Math.floor(total)];
}

const num = (n: number) => n.toLocaleString('en-US');

/** e.g. "Page 250 of 1,275 · part 10 of 51". Empty string when unknown. */
export function formatProgressDetail(progress?: UploadProgressFields | null): string {
  if (!progress) return '';
  const parts: string[] = [];
  const pages = pair(
    progress.pagesDone ?? progress.page,
    progress.totalPages ?? progress.pageCount,
  );
  if (pages) parts.push(`Page ${num(pages[0])} of ${num(pages[1])}`);
  const batches = pair(
    progress.batchesDone ?? progress.batch,
    progress.totalBatches ?? progress.batchCount,
  );
  if (batches) parts.push(`part ${num(batches[0])} of ${num(batches[1])}`);
  const rows = pair(progress.rowsDone, progress.totalRows);
  if (rows && !pages) parts.push(`Row ${num(rows[0])} of ${num(rows[1])}`);
  if (typeof progress.rowsSoFar === 'number' && progress.rowsSoFar > 0) {
    const stillReading = pages && pages[0] < pages[1];
    parts.push(
      stillReading
        ? `First results ready — ${num(Math.floor(progress.rowsSoFar))} rows so far`
        : `${num(Math.floor(progress.rowsSoFar))} rows found so far`,
    );
  }
  return parts.join(' · ');
}

/** Plain words for users: the one translator, upload context. */
export function plainUploadError(message: unknown): string {
  return friendlyText(message, 'Could not read this file', { upload: true });
}

/** Types that must never be approved as a group — check one by one. */
const GROUP_UNSAFE_TYPES = new Set([
  'DUPLICATE',
  'DUPLICATE_TRANSACTION',
  'DUPLICATE_STATEMENT',
  'OUT_OF_BALANCE_TRANSACTION',
  'INVOICE_TOTAL_MISMATCH',
  'UNASSIGNED_STATEMENT',
  'AI_FAILURE',
  'AI_TIMEOUT',
]);

export interface GroupableException {
  id: string;
  cleanPayee: string;
  suggestedCategory: string;
  suggestedAccountCode: string;
  amount: number;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  type: string;
  confidenceScore?: number;
}

export interface ExceptionGroup {
  key: string;
  payee: string;
  category: string;
  accountCode: string;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  count: number;
  /** Sum of amounts already sent by the server, for display only. */
  totalAmount: number;
  exceptionIds: string[];
  rowAmountsCents: string[];
  amountsTruncated: boolean;
  /** Lowest confidence in group (0-100); unknown counts as 0. */
  minConfidence: number;
}

/**
 * Group loaded review items by same payee + same suggested category.
 * Only groups of 2+ are returned, biggest first. Risky types are left out.
 */
export function groupExceptionsForApproval(items: GroupableException[]): ExceptionGroup[] {
  const map = new Map<string, ExceptionGroup>();
  for (const item of items) {
    if (GROUP_UNSAFE_TYPES.has(item.type)) continue;
    const payee = item.cleanPayee.trim();
    if (!payee) continue;
    const key = [
      payee.toLowerCase(),
      item.suggestedAccountCode,
      item.direction,
      item.currency,
    ].join('|');
    const group = map.get(key);
    if (group) {
      group.count += 1;
      group.totalAmount += item.amount;
      group.exceptionIds.push(item.id);
      const cents = String(Math.round(Math.abs(item.amount) * 100));
      if (group.rowAmountsCents.length < 50) {
        if (!group.rowAmountsCents.includes(cents)) group.rowAmountsCents.push(cents);
      } else if (!group.rowAmountsCents.includes(cents)) {
        group.amountsTruncated = true;
      }
      group.minConfidence = Math.min(group.minConfidence, item.confidenceScore ?? 0);
    } else {
      map.set(key, {
        key,
        payee,
        category: item.suggestedCategory,
        accountCode: item.suggestedAccountCode,
        currency: item.currency,
        direction: item.direction,
        count: 1,
        totalAmount: item.amount,
        exceptionIds: [item.id],
        rowAmountsCents: [String(Math.round(Math.abs(item.amount) * 100))],
        amountsTruncated: false,
        minConfidence: item.confidenceScore ?? 0,
      });
    }
  }
  return Array.from(map.values())
    .filter((g) => g.count >= 2)
    .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount);
}

/** Backend batch-resolve accepts at most 200 ids per call. */
export function chunkIds(ids: string[], size = 200): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  return chunks;
}

const NON_RETRYABLE = [
  'empty',
  'needs a bank account',
  'already in but did not finish',
  'already uploaded',
  'duplicate',
  'damaged',
  'corrupt',
  'password',
  'scanned',
  'too big',
  'too many rows',
  'cannot read this kind',
  'unsupported',
  'too large',
  'file is too big',
  'do not add up',
  'free statements',
];
/** Retry only helps for network/server hiccups, never for a bad file. */
export function isRetryableUploadError(message: string): boolean {
  const lower = (message || '').toLowerCase();
  if (NON_RETRYABLE.some((m) => lower.includes(m))) return false;
  return translateError(message, 'Could not read this file', { upload: true }).retryable;
}
