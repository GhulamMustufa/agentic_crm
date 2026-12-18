'use client';

import * as React from 'react';
import {
  Sparkles,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  Loader2,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  batchResolveExceptions,
  exceptionKeys,
  ExceptionCluster,
  ExceptionItem,
  getExceptionClusters,
  resolveExceptionCluster,
} from '@/lib/api/exceptions';
import {
  chunkIds,
  groupExceptionsForApproval,
  type ExceptionGroup,
} from '@/lib/upload-progress';
import { formatCurrency } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';

const SHOW_FIRST = 6;

interface GroupCard {
  key: string;
  payee: string;
  category: string;
  count: number;
  totalAmount: number;
  currency: string;
  confidence?: number;
  approve: () => Promise<number>;
}

/**
 * Group approval: same payee (+ same suggested category) approved together,
 * so a very large statement does not mean thousands of single cards.
 * Server clusters cover all pages; if none come back, groups are built from
 * the rows already loaded on this page and approved in chunks of 200
 * (the batch endpoint limit), one chunk after another.
 */
export function ExceptionClustersBanner({ items = [] }: { items?: ExceptionItem[] }) {
  const queryClient = useQueryClient();
  const tenantCurrency = useTenantCurrency();
  const [isExpanded, setIsExpanded] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);
  const [confirmKey, setConfirmKey] = React.useState<string | null>(null);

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
    mutationFn: (card: GroupCard) => card.approve(),
    onSuccess: (resolvedCount, card) => {
      toast.success(
        `Approved ${resolvedCount.toLocaleString()} rows for "${card.payee}" and saved them in your books.`,
      );
      setConfirmKey(null);
      invalidate();
    },
    onError: (_err, card) => {
      toast.error(`Could not approve the "${card.payee}" group. Nothing was changed for rows that failed — please try again.`);
      setConfirmKey(null);
      invalidate();
    },
  });

  const serverCards: GroupCard[] = clusters
    .filter((c) => c.count >= 2)
    .map((cluster) => ({
      key: `server:${cluster.payee}`,
      payee: cluster.payee,
      category: cluster.suggestedCategory,
      count: cluster.count,
      totalAmount: Number(cluster.totalAmountCents) / 100,
      currency: cluster.currency || tenantCurrency,
      confidence:
        cluster.averageConfidence > 1
          ? Math.round(cluster.averageConfidence)
          : Math.round(cluster.averageConfidence * 100),
      approve: async () => {
        const res = await resolveExceptionCluster({
          payee: cluster.payee,
          accountId: cluster.suggestedAccountId,
          accountCode: cluster.suggestedAccountCode,
          action: 'APPROVE',
          rememberRule: true,
          exceptionIds: cluster.exceptionIds,
        });
        return res.resolvedCount;
      },
    }));

  const localGroups: ExceptionGroup[] =
    serverCards.length === 0 ? groupExceptionsForApproval(items) : [];
  const localCards: GroupCard[] = localGroups.map((group) => ({
    key: `local:${group.key}`,
    payee: group.payee,
    category: group.category,
    count: group.count,
    totalAmount: group.totalAmount,
    currency: group.currency || tenantCurrency,
    approve: async () => {
      let done = 0;
      for (const chunk of chunkIds(group.exceptionIds)) {
        await batchResolveExceptions(
          chunk,
          'APPROVE',
          `Group approved: ${group.payee} (${group.category})`,
        );
        done += chunk.length;
      }
      return done;
    },
  }));

  const cards = serverCards.length > 0 ? serverCards : localCards;
  const totalRows = cards.reduce((sum, c) => sum + c.count, 0);
  const visibleCards = showAll ? cards : cards.slice(0, SHOW_FIRST);

  if (isLoading || cards.length === 0) return null;

  return (
    <Card className="border-primary/20 bg-primary/5 dark:bg-primary/10 shadow-xs overflow-hidden shrink-0">
      <div className="p-3 sm:p-3.5 flex items-center justify-between gap-3">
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
            </div>
            <p className="text-xs text-muted-foreground hidden sm:block">
              Same name and same category together — no need to check each row one by one.
              {serverCards.length === 0 && ' Groups below are from rows loaded on this page.'}
            </p>
          </div>
        </div>
        <Button
          variant={isExpanded ? 'ghost' : 'outline'}
          size="sm"
          className={`h-7 sm:h-8 px-2.5 sm:px-3 text-xs shrink-0 font-medium ${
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

      {isExpanded && (
        <CardContent className="p-3 sm:p-4 pt-2.5 border-t border-primary/10 bg-background/50">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {visibleCards.map((card) => {
              const isPendingThis =
                approveMutation.isPending && approveMutation.variables?.key === card.key;
              const isConfirming = confirmKey === card.key;
              return (
                <div
                  key={card.key}
                  className="min-w-0 p-3 rounded-xl border border-border/80 bg-background flex flex-col justify-between gap-2.5 shadow-xs"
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
                      <span className="text-xs text-muted-foreground">total</span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5 break-words">
                        {card.category}
                      </Badge>
                      {typeof card.confidence === 'number' && card.confidence > 0 && (
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/5 px-2 py-0.5"
                        >
                          {card.confidence}% sure
                        </Badge>
                      )}
                    </div>
                  </div>

                  {isConfirming ? (
                    <div className="space-y-1.5">
                      <p className="text-xs text-muted-foreground break-words">
                        Approve all {card.count.toLocaleString()} rows for {card.payee} (
                        {formatCurrency(card.totalAmount, card.currency)}) as {card.category}?
                      </p>
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          className="flex-1 text-xs h-8"
                          disabled={approveMutation.isPending}
                          onClick={() => approveMutation.mutate(card)}
                        >
                          {isPendingThis ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                              Approving…
                            </>
                          ) : (
                            'Yes, approve group'
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-xs h-8"
                          disabled={approveMutation.isPending}
                          onClick={() => setConfirmKey(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      className="w-full text-xs h-8"
                      disabled={approveMutation.isPending}
                      onClick={() => setConfirmKey(card.key)}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                      Approve group ({card.count.toLocaleString()})
                    </Button>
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
            Possible duplicates and totals that do not add up are never grouped — check those
            one by one below.
          </p>
        </CardContent>
      )}
    </Card>
  );
}
