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
  User,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  exceptionKeys,
  ExceptionCluster,
  ExceptionItem,
  getExceptionClusters,
  resolveExceptionCluster,
  undoExceptionResolution,
} from '@/lib/api/exceptions';
import { groupExceptionsForApproval, type ExceptionGroup } from '@/lib/upload-progress';
import { evaluateGroupSafety, GROUP_CATEGORY_OPTIONS } from '@/lib/group-approval';
import { formatCurrency } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';

const SHOW_FIRST = 6;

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
export function ExceptionClustersBanner({ items = [] }: { items?: ExceptionItem[] }) {
  const queryClient = useQueryClient();
  const tenantCurrency = useTenantCurrency();
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);
  const [pickedCategory, setPickedCategory] = React.useState<Record<string, string>>({});
  const [lastBulk, setLastBulk] = React.useState<{ ids: string[]; label: string } | null>(null);

  const { data: clusters = [], isLoading } = useQuery<ExceptionCluster[]>({
    queryKey: exceptionKeys.clusters(),
    queryFn: getExceptionClusters,
    staleTime: 60 * 1000,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
    queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
  };

  const approveMutation = useMutation({
    mutationFn: async ({ cards, accountCode, categoryChosenByUser }: ApproveArgs) => {
      let resolved = 0;
      const resolvedIds: string[] = [];
      for (const card of cards) {
        const res = await resolveExceptionCluster({
          payee: card.payee,
          accountId: categoryChosenByUser ? undefined : card.accountId,
          accountCode: categoryChosenByUser ? accountCode : card.accountCode,
          action: 'APPROVE',
          rememberRule: true,
          exceptionIds: card.exceptionIds,
          categoryChosenByUser,
        });
        resolved += res.resolvedCount;
        resolvedIds.push(...(res.resolvedExceptionIds ?? card.exceptionIds));
      }
      return { resolved, resolvedIds };
    },
    onSuccess: ({ resolved, resolvedIds }, args) => {
      if (resolved === 0) {
        toast.error('Nothing was recorded. Please pick a category for this group first.');
        invalidate();
        return;
      }
      toast.success(
        `Approved ${resolved.toLocaleString()} rows (${args.label}). Each row stays a separate entry in your books.`,
      );
      setLastBulk({ ids: resolvedIds, label: args.label });
      invalidate();
    },
    onError: (err: unknown) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Could not approve this group. Nothing was changed for rows that failed — please try again.';
      toast.error(message);
      invalidate();
    },
  });

  const undoMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += 25) {
        await Promise.all(ids.slice(i, i + 25).map((id) => undoExceptionResolution(id)));
      }
      return ids.length;
    },
    onSuccess: (count) => {
      toast.success(`Undone — ${count.toLocaleString()} rows are back in your review list.`);
      setLastBulk(null);
      invalidate();
    },
    onError: () => {
      toast.error('Could not undo all rows. Please check the review list.');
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
      };
    });

  const localGroups: ExceptionGroup[] =
    serverCards.length === 0 ? groupExceptionsForApproval(items) : [];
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
    };
  });

  const cards = serverCards.length > 0 ? serverCards : localCards;
  const safeCards = cards.filter((c) => c.safe);
  const safeRows = safeCards.reduce((sum, c) => sum + c.count, 0);
  const totalRows = cards.reduce((sum, c) => sum + c.count, 0);
  const visibleCards = showAll ? cards : cards.slice(0, SHOW_FIRST);
  const busy = approveMutation.isPending || undoMutation.isPending;

  if (isLoading || cards.length === 0) return null;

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
                Approve in groups
              </h3>
              <Badge
                variant="secondary"
                className="text-xs bg-primary/15 text-primary border-none font-semibold px-2.5 py-0.5"
              >
                {cards.length} {cards.length === 1 ? 'group' : 'groups'} ·{' '}
                {totalRows.toLocaleString()} rows
              </Badge>
              {safeCards.length > 0 && (
                <Badge
                  variant="outline"
                  className="text-xs font-semibold border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/5 px-2 py-0.5"
                >
                  {safeCards.length} safe · {safeRows.toLocaleString()} rows
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground hidden sm:block">
              Safe groups approve in 1 tap. Unsure groups need a category pick first — no wrong
              books.
              {serverCards.length === 0 && ' Groups below are from rows loaded on this page.'}
            </p>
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
              Approve all safe groups ({safeRows.toLocaleString()} rows)
            </Button>
          )}
          <Button
            variant={isExpanded ? 'ghost' : 'outline'}
            size="sm"
            className={`h-7 sm:h-8 px-2.5 sm:px-3 text-xs font-medium ${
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
                See groups ({cards.length}) <ChevronDown className="w-3.5 h-3.5 ml-1" />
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
        <CardContent className="p-3 sm:p-4 pt-2.5 border-t border-primary/10 bg-background/50">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {visibleCards.map((card) => {
              const picked = pickedCategory[card.key] || '';
              return (
                <div
                  key={card.key}
                  className={`min-w-0 p-3 rounded-xl border bg-background flex flex-col justify-between gap-2.5 shadow-xs ${
                    card.safe ? 'border-border/80' : 'border-red-500/40'
                  }`}
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-sm text-foreground break-words min-w-0">
                        {card.payee}
                      </span>
                      <Badge variant="outline" className="text-xs font-mono shrink-0 px-2 py-0.5">
                        {card.count.toLocaleString()} rows
                      </Badge>
                    </div>
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className="text-sm sm:text-base font-bold text-foreground font-mono">
                        {formatCurrency(card.totalAmount, card.currency)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        total · money {card.direction === 'INFLOW' ? 'in' : 'out'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge
                        variant="secondary"
                        className="text-xs font-medium px-2 py-0.5 break-words"
                      >
                        {card.category}
                      </Badge>
                      {typeof card.minConfidence === 'number' && (
                        <Badge
                          variant="outline"
                          className={`text-xs font-semibold px-2 py-0.5 ${
                            card.safe
                              ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/5'
                              : 'border-red-500/40 text-red-600 dark:text-red-400 bg-red-500/10'
                          }`}
                        >
                          {card.minConfidence}% sure
                        </Badge>
                      )}
                    </div>
                    {!card.safe && (
                      <p className="flex items-start gap-1 text-xs font-medium text-red-600 dark:text-red-400">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        {card.blockReason ||
                          'Not safe for group approve. Pick a real category first.'}
                      </p>
                    )}
                  </div>

                  {card.safe ? (
                    <Button
                      size="sm"
                      className="w-full text-xs h-9 font-semibold"
                      disabled={busy}
                      onClick={() => approveSafeGroup(card)}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                      Approve group ({card.count.toLocaleString()})
                    </Button>
                  ) : (
                    <div className="space-y-1.5">
                      <label className="sr-only" htmlFor={`group-category-${card.key}`}>
                        Pick category for {card.payee}
                      </label>
                      <select
                        id={`group-category-${card.key}`}
                        className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                        value={picked}
                        disabled={busy}
                        onChange={(e) =>
                          setPickedCategory((prev) => ({ ...prev, [card.key]: e.target.value }))
                        }
                      >
                        <option value="">
                          Pick category for all {card.count.toLocaleString()} rows…
                        </option>
                        {GROUP_CATEGORY_OPTIONS.map((option) => (
                          <option key={option.code} value={option.code}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          className="flex-1 text-xs h-9 font-semibold"
                          disabled={busy || !picked}
                          onClick={() =>
                            approveWithCategory(
                              card,
                              picked,
                              `${card.payee} as ${
                                GROUP_CATEGORY_OPTIONS.find((o) => o.code === picked)?.name ||
                                'picked category'
                              }`,
                            )
                          }
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                          Use category for all
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-xs h-9 font-semibold"
                          disabled={busy}
                          onClick={() =>
                            approveWithCategory(card, '3020', `${card.payee} as Personal`)
                          }
                        >
                          <User className="w-3.5 h-3.5 mr-1" />
                          Personal
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {cards.length > SHOW_FIRST && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 h-7 text-xs text-primary"
              onClick={() => setShowAll((prev) => !prev)}
            >
              {showAll ? 'Show fewer groups' : `See all ${cards.length} groups`}
              {showAll ? (
                <ChevronUp className="w-3.5 h-3.5 ml-1" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 ml-1" />
              )}
            </Button>
          )}
          <p className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            Possible duplicates and totals that do not add up are never grouped — check those one by
            one below.
          </p>
        </CardContent>
      )}
    </Card>
  );
}
