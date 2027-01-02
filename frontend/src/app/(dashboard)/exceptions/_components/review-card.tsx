'use client';

import * as React from 'react';
import Link from 'next/link';
import { Check, ChevronRight, Loader2, User, ArrowRight, Undo2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatCurrency, formatIsoDate } from '@/lib/formatters';
import type { ExceptionItem } from '@/lib/api/exceptions';

export interface ReviewCategory {
  code: string;
  name: string;
  type: string;
}

export interface LastApproved {
  exceptionId: string;
  payee: string;
  amount: number;
  currency: string;
  categoryName: string;
}

function plainCategoryName(item: ExceptionItem): string {
  // suggestedCategory is "6010 - Software & Subscriptions"; show the name
  // first, keep the code small/secondary.
  return item.suggestedCategory.replace(/^\d+\s*-\s*/, '');
}

function plainReason(item: ExceptionItem): string {
  if (item.type === 'UNASSIGNED_STATEMENT') {
    // No assign tap exists (round 4 BLOCK): honest delete/choose/upload path.
    return 'This statement needs a bank account, and no rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.';
  }
  if (/duplicate/i.test(item.description)) {
    return 'This looks like it may have been paid twice. Check before approving.';
  }
  if (item.direction === 'INFLOW') {
    return 'Money came in and we are not sure what it is for. Confirm what it was for, then we record it.';
  }
  return 'We are not sure who this was paid to. Confirm what it was for, then we record it.';
}

export function ReviewCard({
  item,
  position,
  total,
  categories,
  selectedCategoryCode,
  onCategoryChange,
  onApprove,
  onPersonal,
  onSkip,
  busy,
  lastApproved,
  onUndo,
  undoBusy,
}: {
  item: ExceptionItem;
  position: number;
  total: number;
  categories: ReviewCategory[];
  selectedCategoryCode: string;
  onCategoryChange: (code: string) => void;
  onApprove: () => void;
  onPersonal: () => void;
  onSkip: () => void;
  busy: boolean;
  lastApproved: LastApproved | null;
  onUndo?: () => void;
  undoBusy?: boolean;
}) {
  const [changing, setChanging] = React.useState(false);
  React.useEffect(() => setChanging(false), [item.id]);

  const needsAccount = item.type === 'UNASSIGNED_STATEMENT' || !item.suggestedAccountCode;
  const selectedCategory = categories.find((c) => c.code === selectedCategoryCode);
  const sure = item.confidenceScore >= 80;
  const isSample = /sample/i.test(item.cleanPayee) || /sample/i.test(item.rawMemo || '');

  return (
    <div
      data-review-card
      tabIndex={-1}
      aria-label="Review card. Press Enter here to approve."
      className="mx-auto w-full max-w-xl space-y-3 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
    >
      {/* Progress */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {position} of {total} to review
          </span>
          <span>{total - position} left after this</span>
        </div>
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={position}
          aria-valuemin={1}
          aria-valuemax={total}
        >
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${Math.min(100, (position / Math.max(1, total)) * 100)}%` }}
          />
        </div>
      </div>

      {lastApproved && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
          <span className="min-w-0 flex-1 break-words">
            <Check className="mr-1 inline h-3.5 w-3.5" />
            Recorded: {lastApproved.payee} ·{' '}
            {formatCurrency(lastApproved.amount, lastApproved.currency)} →{' '}
            {lastApproved.categoryName}
          </span>
          {onUndo && (
            <Button
              size="sm"
              variant="outline"
              className="min-h-11 shrink-0 px-2 text-xs"
              onClick={onUndo}
              disabled={undoBusy}
            >
              {undoBusy ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Undo2 className="mr-1 h-3.5 w-3.5" />
              )}
              Undo
            </Button>
          )}
        </div>
      )}

      <Card className="border-border/80 shadow-xs">
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="text-xs font-semibold">
              {item.friendlyTypeLabel}
            </Badge>
            {isSample && (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-xs font-semibold text-amber-700 dark:text-amber-300"
              >
                SAMPLE
              </Badge>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {sure ? 'We are fairly sure' : 'Not sure — your call'}
            </span>
          </div>

          <div className="space-y-1">
            <h2 className="break-words text-xl font-bold tracking-tight text-foreground">
              {item.cleanPayee}
            </h2>
            <p className="text-sm text-muted-foreground">
              {formatIsoDate(item.date)} · {item.direction === 'INFLOW' ? 'Money in' : 'Money out'}
            </p>
            <p
              className={`text-3xl font-bold tracking-tight ${
                item.direction === 'INFLOW'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-foreground'
              }`}
            >
              {item.direction === 'INFLOW' ? '+' : '−'}
              {formatCurrency(item.amount, item.currency)}
            </p>
            {item.rawMemo && item.rawMemo !== item.cleanPayee && (
              <p className="break-words pt-1 text-xs text-muted-foreground">
                Bank memo: {item.rawMemo}
              </p>
            )}
          </div>

          <p className="text-sm leading-relaxed text-muted-foreground">{plainReason(item)}</p>

          {needsAccount ? (
            <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
              <p className="text-sm font-medium text-foreground">
                This statement needs a bank account, and no rows were added. Delete the Needs
                Review copy in Statement History, choose the bank account on the upload screen,
                then upload it again.
              </p>
              <Button asChild size="sm" variant="outline">
                <Link href="/banking#bank-files">
                  Open Statement History <ArrowRight className="ml-1 h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          ) : (
            <div className="space-y-2 rounded-xl bg-muted/50 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                We think it was for
              </p>
              <p className="break-words text-base font-semibold text-foreground">
                {selectedCategory ? selectedCategory.name : plainCategoryName(item)}
                {selectedCategoryCode && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    code {selectedCategoryCode}
                  </span>
                )}
              </p>
              {changing ? (
                <select
                  aria-label="Choose what it was for"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                  value={selectedCategoryCode}
                  onChange={(e) => onCategoryChange(e.target.value)}
                >
                  {categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  type="button"
                  onClick={() => setChanging(true)}
                  className="text-sm font-medium text-primary underline underline-offset-4"
                >
                  Change
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button
              size="lg"
              className="h-12 font-semibold"
              onClick={onApprove}
              disabled={busy || needsAccount}
            >
              {busy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Check className="mr-1.5 h-4 w-4" />
              )}
              Yes, record it
            </Button>
            <Button
              size="lg"
              variant="outline"
              className="h-12"
              onClick={onPersonal}
              disabled={busy || needsAccount}
            >
              <User className="mr-1.5 h-4 w-4" />
              Personal
            </Button>
            <Button size="lg" variant="ghost" className="h-12" onClick={onSkip} disabled={busy}>
              Skip for now
              <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
          <p className="text-center text-xs text-muted-foreground">
            Approving records this in your books. Made a mistake? Use Undo after recording — it
            reverses the entry and brings the card back.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
