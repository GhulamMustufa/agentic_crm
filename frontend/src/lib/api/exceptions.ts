import { apiClient } from '@/lib/api-client';
import { authStorage } from '@/lib/auth-storage';
import { getCurrencySymbol } from '@/lib/formatters';
import { directionAwareSuggestion } from '@/lib/heavy-e2e';

export const exceptionKeys = {
  all: ['exceptions'] as const,
  lists: () => [...exceptionKeys.all, 'list'] as const,
  clusters: (search = '') => [...exceptionKeys.all, 'clusters', search.trim()] as const,
  details: () => [...exceptionKeys.all, 'detail'] as const,
  detail: (id: string) => [...exceptionKeys.details(), id] as const,
};

export type ExceptionType =
  | 'unrecognized_vendor'
  | 'ambiguous_category'
  | 'missing_receipt'
  | 'UNKNOWN_TRANSACTION'
  | 'DUPLICATE'
  | 'DUPLICATE_TRANSACTION'
  | 'MISSING_RECEIPT'
  | 'OUT_OF_BALANCE_TRANSACTION'
  | 'DUPLICATE_STATEMENT'
  | 'INVOICE_TOTAL_MISMATCH'
  | 'INVALID_FILE_FORMAT'
  | 'AMBIGUOUS_TRANSACTION'
  | 'UNASSIGNED_STATEMENT'
  | 'UNMATCHED_PAYMENT'
  | 'EXTRACTION_UNCERTAIN'
  | 'AI_TIMEOUT'
  | 'AI_FAILURE';

export interface ExceptionItem {
  id: string;
  date: string;
  amount: number;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  description: string;
  cleanPayee: string;
  rawMemo?: string;
  statementPage?: number;
  statementLine?: number;
  type: ExceptionType;
  friendlyTypeLabel: string;
  friendlyQuestion: string;
  severity: 'high' | 'medium' | 'low';
  confidenceScore: number;
  aiProposal: string;
  suggestedCategory: string;
  suggestedAccountCode: string;
}

interface RawExceptionDto {
  id: string;
  createdAt?: string;
  exceptionType?: string;
  type?: string;
  reason: string;
  suggestedAction?: string;
  aiRecommendation?: string;
  severity?: string;
  evidence?: Array<Record<string, unknown>> | Record<string, unknown>;
  proposedResolution?: Record<string, unknown>;
  status?: string;
}

