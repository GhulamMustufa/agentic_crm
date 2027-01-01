'use client';

import * as React from 'react';
import {
  Sparkles,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  Loader2,
  AlertTriangle,
  Undo2,
  Search,
  ArrowDownLeft,
  ArrowUpRight,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  exceptionKeys,
  ExceptionCluster,
  ExceptionItem,
  getExceptionClusters,
  resolveExceptionGroups,
  undoExceptionResolutions,
} from '@/lib/api/exceptions';
import { groupExceptionsForApproval, type ExceptionGroup } from '@/lib/upload-progress';
import {
  evaluateGroupSafety,
  GROUP_CATEGORY_OPTIONS,
  groupCategoryOptionsForDirection,
} from '@/lib/group-approval';
import {
  filterGroups,
  filterGroupsByTopAndOwn,
  topSearchForGroups,
  quickChipsFor,
  visibleGroups,
  groupApproveBlocked,
  GROUP_PAGE_SIZE,
  type GroupDirectionFilter,
} from '@/lib/group-list';
import { bulkActionsFor, selectionSummary } from '@/lib/smart-bulk';
import { formatCurrency } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';

interface GroupCard {
  key: string;
  payee: string;
  category: string;
  accountCode?: string;
  accountId?: string;
  count: number;
  totalAmount: number;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  minConfidence?: number;
  safe: boolean;
  blockReason?: string;
  exceptionIds: string[];
  rowAmountsCents?: string[];
  amountsTruncated?: boolean;
}

interface ApproveArgs {
  cards: GroupCard[];
  accountCode?: string;
  categoryChosenByUser: boolean;
  label: string;
}

/**
 * Group approval with fewer taps, safely:
 * - Safe group (normal category, every row 90%+ sure): 1 tap, no confirm.
 * - Approve all safe groups: 1 tap.
 * - Unsure / danger category (e.g. Retained Earnings at 45%): bulk approve
 *   blocked, red warning, user picks a category once or taps Personal.
 * - Every bulk action shows an Undo bar. Rows stay separate book entries;
 *   only the user decision is merged. Server enforces the same rules.
 */
