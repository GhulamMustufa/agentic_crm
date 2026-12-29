'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Check, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  SAMPLE_TRANSACTIONS,
  createDemoState,
  decideDemo,
  formatDemoAmount,
  summarizeDemo,
  parseDemoState,
  type DemoDecision,
} from '@/lib/guest-demo';

const STATUS_LABEL: Record<DemoDecision, string> = {
  pending: 'Waiting for your OK',
  approved: 'Approved by you',
  rejected: 'Rejected by you',
};

const DEMO_STORAGE_KEY = 'crm-guest-demo-progress';

export function DemoClient() {
  const [state, setState] = React.useState(createDemoState);
  const [restored, setRestored] = React.useState(false);

  React.useEffect(() => {
    try {
      setState(parseDemoState(window.localStorage.getItem(DEMO_STORAGE_KEY)));
    } catch { /* fresh start */ }
    setRestored(true);
  }, []);

  React.useEffect(() => {
    if (!restored) return;
    try { window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  }, [state, restored]);

  const startAgain = () => {
    setState(createDemoState());
    try { window.localStorage.removeItem(DEMO_STORAGE_KEY); } catch { /* ignore */ }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const summary = summarizeDemo(SAMPLE_TRANSACTIONS, state);

  const decide = (id: string, decision: DemoDecision) =>
    setState((current) => decideDemo(current, id, decision));

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      <Link
        href="/"
        className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to home
      </Link>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Badge className="bg-amber-500 px-3 py-1 text-xs font-bold tracking-wide text-black uppercase">
          Sample data only
        </Badge>
        <span className="text-sm text-muted-foreground">No login needed</span>
      </div>

      <h1 className="mt-4 text-3xl font-extrabold tracking-tight break-words sm:text-5xl">
        Try the sample demo
      </h1>
      <p className="mt-3 max-w-2xl text-base leading-relaxed text-muted-foreground">
        These rows are made up, in US dollars (US$). They are not real money. Your taps are kept only in this browser, so refresh does not lose your place. Nothing is sent anywhere.
      </p>

      <section
        aria-label="How human approval works"
        className="mt-8 grid gap-3 rounded-3xl border border-primary/25 bg-primary/5 p-5 sm:grid-cols-3 sm:p-6"
      >
        <div>
          <p className="font-bold">1. AI suggests</p>
          <p className="mt-1 text-sm text-muted-foreground">
            The AI suggests a category for each row. A suggestion is not final.
          </p>
        </div>
        <div>
          <p className="font-bold">2. You decide</p>
          <p className="mt-1 text-sm text-muted-foreground">
            You approve or reject each row. Nothing is final until you say yes.
          </p>
        </div>
        <div>
          <p className="font-bold">3. Only approved rows count</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Waiting and rejected rows stay out of the sample totals below.
          </p>
        </div>
      </section>

      <section
        aria-label="Sample totals"
        aria-live="polite"
        className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Waiting
          </p>
          <p className="mt-1 text-2xl font-extrabold">{summary.pending}</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Approved
          </p>
          <p className="mt-1 text-2xl font-extrabold">{summary.approved}</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Rejected
          </p>
          <p className="mt-1 text-2xl font-extrabold">{summary.rejected}</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Sample net approved
          </p>
          <p className="mt-1 text-2xl font-extrabold break-words">
            {formatDemoAmount(summary.netApprovedCents)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            In {formatDemoAmount(summary.approvedInCents)} · Out{' '}
            {formatDemoAmount(summary.approvedOutCents)}
          </p>
        </div>
      </section>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">Sample rows — your turn</h2>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={startAgain}
        >
          <RotateCcw className="h-4 w-4" />
          Start again
        </Button>
      </div>

      <ul className="mt-4 space-y-3">
        {SAMPLE_TRANSACTIONS.map((transaction) => {
          const decision = state[transaction.id] ?? 'pending';
          return (
            <li
              key={transaction.id}
              className="rounded-2xl border border-border bg-card p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="font-bold uppercase">
                      Sample
                    </Badge>
                    <span className="text-xs text-muted-foreground">{transaction.dateLabel}</span>
                    <Badge variant="outline">{transaction.category}</Badge>
                  </div>
                  <p className="mt-2 font-bold break-words">{transaction.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{transaction.note}</p>
                  <p className="mt-2 text-sm font-semibold" aria-live="polite">
                    {STATUS_LABEL[decision]}
                  </p>
                </div>
                <p
                  className={`text-lg font-extrabold whitespace-nowrap ${
                    transaction.amountCents > 0 ? 'text-emerald-600' : 'text-foreground'
                  }`}
                >
                  {transaction.amountCents > 0 ? '+' : ''}
                  {formatDemoAmount(transaction.amountCents)}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  type="button"
                  className="min-h-11 flex-1 sm:flex-none"
                  variant={decision === 'approved' ? 'default' : 'outline'}
                  aria-pressed={decision === 'approved'}
                  aria-label={`Approve ${transaction.name}`}
                  onClick={() => decide(transaction.id, 'approved')}
                >
                  <Check className="h-4 w-4" />
                  Approve
                </Button>
                <Button
                  type="button"
                  className="min-h-11 flex-1 sm:flex-none"
                  variant={decision === 'rejected' ? 'destructive' : 'outline'}
                  aria-pressed={decision === 'rejected'}
                  aria-label={`Reject ${transaction.name}`}
                  onClick={() => decide(transaction.id, 'rejected')}
                >
                  <X className="h-4 w-4" />
                  Reject
                </Button>
                {decision !== 'pending' && (
                  <Button
                    type="button"
                    className="min-h-11 flex-1 sm:flex-none"
                    variant="ghost"
                    aria-label={`Undo decision for ${transaction.name}`}
                    onClick={() => decide(transaction.id, 'pending')}
                  >
                    <RotateCcw className="h-4 w-4" />
                    Undo
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {summary.allDecided && (
        <section
          aria-live="polite"
          className="mt-6 rounded-3xl border border-emerald-500/30 bg-emerald-500/10 p-5 sm:p-6"
        >
          <p className="flex items-center gap-2 font-bold">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            All sample rows decided by you
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            That is the idea: AI does the sorting work, and a human gives the final OK. In the real
            app, you would then see your sorted books and profit report.
          </p>
        </section>
      )}

      <div className="mt-6 flex justify-center">
        <Button type="button" variant="outline" className="min-h-11" onClick={startAgain}>
          <RotateCcw className="h-4 w-4" />
          Start again
        </Button>
      </div>

      <section className="mt-8 rounded-3xl border border-border bg-muted/30 p-5 text-center sm:p-8">
        <h2 className="text-xl font-bold">Want to try with your own statement?</h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">
          Early access is free now. No card needed. You still approve the rows that need your OK.
        </p>
        <Link href="/register" className="mt-5 inline-block w-full sm:w-auto">
          <Button size="lg" className="min-h-11 w-full sm:w-auto">
            Start early access
            <ArrowRight className="h-4 w-4" />
          </Button>
        </Link>
      </section>
    </main>
  );
}