export function cleanBankPayee(raw: string): string {
  if (!raw) return 'Unknown Payee';

  // Extract quoted string if present: Unrecognized payee '...'
  const quotedMatch = raw.match(/['"]([^'"]+)['"]/);
  let text = quotedMatch ? quotedMatch[1] : raw;

  // Clean raw bank transfer prefixes
  text = text
    .replace(/^TRANSFER (?:FR|TO) A\/C\s*\|\s*/i, '')
    .replace(/^DUITNOW (?:FR|TO|QR)\s*\|\s*/i, '')
    .replace(/^IBG (?:FR|TO)\s*\|\s*/i, '')
    .replace(/^PAYMENT (?:TO|FROM)\s*\|\s*/i, '')
    .replace(/^DIRECT DEBIT\s*\|\s*/i, '');

  const parts = text
    .split(/[\|\*]/)
    .map((p) => p.trim())
    .filter(Boolean);
  let bestName = parts[0] || text;

  // Remove common banking noise words
  bestName = bestName
    .replace(/\b(MBB|MAYBANK|MAE|CIMB|RHB|HLB|CT|IBG|Ais|Runner|Ref)\b/gi, '')
    .replace(/\d{6,}[A-Za-z]?/g, '')
    .replace(/[\*\-\/\_]+/g, ' ')
    .trim();

  if (!bestName || bestName.length < 2) {
    bestName = parts[0] || 'Unrecognized Transaction';
  }

  // Title Case
  return bestName
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export interface PaginatedExceptionsResult {
  items: ExceptionItem[];
  totalCount: number;
  overallCount?: number;
  totalPages: number;
  page: number;
  pageSize: number;
}

export interface PendingExceptionsOptions {
  page?: number;
  pageSize?: number;
  status?: string;
  fallbackCurrency?: string;
  search?: string;
  signal?: AbortSignal;
}

export async function getPendingExceptions(
  optionsOrCurrency?: PendingExceptionsOptions | string,
): Promise<PaginatedExceptionsResult> {
  const options =
    typeof optionsOrCurrency === 'string'
      ? { fallbackCurrency: optionsOrCurrency }
      : optionsOrCurrency || {};

  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 50;
  const status = options.status || 'OPEN';

  try {
    const params: Record<string, string | number> = {
      page,
      pageSize,
    };
    if (status !== 'ALL') {
      params.status = status;
    }
    if (options.search?.trim()) {
      params.search = options.search.trim();
    }

    const res = await apiClient.get<{
      data: RawExceptionDto[];
      meta?: {
        pagination?: {
          totalCount: number;
          overallCount?: number;
          page: number;
          pageSize: number;
          totalPages: number;
        };
      };
    }>('/banking/exceptions', {
      params,
      signal: options.signal,
      // List shows its own error state; no extra toast.
      silent: true,
    });
    const list = (res.data || []).filter(
      (item) => !item.status || item.status === 'OPEN' || status === 'ALL',
    );
    const totalCount = res.meta?.pagination?.totalCount ?? list.length;
    const overallCount = res.meta?.pagination?.overallCount;
    const serverPage = res.meta?.pagination?.page ?? page;
    const serverPageSize = res.meta?.pagination?.pageSize ?? pageSize;
    const totalPages =
      res.meta?.pagination?.totalPages ?? Math.max(1, Math.ceil(totalCount / serverPageSize));

    const defaultCurrency =
      options.fallbackCurrency ||
      (typeof window !== 'undefined' ? authStorage.getTenantCurrency() : 'MYR') ||
      'MYR';

    const items: ExceptionItem[] = list.map((item) => {
      const rawType = (item.exceptionType || item.type || 'UNKNOWN_TRANSACTION') as ExceptionType;
      const sev = (item.severity?.toLowerCase() || 'medium') as 'high' | 'medium' | 'low';

      const source = Array.isArray(item.evidence)
        ? [...item.evidence].reverse().find((entry) => entry?.source === 'TRANSACTION_CONTEXT')
        : undefined;
      const signedCents = item.proposedResolution?.signedAmountCents ?? source?.signedAmountCents;

      // 1. Amount Extraction
      let amountCentsVal: number | string | undefined;
      if (typeof signedCents === 'number' || typeof signedCents === 'string') {
        amountCentsVal = signedCents;
      } else if (item.proposedResolution?.amountCents != null) {
        amountCentsVal = item.proposedResolution.amountCents as number | string;
      } else if (Array.isArray(item.evidence)) {
        const found = item.evidence.find(
          (ev) =>
            ev &&
            typeof ev === 'object' &&
            ((ev as Record<string, unknown>).amountCents != null ||
              (ev as Record<string, unknown>).amount != null),
        );
        if (found) {
          amountCentsVal = ((found as Record<string, unknown>).amountCents ??
            (found as Record<string, unknown>).amount) as number | string;
        }
      } else if (
        item.evidence &&
        typeof item.evidence === 'object' &&
        !Array.isArray(item.evidence)
      ) {
        amountCentsVal = ((item.evidence as Record<string, unknown>).amountCents ??
          (item.evidence as Record<string, unknown>).amount) as number | string;
      }

      let amount =
        amountCentsVal != null && !isNaN(Number(amountCentsVal))
          ? Math.abs(Number(amountCentsVal) / 100)
          : 0;

      if (amount === 0 && item.reason) {
        const match = item.reason.match(/[\$£€]|(?:RM|MYR)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)/i);
        if (match && match[1]) {
          amount = Math.abs(parseFloat(match[1].replace(/,/g, '')));
        }
      }

      // 2. Date Extraction
      let rawDate: string | undefined =
        (item.proposedResolution?.transactionDate as string) || item.createdAt;
      if (Array.isArray(item.evidence)) {
        const foundDate = item.evidence.find(
          (ev) => ev && typeof ev === 'object' && (ev as Record<string, unknown>).transactionDate,
        );
        if (foundDate) {
          rawDate = String((foundDate as Record<string, unknown>).transactionDate);
        }
      } else if (
        item.evidence &&
        typeof item.evidence === 'object' &&
        !Array.isArray(item.evidence) &&
        (item.evidence as Record<string, unknown>).transactionDate
      ) {
        rawDate = String((item.evidence as Record<string, unknown>).transactionDate);
      }

      const validDate =
        rawDate && !isNaN(Date.parse(rawDate))
          ? new Date(rawDate).toISOString()
          : new Date().toISOString();

      // 2.5 Currency Extraction
      let currency = defaultCurrency;
      if (item.proposedResolution?.currency) {
        currency = String(item.proposedResolution.currency);
      } else if (Array.isArray(item.evidence)) {
        const foundCurr = item.evidence.find(
          (ev) => ev && typeof ev === 'object' && (ev as Record<string, unknown>).currency,
        );
        if (foundCurr) {
          currency = String((foundCurr as Record<string, unknown>).currency);
        }
      } else if (
        item.evidence &&
        typeof item.evidence === 'object' &&
        !Array.isArray(item.evidence) &&
        (item.evidence as Record<string, unknown>).currency
      ) {
        currency = String((item.evidence as Record<string, unknown>).currency);
      } else if (
        item.reason &&
        (item.reason.includes('RM') ||
          item.reason.includes('MYR') ||
          item.reason.includes('MBB') ||
          item.reason.includes('MAE') ||
          item.reason.includes('Maybank') ||
          item.reason.includes('CIMB'))
      ) {
        currency = 'MYR';
      }

      // 3. Confidence score extraction
      let confidence = 55;
      const confMatch = item.reason.match(/Confidence:\s*(\d+)%/i);
      if (confMatch && confMatch[1]) {
        confidence = parseInt(confMatch[1], 10);
      } else if (sev === 'high') {
        confidence = 45;
      } else if (sev === 'medium') {
        confidence = 65;
      } else {
        confidence = 88;
      }

      // 4. Direction
      const hasSignedAmount = signedCents != null && Number.isFinite(Number(signedCents));
      const isInflow = hasSignedAmount
        ? Number(signedCents) >= 0
        : /received|deposit/i.test(item.reason);
      const direction = isInflow ? 'INFLOW' : 'OUTFLOW';

      // 5. Clean Payee & Raw Memo
      // An unassigned statement is not a payee: its reason is an error
      // sentence, so never run it through payee cleaning.
      const isUnassignedStatement = rawType === 'UNASSIGNED_STATEMENT';
      const cleanPayee = isUnassignedStatement ? 'Bank statement' : cleanBankPayee(item.reason);
      const rawMemo = typeof source?.rawMemo === 'string' ? source.rawMemo : undefined;

      // 6. Plain-English Friendly Labels & Questions
      // Suggestion must match money direction (money-in != expense).
      const lowerReason = item.reason.toLowerCase();
      const dirSuggestion = directionAwareSuggestion(isInflow, lowerReason);
      let friendlyTypeLabel = dirSuggestion.label;
      let friendlyQuestion =
        dirSuggestion.code === '4010'
          ? `Who paid you: ${cleanPayee}?`
          : dirSuggestion.code === '5020'
            ? `Who was paid: ${cleanPayee}?`
            : `${dirSuggestion.question}: ${cleanPayee}?`;
      let suggestedCategory = dirSuggestion.category;
      let suggestedAccountCode = dirSuggestion.code;

      if (isUnassignedStatement) {
        // No assign tap exists (round 4 BLOCK): honest
        // delete/choose/upload path, same words everywhere.
        friendlyTypeLabel = 'Bank Account Needed';
        friendlyQuestion =
          'Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.';
        suggestedCategory = 'No category yet — this statement needs a bank account';
        suggestedAccountCode = '';
      } else if (
        isInflow &&
        (lowerReason.includes('unmatched') || lowerReason.includes('payment'))
      ) {
        friendlyTypeLabel = 'Unmatched Payment';
        friendlyQuestion = 'Which customer invoice is this payment from?';
        suggestedCategory = '1200 - Accounts Receivable';
        suggestedAccountCode = '1200';
      }

      // Friendly AI proposal summary
      const currencySymbol = getCurrencySymbol(currency);
      const aiProposal =
        item.suggestedAction ||
        item.aiRecommendation ||
        (isUnassignedStatement
          ? 'This statement needs a bank account, and no rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.'
          : `We detected a ${currencySymbol} ${amount.toFixed(2)} transfer to ${cleanPayee}. Confirm the category below to record it to your accounting books.`);

      return {
        id: item.id,
        date: validDate,
        amount,
        currency,
        direction,
        description: item.reason,
        cleanPayee,
        rawMemo,
        statementPage: typeof source?.pageNumber === 'number' ? source.pageNumber : undefined,
        statementLine:
          typeof source?.sourceSequence === 'number' ? source.sourceSequence : undefined,
        type: rawType,
        friendlyTypeLabel,
        friendlyQuestion,
        severity: sev,
        confidenceScore: confidence,
        aiProposal,
        suggestedCategory,
        suggestedAccountCode,
      };
    });

    return {
      items,
      totalCount,
      overallCount,
      page: serverPage,
      pageSize: serverPageSize,
      totalPages,
    };
  } catch (err) {
    // A server error must never look like an empty queue ("All done").
    console.warn('Could not fetch exceptions from backend:', err);
    throw err;
  }
}