export function ExceptionClustersBanner({
  items = [],
  topSearch = '',
  listStale = false,
}: {
  items?: ExceptionItem[];
  topSearch?: string;
  /** Review list rows are stale (search typed/cleared, fetching). */
  listStale?: boolean;
}) {
  const queryClient = useQueryClient();
  const tenantCurrency = useTenantCurrency();
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [direction, setDirection] = React.useState<GroupDirectionFilter>('ALL');
  const [pickerOpen, setPickerOpen] = React.useState<Record<string, boolean>>({});
  const [lastBulk, setLastBulk] = React.useState<{ ids: string[]; label: string } | null>(null);
  // Smart bulk: tick many groups, approve once. Confirm shows totals first.
  const [selected, setSelected] = React.useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = React.useState<{
    code: string | null;
    label: string;
    pickDirection?: 'INFLOW' | 'OUTFLOW';
  } | null>(null);
  const [expenseCode, setExpenseCode] = React.useState('');
  const [approveElapsed, setApproveElapsed] = React.useState(0);

  const topQuery = topSearchForGroups(topSearch);
  const {
    data: clusters = [],
    isLoading,
    isFetching,
    isPlaceholderData,
    isError,
    refetch,
  } = useQuery<ExceptionCluster[]>({
    queryKey: exceptionKeys.clusters(topQuery),
    queryFn: ({ signal }) => getExceptionClusters(topQuery, signal),
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
    queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
  };

  const approveMutation = useMutation({
    // ONE server call for all groups (was one call per group, then
    // one-by-one rows on the server — 62 rows spun for a long time).
    mutationFn: async ({ cards, accountCode, categoryChosenByUser }: ApproveArgs) => {
      const startedAt = Date.now();
      const res = await resolveExceptionGroups({
        groups: cards.map((card) => ({
          payee: card.payee,
          accountId: categoryChosenByUser ? undefined : card.accountId,
          accountCode: categoryChosenByUser ? accountCode : card.accountCode,
          exceptionIds: card.exceptionIds,
          categoryChosenByUser,
        })),
        rememberRule: true,
      });
      return {
        resolved: res.resolvedCount,
        resolvedIds: res.resolvedExceptionIds,
        seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
      };
    },
    onMutate: () => setApproveElapsed(0),
    onSuccess: ({ resolved, resolvedIds, seconds }, args) => {
      if (resolved === 0) {
        showFriendlyError(new Error('Pick what it was for first. Nothing was recorded.'), {
          onAction: () =>
            document
              .getElementById('approve-groups')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        });
        invalidate();
        return;
      }
      toast.success(
        `Approved ${resolved.toLocaleString()} rows (${args.label}) in ${seconds}s. Each row stays a separate entry in your books.`,
      );
      setLastBulk({ ids: resolvedIds, label: args.label });
      setSelected({});
      setConfirm(null);
      setExpenseCode('');
      invalidate();
    },
    onError: (err: unknown, args) => {
      showFriendlyError(err, {
        fallbackTitle: 'Could not approve this group',
        onAction: () => approveMutation.mutate(args),
      });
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
    onError: (err: unknown, ids) => {
      showFriendlyError(err, {
        fallbackTitle: 'Could not undo all rows',
        onAction: () => undoMutation.mutate(ids),
      });
      invalidate();
    },
  });

  const serverCards: GroupCard[] = clusters
    .filter((c) => c.count >= 2)
    .map((cluster) => {
      const minConfidence =
        typeof cluster.minConfidence === 'number'
          ? Math.round(
              cluster.minConfidence <= 1 ? cluster.minConfidence * 100 : cluster.minConfidence,
            )
          : undefined;
      const safety =
        typeof cluster.bulkSafe === 'boolean'
          ? { safe: cluster.bulkSafe, reason: cluster.bulkBlockReason }
          : evaluateGroupSafety({
              category: cluster.suggestedCategory,
              accountCode: cluster.suggestedAccountCode,
              minConfidence,
            });
      return {
        key: `server:${cluster.payee}|${cluster.direction}|${cluster.currency}|${cluster.suggestedAccountId ?? ''}`,
        payee: cluster.payee,
        category: cluster.suggestedCategory,
        accountCode: cluster.suggestedAccountCode,
        accountId: cluster.suggestedAccountId,
        count: cluster.count,
        totalAmount: Number(cluster.totalAmountCents) / 100,
        currency: cluster.currency || tenantCurrency,
        direction: cluster.direction,
        minConfidence,
        safe: safety.safe,
        blockReason: safety.reason,
        exceptionIds: cluster.exceptionIds,
        rowAmountsCents: cluster.rowAmountsCents,
        amountsTruncated: cluster.amountsTruncated,
      };
    });

  const localGroups: ExceptionGroup[] =
    serverCards.length === 0 && !topQuery && !isError && !listStale
      ? groupExceptionsForApproval(items)
      : [];
  const localCards: GroupCard[] = localGroups.map((group) => {
    const categoryName = group.category.replace(/^\d+\s*-\s*/, '');
    const safety = evaluateGroupSafety({
      category: categoryName,
      accountCode: group.accountCode,
      minConfidence: group.minConfidence,
    });
    return {
      key: `local:${group.key}`,
      payee: group.payee,
      category: categoryName,
      accountCode: group.accountCode,
      count: group.count,
      totalAmount: group.totalAmount,
      currency: group.currency || tenantCurrency,
      direction: group.direction,
      minConfidence: group.minConfidence,
      safe: safety.safe,
      blockReason: safety.reason,
      exceptionIds: group.exceptionIds,
      rowAmountsCents: group.rowAmountsCents,
      amountsTruncated: group.amountsTruncated,
    };
  });

  const cards = serverCards.length > 0 ? serverCards : localCards;
  // Server groups already follow top search; local fallback must
  // match top + group search. Group-box search narrows further.
  const filteredCards =
    serverCards.length > 0
      ? filterGroups(cards, search, direction)
      : filterGroupsByTopAndOwn(cards, topQuery, search, direction);
  // Badges + Approve-all-safe follow the shown (searched) groups,
  // never hidden ones.
  const safeCards = filteredCards.filter((c) => c.safe);
  const safeRows = safeCards.reduce((sum, c) => sum + c.count, 0);
  const totalRows = filteredCards.reduce((sum, c) => sum + c.count, 0);
  const visibleCards = visibleGroups(filteredCards, showAll);
  const unsureCount = cards.filter((c) => !c.safe).length;
  // Stale shown groups (own query fetching/placeholder, or the list
  // search just changed/cleared) block every group approve — chips,
  // Personal, approve-all-safe and the confirm modal (busy below).
  const searchingGroups =
    listStale || groupApproveBlocked({ isFetching, isPlaceholderData, isLoading, topQuery });
  const busy = approveMutation.isPending || undoMutation.isPending || searchingGroups;
  const selectedCards = cards.filter((c) => selected[c.key]);
  const summary = selectionSummary(selectedCards);
  const bulkActions = bulkActionsFor(summary);
  const allVisibleSelected = visibleCards.length > 0 && visibleCards.every((c) => selected[c.key]);

  React.useEffect(() => {
    setSelected({});
    setShowAll(false);
  }, [topQuery]);

  React.useEffect(() => {
    if (!approveMutation.isPending) return;
    const timer = setInterval(() => setApproveElapsed((v) => v + 1), 1000);
    return () => clearInterval(timer);
  }, [approveMutation.isPending]);

  if (isLoading || (isFetching && topQuery && cards.length === 0)) {
    return (
      <Card className="border-primary/20 bg-primary/5 shadow-xs shrink-0">
        <CardContent className="p-3 text-xs text-muted-foreground flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {topQuery ? `Searching same-name groups for “${topQuery}”…` : 'Loading same-name groups…'}
        </CardContent>
      </Card>
    );
  }
  if (isError) {
    return (
      <Card className="border-primary/20 bg-primary/5 shadow-xs shrink-0">
        <CardContent className="p-3 text-xs text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
          <span>Could not load same-name groups. Your rows are safe below.</span>
          <Button
            size="sm"
            variant="outline"
            className="min-h-11 text-xs"
            onClick={() => void refetch()}
          >
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  }
  if (cards.length === 0) {
    if (!topQuery) return null;
    return (
      <Card className="border-primary/20 bg-primary/5 shadow-xs shrink-0">
        <CardContent className="p-3 text-xs text-muted-foreground">
          No same-name groups match &ldquo;{topQuery}&rdquo;. Clear the top search to see all
          groups.
        </CardContent>
      </Card>
    );
  }

  const approveSafeGroup = (card: GroupCard) =>
    approveMutation.mutate({
      cards: [card],
      categoryChosenByUser: false,
      label: card.payee,
    });

  const approveAllSafe = () =>
    approveMutation.mutate({
      cards: safeCards,
      categoryChosenByUser: false,
      label: `${safeCards.length} safe groups`,
    });

  const approveWithCategory = (card: GroupCard, accountCode: string, label: string) =>
    approveMutation.mutate({
      cards: [card],
      accountCode,
      categoryChosenByUser: true,
      label,
    });

  const toggleSelected = (key: string) => setSelected((prev) => ({ ...prev, [key]: !prev[key] }));

  const toggleSelectVisible = () =>
    setSelected((prev) => {
      const next = { ...prev };
      for (const card of visibleCards) next[card.key] = !allVisibleSelected;
      return next;
    });

  // One server call for all groups; each group keeps its own direction
  // rule and the server re-checks Sales=money in / Expense=money out.
  const approveSelected = () => {
    if (!confirm) return;
    const code = confirm.code ?? expenseCode;
    if (!code || selectedCards.length === 0) return;
    approveMutation.mutate({
      cards: selectedCards,
      accountCode: code,
      categoryChosenByUser: true,
      label: `${summary.groups} groups as ${
        code === '4010'
          ? 'Sales'
          : code === '3020'
            ? 'Personal'
            : GROUP_CATEGORY_OPTIONS.find((o) => o.code === code)?.name || 'Expense'
      }`,
    });
  };

  return (
    <Card className="border-primary/20 bg-primary/5 dark:bg-primary/10 shadow-xs overflow-hidden shrink-0">
      <div className="p-3 sm:p-3.5 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-1.5 rounded-lg bg-primary text-primary-foreground shrink-0 shadow-xs">
            <Layers className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs sm:text-sm font-semibold text-foreground tracking-tight">
                Approve same-name groups
              </h3>
              <Badge
                variant="secondary"
                className="text-xs bg-primary/15 text-primary border-none font-semibold px-2.5 py-0.5"
              >
                {searchingGroups
                  ? 'Searching groups…'
                  : `${filteredCards.length} ${filteredCards.length === 1 ? 'group' : 'groups'} · ${totalRows.toLocaleString()} rows`}
              </Badge>
              {!searchingGroups && safeCards.length > 0 && (
                <Badge
                  variant="outline"
                  className="text-xs font-semibold border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/5 px-2 py-0.5"
                >
                  {safeCards.length} safe · {safeRows.toLocaleString()} rows
                </Badge>
              )}
            </div>
            {searchingGroups ? (
              <p className="text-xs font-medium text-foreground" aria-live="polite">
                Searching groups… approve waits until results are ready.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground hidden sm:block">
                Safe groups approve in 1 tap. Unsure groups: pick what it was for first.
                {serverCards.length === 0 && ' Groups below are from rows loaded on this page.'}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {safeCards.length > 1 && (
            <Button
              size="sm"
              className="h-8 px-3 text-xs font-semibold"
              disabled={busy}
              onClick={approveAllSafe}
            >
              {approveMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
              )}
              {searchingGroups
                ? 'Searching groups…'
                : `Approve all safe groups (${safeRows.toLocaleString()} rows)`}
            </Button>
          )}
          <Button
            variant={isExpanded ? 'ghost' : 'outline'}
            size="sm"
            className={`min-h-11 sm:min-h-11 px-2.5 sm:px-3 text-xs font-medium ${
              isExpanded
                ? 'text-muted-foreground hover:text-foreground'
                : 'border-primary/30 text-primary hover:bg-primary/10'
            }`}
            onClick={() => setIsExpanded((prev) => !prev)}
          >
            {isExpanded ? (
              <>
                Hide groups <ChevronUp className="w-3.5 h-3.5 ml-1" />
              </>
            ) : (
              <>
                See groups ({filteredCards.length}) <ChevronDown className="w-3.5 h-3.5 ml-1" />
              </>
            )}
          </Button>
        </div>
      </div>

      {lastBulk && (
        <div className="mx-3 mb-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
          <span className="text-xs font-medium text-foreground break-words">
            Recorded {lastBulk.ids.length.toLocaleString()} rows ({lastBulk.label}).
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs font-semibold"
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

      {isExpanded && (
        <CardContent className="p-3 sm:p-4 pt-2.5 border-t border-primary/10 bg-background/50 space-y-2.5">
          {unsureCount > 0 && (
            <p className="flex items-center gap-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs font-medium text-foreground">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              {unsureCount} {unsureCount === 1 ? 'group is' : 'groups are'} not sure yet — pick what
              it was for first. Safe groups approve in 1 tap.
            </p>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <label className="relative flex-1 min-w-0">
              <span className="sr-only">Search groups by name</span>
              <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setShowAll(false);
                }}
                placeholder="Search name…"
                className="h-10 w-full rounded-lg border border-input bg-background pl-8 pr-3 text-sm outline-none focus:ring-2 focus:ring-primary/40"
              />
            </label>
            <div
              className="flex rounded-lg border border-input overflow-hidden shrink-0"
              role="group"
              aria-label="Filter by money direction"
            >
              {(
                [
                  ['ALL', 'All'],
                  ['INFLOW', 'Money in'],
                  ['OUTFLOW', 'Money out'],
                ] as [GroupDirectionFilter, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={direction === value}
                  onClick={() => {
                    setDirection(value);
                    setShowAll(false);
                  }}
                  className={`h-10 px-3 text-xs font-semibold whitespace-nowrap ${
                    direction === value
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer min-h-10">
              <input
                type="checkbox"
                className="h-5 w-5 accent-primary"
                checked={allVisibleSelected}
                disabled={busy || visibleCards.length === 0}
                onChange={toggleSelectVisible}
              />
              Select shown groups
            </label>
            <span className="text-[11px] text-muted-foreground">
              Tick many groups, approve once as Sales, Personal or Expense.
            </span>
          </div>

          {summary.groups > 0 && (
            <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-background px-3 py-2 shadow-md">
              <span className="text-xs font-semibold text-foreground">
                {summary.groups} {summary.groups === 1 ? 'group' : 'groups'} ·{' '}
                {summary.rows.toLocaleString()} rows ·{' '}
                {summary.mixedCurrency
                  ? 'mixed currencies'
                  : formatCurrency(summary.totalAmount, summary.currency || tenantCurrency)}
                {summary.direction === 'MIXED'
                  ? ' · money in + out'
                  : summary.direction === 'INFLOW'
                    ? ' · money in'
                    : ' · money out'}
              </span>
              {summary.mixedCurrency ? (
                <span className="text-xs text-muted-foreground">Pick one currency at a time.</span>
              ) : (
                bulkActions.map((action) => (
                  <Button
                    key={action.label}
                    size="sm"
                    className="h-10 px-3 text-xs font-semibold"
                    disabled={busy}
                    onClick={() => setConfirm(action)}
                  >
                    {action.label}
                  </Button>
                ))
              )}
              {summary.direction === 'MIXED' && !summary.mixedCurrency && (
                <span className="text-[11px] text-muted-foreground">
                  Sales/Expense need one direction — Personal works for both.
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-10 px-2 text-xs"
                disabled={busy}
                onClick={() => setSelected({})}
              >
                Clear
              </Button>
            </div>
          )}

          {filteredCards.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No same-name groups match. Clear search or filter.
            </p>
          ) : (
            <ul className="divide-y divide-border/70 rounded-xl border border-border/80 bg-background overflow-hidden">
              {visibleCards.map((card) => {
                const moneyIn = card.direction === 'INFLOW';
                const picker = !!pickerOpen[card.key];
                return (
                  <li
                    key={card.key}
                    className={`px-3 py-2.5 ${selected[card.key] ? 'bg-primary/5' : ''}`}
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <label className="flex items-center min-h-10 cursor-pointer shrink-0">
                        <span className="sr-only">Select group {card.payee}</span>
                        <input
                          type="checkbox"
                          className="h-5 w-5 accent-primary"
                          checked={!!selected[card.key]}
                          disabled={busy}
                          onChange={() => toggleSelected(card.key)}
                        />
                      </label>
                      <div className="min-w-0 flex-1 basis-40">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-sm text-foreground truncate">
                            {card.payee}
                          </span>
                          <span className="text-[11px] text-muted-foreground shrink-0">
                            {card.count.toLocaleString()} rows
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          {card.safe ? card.category : 'Not sure yet'}
                          {typeof card.minConfidence === 'number' &&
                            ` · ${card.minConfidence}% sure`}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-sm text-foreground whitespace-nowrap">
                          {formatCurrency(card.totalAmount, card.currency)}
                        </div>
                        <div
                          className={`flex items-center justify-end gap-0.5 text-[11px] font-medium ${
                            moneyIn
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-muted-foreground'
                          }`}
                        >
                          {moneyIn ? (
                            <ArrowDownLeft className="w-3 h-3" />
                          ) : (
                            <ArrowUpRight className="w-3 h-3" />
                          )}
                          money {moneyIn ? 'in' : 'out'}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                        {card.safe ? (
                          <Button
                            size="sm"
                            className="h-10 px-3 text-xs font-semibold"
                            disabled={busy}
                            onClick={() => approveSafeGroup(card)}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                            Approve
                          </Button>
                        ) : (
                          <>
                            {quickChipsFor(card.direction).map((chip) => (
                              <button
                                key={chip.label}
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  chip.code
                                    ? approveWithCategory(
                                        card,
                                        chip.code,
                                        `${card.payee} as ${chip.label}`,
                                      )
                                    : setPickerOpen((prev) => ({
                                        ...prev,
                                        [card.key]: !prev[card.key],
                                      }))
                                }
                                className="h-10 px-3 rounded-full border border-primary/40 text-primary text-xs font-semibold hover:bg-primary/10 disabled:opacity-50 whitespace-nowrap"
                              >
                                {chip.label}
                              </button>
                            ))}
                            <button
                              type="button"
                              disabled={busy}
                              aria-expanded={picker}
                              onClick={() =>
                                setPickerOpen((prev) => ({
                                  ...prev,
                                  [card.key]: !prev[card.key],
                                }))
                              }
                              className="h-10 px-2.5 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 whitespace-nowrap"
                            >
                              Other…
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {!card.safe && picker && (
                      <label className="mt-2 block">
                        <span className="sr-only">Pick what it was for: {card.payee}</span>
                        <select
                          autoFocus
                          className="h-10 w-full sm:w-80 rounded-lg border border-input bg-background px-2 text-sm"
                          value=""
                          disabled={busy}
                          onChange={(e) => {
                            const code = e.target.value;
                            if (!code) return;
                            approveWithCategory(
                              card,
                              code,
                              `${card.payee} as ${
                                GROUP_CATEGORY_OPTIONS.find((o) => o.code === code)?.name ||
                                'picked choice'
                              }`,
                            );
                          }}
                        >
                          <option value="">
                            Pick what it was for, all {card.count.toLocaleString()} rows…
                          </option>
                          {groupCategoryOptionsForDirection(card.direction).map((option) => (
                            <option key={option.code} value={option.code}>
                              {option.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {filteredCards.length > GROUP_PAGE_SIZE && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 text-xs text-primary"
              onClick={() => setShowAll((prev) => !prev)}
            >
              {showAll
                ? 'Show fewer'
                : `See more (${filteredCards.length - GROUP_PAGE_SIZE} more groups)`}
              {showAll ? (
                <ChevronUp className="w-3.5 h-3.5 ml-1" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 ml-1" />
              )}
            </Button>
          )}
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            Duplicates and totals that do not add up are never grouped — check those one by one
            below.
          </p>
        </CardContent>
      )}

      {confirm && summary.groups > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm bulk approve"
          onClick={() => !busy && setConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-background p-4 shadow-xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-base font-semibold text-foreground">{confirm.label}?</h4>
            <p className="text-sm text-muted-foreground">
              {summary.groups} {summary.groups === 1 ? 'group' : 'groups'} ·{' '}
              {summary.rows.toLocaleString()} rows ·{' '}
              <span className="font-semibold text-foreground">
                {formatCurrency(summary.totalAmount, summary.currency || tenantCurrency)}
              </span>{' '}
              {summary.direction === 'MIXED'
                ? 'money in + out'
                : summary.direction === 'INFLOW'
                  ? 'money in'
                  : 'money out'}
              .
            </p>
            <p className="text-xs text-muted-foreground">
              {confirm.code === '4010' &&
                'Each row is recorded as Sales income. Profit goes up. The system remembers these names as Sales next time.'}
              {confirm.code === '3020' &&
                'Each row is recorded as Personal. Profit does not change. The system remembers these names as Personal next time.'}
              {confirm.code === null &&
                (confirm.pickDirection === 'INFLOW'
                  ? 'Pick what the money in was for. The system remembers these names next time.'
                  : 'Each row is recorded as what you pick below. The system remembers these names next time.')}{' '}
              Undo is available after.
            </p>
            {confirm.code === null && (
              <label className="block">
                <span className="text-xs font-medium text-foreground">
                  What was it for? ({confirm.pickDirection === 'INFLOW' ? 'money in' : 'money out'})
                </span>
                <select
                  autoFocus
                  className="mt-1 h-11 w-full rounded-lg border border-input bg-background px-2 text-sm"
                  value={expenseCode}
                  disabled={busy}
                  onChange={(e) => setExpenseCode(e.target.value)}
                >
                  <option value="">Pick what it was for…</option>
                  {groupCategoryOptionsForDirection(confirm.pickDirection ?? 'OUTFLOW').map(
                    (option) => (
                      <option key={option.code} value={option.code}>
                        {option.name}
                      </option>
                    ),
                  )}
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
                disabled={busy || (confirm.code === null && !expenseCode)}
                onClick={approveSelected}
              >
                {approveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-1" />}
                {approveMutation.isPending
                  ? `Approving ${summary.rows.toLocaleString()} rows… ${approveElapsed}s`
                  : searchingGroups
                    ? 'Searching groups… approve waits'
                    : `Confirm — approve ${summary.rows.toLocaleString()} rows`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
