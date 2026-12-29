'use client';

import * as React from 'react';
import {
  FileSpreadsheet,
  CheckCircle2,
  Sparkles,
  Layers,
  ArrowRight,
  TrendingUp,
  ShieldCheck,
  Building2,
  DollarSign,
  Activity,
  Check,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export function LandingPreview() {
  const [approved, setApproved] = React.useState<Record<string, boolean>>({});
  const [activeTab, setActiveTab] = React.useState<'ingestion' | 'clustering' | 'ledger'>(
    'clustering',
  );

  return (
    <section
      id="preview"
      className="py-10 sm:py-12 bg-muted/20 border-y border-border/60 scroll-mt-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-6">
          <Badge
            variant="outline"
            className="text-xs font-semibold border-primary/30 text-primary bg-primary/5 mb-3"
          >
            <Sparkles className="w-3 h-3 mr-1" />
            See how it looks
          </Badge>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
            From statement to sorted books
          </h2>
          <p className="mt-3 text-sm sm:text-base text-muted-foreground">
            See a sample: upload, check the rows that need your OK, then see profit.
          </p>

          {/* Interactive Feature Tabs */}
          <div
            role="tablist"
            aria-label="Sample steps"
            className="mt-6 inline-flex max-w-full items-center p-1.5 rounded-xl bg-background border border-border shadow-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ingestion'}
              onClick={() => setActiveTab('ingestion')}
              className={`min-h-11 px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer ${
                activeTab === 'ingestion'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              1. Upload
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'clustering'}
              onClick={() => setActiveTab('clustering')}
              className={`min-h-11 px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer ${
                activeTab === 'clustering'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              2. Sort rows
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ledger'}
              onClick={() => setActiveTab('ledger')}
              className={`min-h-11 px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer ${
                activeTab === 'ledger'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              3. Profit report
            </button>
          </div>
        </div>

        {/* Mockup Window Container */}
        <div className="rounded-2xl border border-border/80 bg-card shadow-2xl overflow-hidden max-w-5xl mx-auto">
          {/* Mockup Window Titlebar */}
          <div className="min-h-10 bg-muted/50 border-b border-border/70 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-full bg-rose-500/80" />
              <div className="w-3 h-3 rounded-full bg-amber-500/80" />
              <div className="w-3 h-3 rounded-full bg-emerald-500/80" />
            </div>
            <div className="text-xs font-mono text-muted-foreground font-medium">
              Sample picture — tap Approve to try it
            </div>
            
          </div>

          {/* Window Body */}
          <div className="p-4 sm:p-6 lg:p-8 bg-background min-h-[380px] flex flex-col justify-center">
            {activeTab === 'ingestion' && (
              <div className="space-y-6 animate-in fade-in duration-200">
                <div className="p-6 rounded-xl border border-dashed border-primary/40 bg-primary/5 text-center flex flex-col items-center">
                  <div className="p-3 rounded-xl bg-primary/10 text-primary mb-3">
                    <FileSpreadsheet className="w-8 h-8" />
                  </div>
                  <h4 className="font-semibold text-base text-foreground">
                    Bank_Statement_October_2026.pdf
                  </h4>
                  <p className="text-xs text-muted-foreground mt-1 max-w-md">
                    We read 452 rows from this sample PDF. Opening US$124,590.20, closing US$188,310.45 — totals match.
                  </p>
                  <div className="mt-4 flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className="border-emerald-500/30 text-emerald-600 bg-emerald-500/5 text-xs"
                    >
                      ✓ Totals checked
                    </Badge>
                    <Badge
                      variant="outline"
                      className="border-primary/30 text-primary bg-primary/5 text-xs"
                    >
                      ✓ No repeat rows
                    </Badge>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-border/70 bg-card">
                    <div className="text-muted-foreground">Rows read</div>
                    <div className="text-lg font-bold font-mono text-foreground mt-1">452 Rows</div>
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-0.5 font-medium">
                      Rows read from the file
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-border/70 bg-card">
                    <div className="text-muted-foreground">Matched for you</div>
                    <div className="text-lg font-bold font-mono text-foreground mt-1">
                      398 Items
                    </div>
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-0.5 font-medium">
                      Matched to invoices and bills
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-border/70 bg-card">
                    <div className="text-muted-foreground">Rows needing your OK</div>
                    <div className="text-lg font-bold font-mono text-primary mt-1">
                      54 rows
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 font-medium">
                      Waiting for your OK
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'clustering' && (
              <div className="space-y-4 animate-in fade-in duration-200">
                <div className="p-3.5 rounded-xl border border-primary/20 bg-primary/5 flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="p-1.5 rounded-lg bg-primary text-primary-foreground">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="font-semibold text-sm text-foreground">
                        Rows grouped for fast OK
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Similar rows are grouped, so you can OK many at once:
                      </div>
                    </div>
                  </div>
                  <Badge variant="secondary" className="bg-primary/15 text-primary text-xs">
                    3 groups · 54 rows
                  </Badge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl border border-border bg-card shadow-xs flex flex-col justify-between">
                    <div>
                      <div className="flex justify-between items-start">
                        <span className="font-semibold text-sm">Google Cloud / Workspace</span>
                        <Badge variant="outline" className="text-xs font-mono px-2 py-0.5">
                          18 items
                        </Badge>
                      </div>
                      <div className="text-lg font-bold font-mono mt-2">US$2,410.00</div>
                      <div className="flex items-center gap-1.5 mt-2">
                        <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5">
                          Software
                        </Badge>
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold text-emerald-600 border-emerald-500/30 px-2 py-0.5"
                        >
                          Looks right
                        </Badge>
                      </div>
                    </div>
                    <Button size="sm" variant={approved['Google Cloud / Workspace'] ? 'outline' : 'default'} aria-pressed={!!approved['Google Cloud / Workspace']} onClick={() => setApproved((s) => ({ ...s, 'Google Cloud / Workspace': !s['Google Cloud / Workspace'] }))} className="mt-3.5 min-h-11 text-xs font-semibold gap-1">
                      <Check className="w-3.5 h-3.5" /> {approved['Google Cloud / Workspace'] ? 'Approved ✓ — tap to undo' : 'Approve all (18)'}
                    </Button>
                  </div>

                  <div className="p-3.5 rounded-xl border border-border bg-card shadow-xs flex flex-col justify-between">
                    <div>
                      <div className="flex justify-between items-start">
                        <span className="font-semibold text-sm">Amazon Web Services</span>
                        <Badge variant="outline" className="text-xs font-mono px-2 py-0.5">
                          24 items
                        </Badge>
                      </div>
                      <div className="text-lg font-bold font-mono mt-2">US$6,840.50</div>
                      <div className="flex items-center gap-1.5 mt-2">
                        <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5">
                          Cloud hosting
                        </Badge>
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold text-emerald-600 border-emerald-500/30 px-2 py-0.5"
                        >
                          Looks right
                        </Badge>
                      </div>
                    </div>
                    <Button size="sm" variant={approved['Amazon Web Services'] ? 'outline' : 'default'} aria-pressed={!!approved['Amazon Web Services']} onClick={() => setApproved((s) => ({ ...s, 'Amazon Web Services': !s['Amazon Web Services'] }))} className="mt-3.5 min-h-11 text-xs font-semibold gap-1">
                      <Check className="w-3.5 h-3.5" /> {approved['Amazon Web Services'] ? 'Approved ✓ — tap to undo' : 'Approve all (24)'}
                    </Button>
                  </div>

                  <div className="p-3.5 rounded-xl border border-border bg-card shadow-xs flex flex-col justify-between">
                    <div>
                      <div className="flex justify-between items-start">
                        <span className="font-semibold text-sm">Stripe Merchant Payouts</span>
                        <Badge variant="outline" className="text-xs font-mono px-2 py-0.5">
                          12 items
                        </Badge>
                      </div>
                      <div className="text-lg font-bold font-mono mt-2">US$34,120.00</div>
                      <div className="flex items-center gap-1.5 mt-2">
                        <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5">
                          Customer sales
                        </Badge>
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold text-emerald-600 border-emerald-500/30 px-2 py-0.5"
                        >
                          Looks right
                        </Badge>
                      </div>
                    </div>
                    <Button size="sm" variant={approved['Stripe Merchant Payouts'] ? 'outline' : 'default'} aria-pressed={!!approved['Stripe Merchant Payouts']} onClick={() => setApproved((s) => ({ ...s, 'Stripe Merchant Payouts': !s['Stripe Merchant Payouts'] }))} className="mt-3.5 min-h-11 text-xs font-semibold gap-1">
                      <Check className="w-3.5 h-3.5" /> {approved['Stripe Merchant Payouts'] ? 'Approved ✓ — tap to undo' : 'Approve all (12)'}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'ledger' && (
              <div className="space-y-4 animate-in fade-in duration-200">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-4 rounded-xl border border-border bg-card">
                    <div className="text-xs text-muted-foreground font-medium">
                      Cash balance (checked)
                    </div>
                    <div className="text-2xl font-bold font-mono text-foreground mt-1">
                      US$188,310.45
                    </div>
                    <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" /> Checked against the bank statement
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-border bg-card">
                    <div className="text-xs text-muted-foreground font-medium">Money runway</div>
                    <div className="text-2xl font-bold font-mono text-primary mt-1">
                      14.2 Months
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Based on last 90 days of spending
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-border bg-card">
                    <div className="text-xs text-muted-foreground font-medium">
                      Your books
                    </div>
                    <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                      Ready for your accountant
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Zero unbalanced suspense lines
                    </div>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      Money in and money out match: US$43,370.50 both sides. Difference: US$0.00.
                    </span>
                  </div>
                  <Badge
                    variant="outline"
                    className="border-emerald-500/30 text-emerald-600 bg-background text-xs font-mono font-semibold"
                  >
                    CHECKED
                  </Badge>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
