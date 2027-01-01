'use client';

import * as React from 'react';
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Loader2, Undo2, UserRound } from 'lucide-react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { translateError } from '@/lib/friendly-error';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  exceptionKeys,
  getPatternBulkPreview,
  resolvePatternBulk,
  undoExceptionResolutions,
  type PatternBulkPreviewPattern,
} from '@/lib/api/exceptions';
import {
  PATTERN_THRESHOLDS,
  patternConfirmBlocked,
  patternLabel,
  patternProfitWords,
  patternTitle,
} from '@/lib/pattern-bulk';
import { groupCategoryOptionsForDirection } from '@/lib/group-approval';
import { groupApproveBlocked } from '@/lib/group-list';
import { formatCurrency, getCurrencySymbol } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';

/**
 * Approve by pattern (23 Dec 2026): first statement, almost every name
 * is new, so remembering names does not help. One card, three patterns:
 * money in under limit as Sales, money out under limit as a picked
 * expense, own name as Personal. Counts/totals come from the server;
 * the client sends only pattern + limit + currency and the server
 * re-selects the rows. Big and danger rows stay one by one below.
 */
export function PatternBulkCard({
  topSearch = '',
  staleData = false,
}: {
  topSearch?: string;
  /** Review list search typed/cleared or fetching: shown counts stale. */
  staleData?: boolean;
}) {
  const queryClient = useQueryClient();
  const tenantCurrency = useTenantCurrency();
  const [threshold, setThreshold] = React.useState<number>(100);
  const [confirm, setConfirm] = React.useState<PatternBulkPreviewPattern | null>(null);
  const [expenseCode, setExpenseCode] = React.useState('');
  const [error, setError] = React.useState('');
  const [lastBulk, setLastBulk] = React.useState<{ ids: string[]; label: string } | null>(null);
  const [approveElapsed, setApproveElapsed] = React.useState(0);

  const search = topSearch.trim();
  // Same caps as server search. Never slice a long search: slicing
  // could match (and approve) more rows than the user asked for.
  const searchTooLong = search.length > 200 || search.split(/\s+/).filter(Boolean).length > 8;
  const {
    data: preview,
    isFetching: previewFetching,
    isPlaceholderData: previewPlaceholder,
    isLoading: previewLoading,
  } = useQuery({
    queryKey: [...exceptionKeys.all, 'pattern-preview', threshold, search],
    queryFn: () => getPatternBulkPreview(threshold * 100, search),
    staleTime: 30 * 1000,
    // Keep old counts visible but blocked + labelled Searching
    // while a new/cleared search loads (never silently vanish).
    placeholderData: keepPreviousData,
    enabled: !searchTooLong,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
    queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
  };

  const approveMutation = useMutation({
    mutationFn: async (row: PatternBulkPreviewPattern) => {
      const startedAt = Date.now();
      const res = await resolvePatternBulk({
        pattern: row.pattern,
        maxAmountCents: threshold * 100,
        currency: row.currency,
        accountCode: row.pattern === 'MONEY_OUT_EXPENSE' ? expenseCode : undefined,
        search: search || undefined,
      });
      return {
        ...res,
        seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
      };
    },
    onMutate: () => {
      setApproveElapsed(0);
      setError('');
    },
    onSuccess: (res, row) => {
      if (res.resolvedCount === 0) {
        setError('No rows match this pattern now. Nothing was recorded.');
        setConfirm(null);
        invalidate();
        return;
      }
      // Own words + server counts only; raw server message never shown.
      toast.success(
        `Approved ${res.resolvedCount.toLocaleString()} rows in ${res.seconds}s.` +
          (res.remainingCount > 0
            ? ` ${res.remainingCount.toLocaleString()} more match — approve again for the next round.`
            : ''),
      );
      setLastBulk({
        ids: res.resolvedExceptionIds,
        label: patternLabel(row.pattern).replace('Approve all as ', ''),
      });
      setConfirm(null);
      setExpenseCode('');
      invalidate();
    },
    onError: (err: unknown) => {
      // One place only: inline near the card, in easy words.
      // The api call is silent, so no toast doubles this.
      const t = translateError(err, 'Could not approve these rows');
      setError(`${t.title}. ${t.body}`);
      setConfirm(null);
      invalidate();
    },
  });

  const undoMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const res = await undoExceptionResolutions(ids);
      return res.undoneCount;
    },
    onSuccess: (count) => {
      toast.success(`Undone — ${count.toLocaleString()} rows are back in your review list.`);
      setLastBulk(null);
      invalidate();
    },
    onError: (err: unknown) => {
      const t = translateError(err, 'Could not undo all rows');
      setError(`${t.title}. ${t.body}`);
      invalidate();
    },
  });

  React.useEffect(() => {
    if (!approveMutation.isPending) return;
    const timer = setInterval(() => setApproveElapsed((v) => v + 1), 1000);
    return () => clearInterval(timer);
  }, [approveMutation.isPending]);

  const rows = (preview?.patterns ?? []).filter((p) => p.count > 0);
  if (searchTooLong && !lastBulk) {
    return (
      <Card className="border-primary/20 bg-primary/5 dark:bg-primary/10 shadow-xs overflow-hidden shrink-0">
        <CardContent className="p-3 sm:p-4">
          <h3 className="text-sm font-semibold text-foreground tracking-tight">
            Approve by pattern is paused
          </h3>
          <p className="text-xs text-muted-foreground">
            Your search is too long for safe group approve. Shorten it to 8 words or less, and
            nothing will be approved until you do.
          </p>
        </CardContent>
      </Card>
    );
  }
  if (!preview || (rows.length === 0 && !lastBulk)) return null;

  const searchingGroups =
    staleData ||
    groupApproveBlocked({
      isFetching: previewFetching,
      isPlaceholderData: previewPlaceholder,
      isLoading: previewLoading,
      topQuery: search,
    });
  const busy = approveMutation.isPending || undoMutation.isPending || searchingGroups;
  const symbol = getCurrencySymbol(tenantCurrency);
  const limitLabel = `${symbol}${threshold}`;

  const iconFor = (pattern: PatternBulkPreviewPattern['pattern']) =>
    pattern === 'MONEY_IN_SALES' ? (
      <ArrowDownLeft className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
    ) : pattern === 'MONEY_OUT_EXPENSE' ? (
      <ArrowUpRight className="w-4 h-4 shrink-0 text-muted-foreground" />
    ) : (
      <UserRound className="w-4 h-4 shrink-0 text-muted-foreground" />
    );

  return (
    <Card className="border-primary/20 bg-primary/5 dark:bg-primary/10 shadow-xs overflow-hidden shrink-0">
      <CardContent className="p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground tracking-tight">
              Approve by pattern
            </h3>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {searchingGroups
                ? 'Searching groups… approve waits until results are ready.'
                : search
                  ? `Only rows matching your search “${search}”. Big rows stay one by one below.`
                  : 'Many new names? Approve small rows together. Big rows stay one by one below.'}
            </p>
          </div>
          <div
            className="flex rounded-lg border border-input overflow-hidden shrink-0"
            role="group"
            aria-label="Amount limit"
          >
            {PATTERN_THRESHOLDS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={threshold === value}
                disabled={busy}
                onClick={() => setThreshold(value)}
                className={`h-11 px-3 text-xs font-semibold whitespace-nowrap ${
                  threshold === value
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                Under {symbol}
                {value}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs font-medium text-foreground"
          >
            {error}
          </p>
        )}

        {lastBulk && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
            <span className="text-xs font-medium text-foreground break-words">
              Recorded {lastBulk.ids.length.toLocaleString()} rows as {lastBulk.label}.
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-11 shrink-0 text-xs font-semibold"
              disabled={busy}
              onClick={() => undoMutation.mutate(lastBulk.ids)}
            >
              {undoMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
              ) : (
                <Undo2 className="w-3.5 h-3.5 mr-1" />
              )}
              Undo
            </Button>
          </div>
        )}

        {rows.length > 0 && (
          <ul className="divide-y divide-border/70 rounded-xl border border-border/80 bg-background overflow-hidden">
            {rows.map((row) => (
              <li
                key={`${row.pattern}|${row.currency}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
              >
                {iconFor(row.pattern)}
                <div className="min-w-0 flex-1 basis-44">
                  <div className="font-semibold text-sm text-foreground">
                    {patternTitle(row.pattern, limitLabel)}
                    {row.currency !== tenantCurrency && (
                      <span className="text-xs text-muted-foreground"> · {row.currency}</span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {searchingGroups
                      ? 'Searching groups… · '
                      : `${row.batchCount.toLocaleString()} rows · `}
                    {formatCurrency(Number(row.batchTotalAmountCents) / 100, row.currency)} ·{' '}
                    {patternProfitWords(row.pattern)}
                    {row.count > row.batchCount &&
                      ` · ${row.count.toLocaleString()} match, approve in rounds`}
                  </div>
                </div>
                <Button
                  size="sm"
                  className="h-11 px-3 text-xs font-semibold shrink-0 ml-auto"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setExpenseCode('');
                    setConfirm(row);
                  }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                  {patternLabel(row.pattern)}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {preview.truncated && (
          <p className="text-[11px] text-muted-foreground">
            Your review list is very large, so these counts may grow after each approve round.
          </p>
        )}
        {!preview.ownNameKnown && (
          <p className="text-[11px] text-muted-foreground">
            Own-name check needs your company name — add it in Settings to see own transfers here.
          </p>
        )}
      </CardContent>

      {confirm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm pattern approve"
          onClick={() => !busy && setConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-background p-4 shadow-xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-base font-semibold text-foreground">
              {patternLabel(confirm.pattern)}?
            </h4>
            <p className="text-sm text-muted-foreground">
              {patternTitle(confirm.pattern, limitLabel)} · {confirm.batchCount.toLocaleString()}{' '}
              rows ·{' '}
              <span className="font-semibold text-foreground">
                {formatCurrency(Number(confirm.batchTotalAmountCents) / 100, confirm.currency)}
              </span>
              .
            </p>
            <p className="text-xs text-muted-foreground">
              {patternProfitWords(confirm.pattern)}
              {confirm.pattern !== 'OWN_NAME_PERSONAL' &&
                ` by ${formatCurrency(
                  Math.abs(Number(confirm.profitEffectCents)) / 100,
                  confirm.currency,
                )}`}
              . Each row stays a separate entry in your books. Big rows and rows that need a closer
              look are not included. Undo is available after.
              {confirm.count > confirm.batchCount &&
                ` ${confirm.count.toLocaleString()} rows match — this approves the first ${confirm.batchCount.toLocaleString()}, then approve again for the next round.`}
            </p>
            {confirm.pattern === 'MONEY_OUT_EXPENSE' && (
              <label className="block">
                <span className="text-xs font-medium text-foreground">
                  What was it for? (money out)
                </span>
                <select
                  autoFocus
                  className="mt-1 h-11 w-full rounded-lg border border-input bg-background px-2 text-sm"
                  value={expenseCode}
                  disabled={busy}
                  onChange={(e) => setExpenseCode(e.target.value)}
                >
                  <option value="">Pick what it was for…</option>
                  {groupCategoryOptionsForDirection('OUTFLOW')
                    .filter((o) => o.code !== '3020')
                    .map((option) => (
                      <option key={option.code} value={option.code}>
                        {option.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <div className="flex gap-2 justify-end">
              <Button
                variant="outline"
                className="h-11 px-4 text-sm"
                disabled={busy}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                className="h-11 px-4 text-sm font-semibold"
                disabled={busy || patternConfirmBlocked(confirm.pattern, expenseCode)}
                onClick={() => approveMutation.mutate(confirm)}
              >
                {approveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-1" />}
                {approveMutation.isPending
                  ? `Approving ${confirm.batchCount.toLocaleString()} rows… ${approveElapsed}s`
                  : searchingGroups
                    ? 'Searching groups… approve waits'
                    : `Confirm — approve ${confirm.batchCount.toLocaleString()} rows`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