export interface SplitAllocationPayload {
  accountId?: string;
  accountCode?: string;
  amountCents: string | number;
  memo?: string;
}

export async function resolveException(
  id: string,
  action: string,
  categoryNotes?: string,
  accountCode?: string,
  splits?: SplitAllocationPayload[],
) {
  return await apiClient.post(`/banking/exceptions/${id}/resolve`, {
    status: action === 'REJECT' ? 'DISMISSED' : 'RESOLVED',
    resolutionNotes: categoryNotes || `Resolution marked as ${action} by user reviewer.`,
    accountCode,
    splits,
  });
}

export async function undoExceptionResolution(id: string) {
  return await apiClient.post(`/banking/exceptions/${id}/undo`, {});
}

export async function batchResolveExceptions(
  ids: string[],
  action: 'APPROVE' | 'REJECT',
  notes?: string,
  opts?: { accountCode?: string; categoryChosenByUser?: boolean },
) {
  // Never fake success: if the server fails, the caller must show an error.
  return await apiClient.post('/banking/exceptions/batch-resolve', {
    exceptionIds: ids,
    status: action === 'REJECT' ? 'DISMISSED' : 'RESOLVED',
    resolutionNotes: notes || `Batch resolution (${action}) by supervisor.`,
    accountCode: opts?.accountCode,
    categoryChosenByUser: opts?.categoryChosenByUser ?? false,
  });
}

