'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  AlertCircle,
  DollarSign,
  Activity,
  UploadCloud,
  ArrowRight,
  ShieldCheck,
  TrendingUp,
  Sparkles,
  Receipt,
  BarChart3,
  ChevronRight,
  ArrowUpRight,
} from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatCurrency } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';

import { useDashboardOverviewQuery, useFreePlanUsageQuery } from '@/hooks/use-dashboard-queries';

export default function DashboardPage() {
  const tenantCurrency = useTenantCurrency();
  const { data: overview, isLoading: loading } = useDashboardOverviewQuery();
  const { data: freeUsage } = useFreePlanUsageQuery();

  const accounts = overview?.accounts || [];
  const transactionCount = overview?.transactionCount || 0;
  const exceptionsCount = overview?.exceptionsCount || 0;
  const totalBalanceCents = overview?.totalBalanceCents || 0;
  const recentTransactions = overview?.recentTransactions || [];
  const dashboardCurrency = overview?.primaryCurrency || tenantCurrency || 'MYR';

  const formattedBalance = formatCurrency(totalBalanceCents / 100, dashboardCurrency);
  const isEmptyWorkspace = !loading && transactionCount === 0;

  // Empty workspace: one clear first step, no zero KPI/shortcut cards.
  if (isEmptyWorkspace) {
    return (
      <div className="flex flex-col gap-6 max-w-3xl mx-auto w-full">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Welcome</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Start by uploading a bank statement. We will sort the rows and ask you only about the
            ones that need your OK.
          </p>
        </div>
        <Card className="border-primary/20 bg-primary/5 p-6 sm:p-8">
          <div className="flex flex-col items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <UploadCloud className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-xl font-semibold">Upload your first statement</h2>
              <p className="text-sm text-muted-foreground max-w-xl">
                PDF, CSV, PNG, JPG or WebP · up to 25 MB. No account setup is needed first.
              </p>
            </div>
            <Button asChild size="lg" className="h-12 px-8 font-semibold">
              <Link href="/banking">
                Upload statement <ArrowRight className="w-4 h-4 ml-2" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="h-12 px-8 font-semibold">
              <Link href="/banking?sample=1">Try a sample statement</Link>
            </Button>
            <p className="text-xs text-muted-foreground">
              Sample adds 6 clearly labelled SAMPLE rows to try the flow first.
            </p>
            {freeUsage && (
              <p className="text-sm font-medium text-primary">
                {freeUsage.remaining} free statement{freeUsage.remaining === 1 ? '' : 's'} left
                this month
              </p>
            )}
            {exceptionsCount > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                {exceptionsCount} item{exceptionsCount === 1 ? '' : 's'} from an earlier upload
                need{exceptionsCount === 1 ? 's' : ''} review.{' '}
                <Link href="/exceptions" className="font-medium underline underline-offset-4">
                  Review now
                </Link>
              </p>
            )}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full">
      {/* Dynamic When you are ready Top Banner */}
      {exceptionsCount > 0 && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200 shadow-sm animate-in fade-in duration-300">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <div className="font-semibold text-sm flex items-center gap-2">
                <span>
                  {exceptionsCount.toLocaleString()}{' '}
                  {exceptionsCount === 1 ? 'row needs' : 'rows need'} your OK — no rush, do a few
                  at a time
                </span>
                <Badge
                  variant="outline"
                  className="text-amber-700 dark:text-amber-300 border-amber-400/40 text-xs font-semibold px-2.5 py-0.5"
                >
                  When you are ready
                </Badge>
              </div>
              <p className="text-xs text-amber-700/90 dark:text-amber-300/80 mt-0.5">
                We grouped similar rows, so one OK can clear many. Start with the biggest groups.
              </p>
            </div>
          </div>
          <Button
            asChild
            size="sm"
            className="bg-amber-600 hover:bg-amber-700 text-white shadow-sm shrink-0"
          >
            <Link href="/exceptions">
              Review rows ({exceptionsCount.toLocaleString()}) <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
            </Link>
          </Button>
        </div>
      )}

      {/* Main Header & Quick Actions */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-3xl font-bold tracking-tight">Home</h1>
            <Badge
              variant="secondary"
              className="gap-1 px-2.5 py-0.5 font-medium text-xs bg-primary/10 text-primary border-primary/20"
            >
              <Sparkles className="w-3 h-3 text-primary" />
              AI
            </Badge>
          </div>
          <p className="text-muted-foreground text-sm mt-1">
            Your balances, transactions, and items that need your review.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button asChild variant="outline" size="sm" className="h-9">
            <Link href="/banking">
              <UploadCloud className="w-4 h-4 mr-2 text-muted-foreground" />
              Upload Statement
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm" className="h-9">
            <Link href="/invoices">
              <Receipt className="w-4 h-4 mr-2 text-muted-foreground" />
              New Invoice / Bill
            </Link>
          </Button>
          <Button asChild size="sm" className="h-9">
            <Link href="/reports">
              <BarChart3 className="w-4 h-4 mr-2" />
              Financial Reports
            </Link>
          </Button>
        </div>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        {/* Card 1: Workspace */}
        <Card className="relative overflow-hidden border-border/70 hover:border-border transition-colors">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 sm:pb-2 p-3.5 sm:p-5">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground truncate">
              Workspace
            </CardTitle>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center shrink-0">
              <ShieldCheck className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-5 pt-0 sm:pt-0">
            <div className="text-lg sm:text-2xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 sm:gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <span className="truncate">Active</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1 sm:mt-1.5 flex items-center gap-1 truncate">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="truncate">
                {`${accounts.length} account${accounts.length === 1 ? '' : 's'} saved`}
              </span>
            </p>
          </CardContent>
        </Card>

        {/* Card 2: Cash & Runway */}
        <Card className="relative overflow-hidden border-border/70 hover:border-border transition-colors">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 sm:pb-2 p-3.5 sm:p-5">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground truncate">
              Total Cash Balance
            </CardTitle>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <DollarSign className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-5 pt-0 sm:pt-0">
            <div className="text-lg sm:text-2xl font-bold tracking-tight tabular-nums font-mono truncate">
              {loading ? 'Loading your books…' : formattedBalance}
            </div>
            <p className="text-xs text-muted-foreground mt-1 sm:mt-1.5 flex items-center gap-1 truncate">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="truncate">
                {accounts.length > 0
                  ? `Across ${accounts.length} saved account${accounts.length === 1 ? '' : 's'}`
                  : 'No account name saved yet'}
              </span>
            </p>
          </CardContent>
        </Card>

        {/* Card 3: Automated Bookkeeping */}
        <Card className="relative overflow-hidden border-border/70 hover:border-border transition-colors">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 sm:pb-2 p-3.5 sm:p-5">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground truncate">
              Transactions
            </CardTitle>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-blue-500/10 flex items-center justify-center shrink-0">
              <Activity className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-blue-500" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-5 pt-0 sm:pt-0">
            <div className="text-lg sm:text-2xl font-bold tracking-tight tabular-nums truncate">
              {loading ? 'Loading…' : `${transactionCount.toLocaleString()} rows sorted`}
            </div>
            <p className="text-xs text-muted-foreground mt-1 sm:mt-1.5 flex items-center gap-1.5 truncate">
              <Badge
                variant="outline"
                className="text-xs px-2 py-0.5 bg-emerald-500/10 text-emerald-600 border-emerald-500/20 font-semibold"
              >
                {exceptionsCount}
              </Badge>
              <span className="truncate">need your OK</span>
            </p>
          </CardContent>
        </Card>

        {/* Card 4: Action Center */}
        <Card
          className={`relative overflow-hidden transition-all ${
            exceptionsCount > 0
              ? 'border-amber-400/50 bg-amber-500/5 dark:bg-amber-950/20 shadow-sm'
              : 'border-border/70 hover:border-border'
          }`}
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 sm:pb-2 p-3.5 sm:p-5">
            <CardTitle
              className={`text-xs font-semibold uppercase tracking-wider truncate ${
                exceptionsCount > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'
              }`}
            >
              Action Center
            </CardTitle>
            <div
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center shrink-0 ${
                exceptionsCount > 0 ? 'bg-amber-500/20' : 'bg-emerald-500/10'
              }`}
            >
              {exceptionsCount > 0 ? (
                <AlertCircle className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-500" />
              )}
            </div>
          </CardHeader>
          <CardContent className="p-3.5 sm:p-5 pt-0 sm:pt-0">
            <div
              className={`text-lg sm:text-2xl font-bold tracking-tight tabular-nums truncate ${
                exceptionsCount > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-foreground'
              }`}
            >
              {loading ? 'Loading…' : exceptionsCount > 0 ? `${exceptionsCount.toLocaleString()} waiting` : 'All clear'}
            </div>
            <p
              className={`text-xs mt-1 sm:mt-1.5 truncate ${
                exceptionsCount > 0
                  ? 'text-amber-700 dark:text-amber-400 font-medium'
                  : 'text-muted-foreground'
              }`}
            >
              {exceptionsCount > 0 ? (
                <Link href="/exceptions" className="inline-flex items-center hover:underline">
                  Review & approve <ChevronRight className="w-3 h-3 ml-0.5" />
                </Link>
              ) : (
                'All accounts up to date'
              )}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Activity and Quick Oversight Section */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-7">
        {/* Left Column: Live Bookkeeping Activity Log */}
        <Card className="lg:col-span-4 border-border/70 shadow-sm">
          <CardHeader className="pb-3 border-b border-border/40">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base font-semibold">
                  Recent Transactions
                </CardTitle>
                <CardDescription className="text-xs mt-0.5">
                  The latest rows from your uploaded statements.
                </CardDescription>
              </div>
              <Badge
                variant="outline"
                className="text-xs font-mono gap-1.5 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-semibold"
              >
                {transactionCount} total
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-4 space-y-3.5">
            {recentTransactions.length > 0 ? (
              recentTransactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-start gap-3.5 p-3 rounded-lg border border-border/40 bg-muted/20 hover:bg-muted/40 transition-colors"
                >
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                    <Activity className="w-4 h-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium text-foreground leading-snug truncate">
                        {tx.normalizedPayee || tx.rawDescription || 'Transaction'}
                      </p>
                      <span className="text-xs text-muted-foreground shrink-0 font-mono tabular-nums">
                        {formatCurrency(
                          Number(tx.amountCents || 0) / 100,
                          tx.currency || dashboardCurrency,
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {tx.transactionDate
                        ? new Date(tx.transactionDate).toLocaleDateString()
                        : ''}{' '}
                      · {tx.status}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <p>No recent transactions to show yet.</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right Column: Key Navigation & Quick Review */}
        <Card className="lg:col-span-3 border-border/70 shadow-sm flex flex-col justify-between">
          <div>
            <CardHeader className="pb-3 border-b border-border/40">
              <CardTitle className="text-base font-semibold">Shortcuts</CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Direct access to high-priority workflows.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              {/* Exceptions Box */}
              {exceptionsCount > 0 ? (
                <div className="flex items-center justify-between gap-3 p-3.5 rounded-lg border border-amber-400/40 bg-amber-500/10">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                        {exceptionsCount.toLocaleString()} rows waiting for your OK
                      </span>
                    </div>
                    <p className="text-xs text-amber-700/90 dark:text-amber-300/80">
                      Suggested categories ready for your OK.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    className="bg-amber-600 hover:bg-amber-700 text-white shrink-0"
                    asChild
                  >
                    <Link href="/exceptions">Review</Link>
                  </Button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 p-3.5 rounded-lg border border-emerald-500/20 bg-emerald-500/5">
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      Nothing waiting for your OK
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Nothing is waiting for your review.
                    </p>
                  </div>
                  <Badge
                    variant="outline"
                    className="text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-xs"
                  >
                    Clear
                  </Badge>
                </div>
              )}

              {/* Transactions Shortcut */}
              <Link
                href="/transactions"
                className="flex items-center justify-between p-3.5 rounded-lg border border-border/50 bg-card hover:bg-muted/40 transition-colors group"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium leading-none group-hover:text-primary transition-colors flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-muted-foreground" />
                    Transactions & Payees
                  </p>
                  <p className="text-xs text-muted-foreground">
                    See every row and note.
                  </p>
                </div>
                <ArrowUpRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </Link>

              {/* Invoices Shortcut */}
              <Link
                href="/invoices"
                className="flex items-center justify-between p-3.5 rounded-lg border border-border/50 bg-card hover:bg-muted/40 transition-colors group"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium leading-none group-hover:text-primary transition-colors flex items-center gap-1.5">
                    <Receipt className="w-4 h-4 text-muted-foreground" />
                    Customer Invoices & Vendor Bills
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Money customers owe you, and bills you owe.
                  </p>
                </div>
                <ArrowUpRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </Link>

              {/* Financial Reports Shortcut */}
              <Link
                href="/reports"
                className="flex items-center justify-between p-3.5 rounded-lg border border-border/50 bg-card hover:bg-muted/40 transition-colors group"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium leading-none group-hover:text-primary transition-colors flex items-center gap-1.5">
                    <BarChart3 className="w-4 h-4 text-muted-foreground" />
                    Accountant check (trial balance) & Financial Package
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Export audit-ready P&L, What you own and owe (balance sheet), and Accountant check (trial balance).
                  </p>
                </div>
                <ArrowUpRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </Link>
            </CardContent>
          </div>
        </Card>
      </div>
    </div>
  );
}