export interface ExceptionCluster {
  payee: string;
  count: number;
  totalAmountCents: string;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  suggestedCategory: string;
  suggestedAccountCode?: string;
  suggestedAccountId?: string;
  averageConfidence: number;
  minConfidence?: number;
  bulkSafe?: boolean;
  bulkBlockReason?: string;
  exceptionIds: string[];
  rowAmountsCents?: string[];
  amountsTruncated?: boolean;
}

export async function getExceptionClusters(
  search = '',
  signal?: AbortSignal,
): Promise<ExceptionCluster[]> {
  // Errors surface to the groups card (inline easy words). Returning
  // [] hid failures and fell back to unfiltered page rows.
  const res = await apiClient.get<{ data: ExceptionCluster[] }>('/banking/exceptions/clusters', {
    params: search.trim() ? { search: search.trim() } : undefined,
    signal,
    silent: true,
  });
  return res.data || [];
}

export async function resolveExceptionCluster(params: {
  payee: string;
  accountId?: string;
  accountCode?: string;
  action: 'APPROVE' | 'REJECT';
  rememberRule?: boolean;
  exceptionIds?: string[];
  categoryChosenByUser?: boolean;
}): Promise<{
  resolvedCount: number;
  failedCount: number;
  payee: string;
  resolvedExceptionIds?: string[];
}> {
  const res = await apiClient.post<{
    data: {
      resolvedCount: number;
      failedCount: number;
      payee: string;
      resolvedExceptionIds?: string[];
    };
  }>('/banking/exceptions/resolve-cluster', params);
  return res.data;
}

/** Fast bulk approve: many groups in ONE server call (23 Dec 2026). */
export async function resolveExceptionGroups(params: {
  groups: Array<{
    payee: string;
    accountId?: string;
    accountCode?: string;
    exceptionIds: string[];
    categoryChosenByUser?: boolean;
  }>;
  rememberRule?: boolean;
}): Promise<{
  resolvedCount: number;
  failedCount: number;
  resolvedExceptionIds: string[];
  ruleRemembered: boolean;
}> {
  const res = await apiClient.post<{
    data: {
      resolvedCount: number;
      failedCount: number;
      resolvedExceptionIds: string[];
      ruleRemembered: boolean;
    };
  }>('/banking/exceptions/resolve-groups', params);
  return res.data;
}

/** Fast bulk Undo: one server call for all rows. */
export async function undoExceptionResolutions(exceptionIds: string[]): Promise<{
  undoneCount: number;
  failedCount: number;
}> {
  const res = await apiClient.post<{ data: { undoneCount: number; failedCount: number } }>(
    '/banking/exceptions/undo-batch',
    { exceptionIds },
    // Callers show the error once (toast or inline), never both.
    { silent: true },
  );
  return res.data;
}

/** Pattern bulk preview: counts + totals per pattern/currency (23 Dec 2026). */
export interface PatternBulkPreviewPattern {
  pattern: 'MONEY_IN_SALES' | 'MONEY_OUT_EXPENSE' | 'OWN_NAME_PERSONAL';
  currency: string;
  count: number;
  totalAmountCents: string;
  profitEffectCents: string;
  batchCount: number;
  batchTotalAmountCents: string;
}

export interface PatternBulkPreview {
  maxAmountCents: number;
  ownNameKnown: boolean;
  truncated?: boolean;
  maxRowsPerApprove: number;
  patterns: PatternBulkPreviewPattern[];
}

export async function getPatternBulkPreview(
  maxAmountCents: number,
  search = '',
): Promise<PatternBulkPreview | null> {
  try {
    const res = await apiClient.post<{ data: PatternBulkPreview }>(
      '/banking/exceptions/pattern-preview',
      { maxAmountCents, search: search.trim() || undefined },
      { silent: true },
    );
    // Guard against a malformed payload: hide the card, never crash.
    if (!res.data || !Array.isArray(res.data.patterns)) return null;
    return res.data;
  } catch (err) {
    console.warn('Could not fetch pattern bulk preview:', err);
    return null;
  }
}

/**
 * Pattern bulk approve: client sends pattern + limit + currency only.
 * The server re-selects matching open rows for this tenant.
 */
export async function resolvePatternBulk(params: {
  pattern: 'MONEY_IN_SALES' | 'MONEY_OUT_EXPENSE' | 'OWN_NAME_PERSONAL';
  maxAmountCents: number;
  currency: string;
  accountCode?: string;
  search?: string;
}): Promise<{
  resolvedCount: number;
  failedCount: number;
  resolvedExceptionIds: string[];
  totalAmountCents: string;
  remainingCount: number;
  message: string;
}> {
  const res = await apiClient.post<{
    data: {
      resolvedCount: number;
      failedCount: number;
      resolvedExceptionIds: string[];
      totalAmountCents: string;
      remainingCount: number;
      message: string;
    };
  }>('/banking/exceptions/resolve-pattern', params, { silent: true });
  return res.data;
}
