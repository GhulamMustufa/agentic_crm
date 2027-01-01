'use client';

import * as React from 'react';
import {
  Download,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Printer,
  FileText,
  ArrowUpRight,
  ArrowDownRight,
  AlertCircle,
} from 'lucide-react';
import { toast } from 'sonner';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCurrency } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';
import { apiClient } from '@/lib/api-client';
import { emptyReportMessage, reportHasMoney, sortPeriodsLatestFirst } from '@/lib/report-period';
import { summarizeProfit } from '@/lib/profit-summary';
import { trialBalanceCells } from '@/lib/qa-gate';

import { useQuery } from '@tanstack/react-query';
import {
  usePeriodsQuery,
  type ProfitAndLossData,
  type BalanceSheetData,
  type TrialBalanceData,
} from '@/hooks/use-dashboard-queries';

type AccountantSection = 'balance' | 'trial' | null;

function BigNumber({
  testId,
  label,
  value,
  tone,
}: {
  testId: string;
  label: string;
  value: string;
  tone: 'in' | 'out' | 'profit' | 'loss';
}) {
  const toneClass =
    tone === 'in' || tone === 'profit'
      ? 'text-emerald-600 dark:text-emerald-400'
      : tone === 'loss'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-foreground';
  return (
    <div
      data-testid={testId}
      className="rounded-xl border border-border/70 bg-card px-4 py-4 min-w-0"
    >
      <div className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
        {tone === 'in' ? <ArrowUpRight className="w-4 h-4 text-emerald-500" /> : null}
        {tone === 'out' ? <ArrowDownRight className="w-4 h-4 text-rose-500" /> : null}
        {label}
      </div>
      <div className={`mt-1 text-3xl font-bold tabular-nums break-words ${toneClass}`}>{value}</div>
    </div>
  );
}

function AccountantAccordion({
  title,
  help,
  open,
  onToggle,
  testId,
  children,
}: {
  title: string;
  help: string;
  open: boolean;
  onToggle: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full min-h-11 items-center justify-between gap-3 px-4 py-3 text-left print:hidden"
      >
        <span>
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block text-xs text-muted-foreground">{help}</span>
        </span>
        <ChevronDown
          className={`w-5 h-5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open ? (
        <div data-testid={testId} className="border-t border-border/50 px-4 py-4">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export default function ReportsPage() {
  const tenantCurrency = useTenantCurrency();
  const [openSection, setOpenSection] = React.useState<AccountantSection>(null);
  const { data: periods = [] } = usePeriodsQuery();
  const [selectedPeriodId, setSelectedPeriodId] = React.useState<string>('');

  const {
    data: reportData,
    isLoading: loading,
    refetch,
  } = useQuery<{
    pnl: ProfitAndLossData | null;
    balanceSheet: BalanceSheetData | null;
    trialBalance: TrialBalanceData | null;
  }>({
    queryKey: ['financial-reports', selectedPeriodId || 'all'],
    queryFn: async () => {
      const params = selectedPeriodId ? `?periodId=${encodeURIComponent(selectedPeriodId)}` : '';
      const [pnlRes, bsRes, tbRes] = await Promise.allSettled([
        apiClient.get<{ data: ProfitAndLossData }>(`/ledger/reports/profit-and-loss${params}`),
        apiClient.get<{ data: BalanceSheetData }>(`/ledger/reports/balance-sheet${params}`),
        apiClient.get<{ data: TrialBalanceData }>(`/ledger/reports/trial-balance${params}`),
      ]);

      const pnl = pnlRes.status === 'fulfilled' ? pnlRes.value.data : null;
      const balanceSheet = bsRes.status === 'fulfilled' ? bsRes.value.data : null;
      let trialBalance: TrialBalanceData | null = null;
      if (tbRes.status === 'fulfilled' && tbRes.value.data) {
        const rawTb = tbRes.value.data as TrialBalanceData & { items?: TrialBalanceData['rows'] };
        trialBalance = {
          ...rawTb,
          rows: rawTb.rows || rawTb.items || [],
        };
      }

      return { pnl, balanceSheet, trialBalance };
    },
    staleTime: 5 * 60 * 1000,
  });

  const pnl = reportData?.pnl || null;
  const balanceSheet = reportData?.balanceSheet || null;
  const trialBalance = reportData?.trialBalance || null;

  const summary = summarizeProfit({
    totalRevenueCents: pnl?.totalRevenueCents,
    totalExpenseCents: pnl?.totalExpenseCents,
    netIncomeCents: pnl?.netIncomeCents,
  });
  const totalRev = summary.moneyInCents / 100;
  const totalExp = summary.moneyOutCents / 100;
  const netIncome = summary.resultCents / 100;

  const totalAssets = Number(balanceSheet?.totalAssetsCents || 0) / 100;
  const totalLiab = Number(balanceSheet?.totalLiabilitiesCents || 0) / 100;
  const totalEq = Number(balanceSheet?.totalEquityCents || 0) / 100;

  const totalTbDebit = Number(trialBalance?.totalDebitCents || 0) / 100;
  const totalTbCredit = Number(trialBalance?.totalCreditCents || 0) / 100;

  const reportCurrency = pnl?.baseCurrency || balanceSheet?.baseCurrency || tenantCurrency || 'MYR';

  const sortedPeriods = sortPeriodsLatestFirst(periods);
  const selectedPeriod = periods.find((p) => p.id === selectedPeriodId);
  const showingPeriodName = selectedPeriod?.periodName || pnl?.periodName;
  const hasData = reportHasMoney({
    revenues: pnl?.revenues,
    expenses: pnl?.expenses,
    assets: balanceSheet?.assets,
    liabilities: balanceSheet?.liabilities,
    equity: balanceSheet?.equity,
    rows: (trialBalance?.rows || trialBalance?.items || []).map((row) => ({
      debitCents:
        (row as { debitCents?: string | number; debitBalanceCents?: string | number }).debitCents ??
        (row as { debitBalanceCents?: string | number }).debitBalanceCents ??
        0,
      creditCents:
        (row as { creditCents?: string | number; creditBalanceCents?: string | number })
          .creditCents ??
        (row as { creditBalanceCents?: string | number }).creditBalanceCents ??
        0,
    })),
  });
  const emptyMessage = emptyReportMessage(selectedPeriod?.periodName);
  // All three report calls failed: that is an error, not an empty month.
  const loadFailed = !loading && reportData !== undefined && !pnl && !balanceSheet && !trialBalance;

  const reportType =
    openSection === 'balance' ? 'BALANCE_SHEET' : openSection === 'trial' ? 'TRIAL_BALANCE' : 'PNL';

  const toggleSection = (section: Exclude<AccountantSection, null>) =>
    setOpenSection((current) => (current === section ? null : section));

  const handleExportCsv = () => {
    const periodLabel = showingPeriodName || 'Latest_month_with_money';
    const cleanPeriod = periodLabel.toLowerCase().replace(/[^a-z0-9]/g, '_');

    const escapeCsv = (val: string | number | null | undefined): string => {
      if (val === null || val === undefined) return '""';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return `"${str}"`;
    };

    const downloadCsvFile = (filename: string, rows: (string | number)[][]) => {
      const csvContent = rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', filename);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    };

    if (reportType === 'PNL') {
      const rows: (string | number)[][] = [
        ['STATEMENT OF PROFIT AND LOSS (INCOME STATEMENT)', ''],
        ['Reporting Period', periodLabel],
        ['Base Currency', reportCurrency],
        ['Generated At', new Date().toISOString()],
        [],
        ['Section', 'Account Code', 'Account Name', `Amount (${reportCurrency})`],
        ...(pnl?.revenues || []).map((r) => [
          'Operating Revenue',
          r.accountCode,
          r.accountName,
          (Number(r.amountCents) / 100).toFixed(2),
        ]),
        ['TOTAL OPERATING REVENUE', '', '', totalRev.toFixed(2)],
        [],
        ...(pnl?.expenses || []).map((e) => [
          'Operating Expense',
          e.accountCode,
          e.accountName,
          (Number(e.amountCents) / 100).toFixed(2),
        ]),
        ['TOTAL OPERATING EXPENSES', '', '', totalExp.toFixed(2)],
        [],
        ['NET INCOME / (LOSS)', '', '', netIncome.toFixed(2)],
      ];
      downloadCsvFile(`profit_and_loss_${cleanPeriod}.csv`, rows);
      toast.success('Profit report downloaded as CSV');
    } else if (reportType === 'BALANCE_SHEET') {
      const rows: (string | number)[][] = [
        ['BALANCE SHEET (STATEMENT OF FINANCIAL POSITION)', ''],
        ['Reporting Period', periodLabel],
        ['Base Currency', reportCurrency],
        ['Generated At', new Date().toISOString()],
        [],
        ['Classification', 'Account Code', 'Account Name', `Amount (${reportCurrency})`],
        ...(balanceSheet?.assets || []).map((a) => [
          'Assets',
          a.accountCode,
          a.accountName,
          (Number(a.amountCents) / 100).toFixed(2),
        ]),
        ['TOTAL ASSETS', '', '', totalAssets.toFixed(2)],
        [],
        ...(balanceSheet?.liabilities || []).map((l) => [
          'Liabilities',
          l.accountCode,
          l.accountName,
          (Number(l.amountCents) / 100).toFixed(2),
        ]),
        ['TOTAL LIABILITIES', '', '', totalLiab.toFixed(2)],
        [],
        ...(balanceSheet?.equity || []).map((eq) => [
          'Equity',
          eq.accountCode,
          eq.accountName,
          (Number(eq.amountCents) / 100).toFixed(2),
        ]),
        ['TOTAL EQUITY', '', '', totalEq.toFixed(2)],
        [],
        ['TOTAL LIABILITIES & EQUITY', '', '', (totalLiab + totalEq).toFixed(2)],
        [
          'BALANCE INVARIANT CHECK',
          '',
          '',
          balanceSheet?.isBalanced ? 'BALANCED' : 'OUT_OF_BALANCE',
        ],
      ];
      downloadCsvFile(`balance_sheet_${cleanPeriod}.csv`, rows);
      toast.success('Balance sheet downloaded as CSV');
    } else {
      const tbRows = trialBalance?.rows || trialBalance?.items || [];
      const rows: (string | number)[][] = [
        ['TRIAL BALANCE (GENERAL LEDGER INVARIANTS)', ''],
        ['Reporting Period', periodLabel],
        ['Base Currency', reportCurrency],
        ['Generated At', new Date().toISOString()],
        [],
        [
          'Account Code',
          'Account Name',
          'Classification',
          `Debit (${reportCurrency})`,
          `Credit (${reportCurrency})`,
        ],
        ...tbRows.map((row) => {
          const cells = trialBalanceCells(row);
          return [
            row.accountCode,
            row.accountName,
            row.classification,
            cells.debit.toFixed(2),
            cells.credit.toFixed(2),
          ];
        }),
        [],
        ['TOTALS', '', '', totalTbDebit.toFixed(2), totalTbCredit.toFixed(2)],
        [
          'LEDGER STATUS',
          '',
          '',
          trialBalance?.isBalanced ? 'BALANCED (Sum Debits == Sum Credits)' : 'UNBALANCED',
        ],
      ];
      downloadCsvFile(`trial_balance_${cleanPeriod}.csv`, rows);
      toast.success('Books balance check downloaded as CSV');
    }
  };

  const handlePrintPdf = () => {
    window.print();
  };

  const netMargin = totalRev > 0 ? ((netIncome / totalRev) * 100).toFixed(1) : null;

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">4 · Reports</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Your profit, from the rows you approved.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto print:hidden">
          <div className="flex items-center gap-2 px-3 rounded-lg border border-border/70 bg-card shadow-xs text-sm font-medium min-h-11">
            <Calendar className="w-4 h-4 text-muted-foreground" />
            <select
              aria-label="Choose month"
              value={selectedPeriodId}
              onChange={(e) => setSelectedPeriodId(e.target.value)}
              className="bg-transparent border-0 focus:outline-none cursor-pointer font-medium text-sm min-h-11"
            >
              <option value="">Latest month with money</option>
              {sortedPeriods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.periodName}
                </option>
              ))}
            </select>
          </div>
          <Button
            variant="outline"
            onClick={handleExportCsv}
            className="min-h-11 gap-1.5"
            disabled={!hasData}
          >
            <Download className="w-4 h-4 text-muted-foreground" />
            Download CSV
          </Button>
          <Button onClick={handlePrintPdf} className="min-h-11 gap-1.5" disabled={!hasData}>
            <Printer className="w-4 h-4" />
            Print / PDF
          </Button>
        </div>
      </div>

      {loading ? (
        <div aria-busy="true" className="space-y-4">
          <p className="text-sm text-muted-foreground">Working out your profit…</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-28 rounded-xl border border-border/70 bg-muted/40 animate-pulse"
              />
            ))}
          </div>
          <div className="h-40 rounded-xl border border-border/70 bg-muted/40 animate-pulse" />
        </div>
      ) : loadFailed ? (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-4"
        >
          <AlertCircle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400" />
          <div className="flex-1">
            <p className="text-sm font-semibold">We could not load your profit.</p>
            <p className="text-sm text-muted-foreground">
              Your data is safe. Check your connection, then tap Try again.
            </p>
          </div>
          <Button onClick={() => void refetch()} className="min-h-11 shrink-0">
            Try again
          </Button>
        </div>
      ) : !hasData ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-12 h-12 rounded-2xl bg-muted flex items-center justify-center mb-3">
              <FileText className="w-6 h-6 text-muted-foreground" />
            </div>
            <h2 className="font-semibold text-lg">{emptyMessage.title}</h2>
            <p className="text-sm text-muted-foreground max-w-md mt-1 mb-5">{emptyMessage.body}</p>
            <div className="flex flex-wrap justify-center gap-2.5">
              {selectedPeriodId ? (
                <Button onClick={() => setSelectedPeriodId('')} className="min-h-11">
                  Show latest month with money
                </Button>
              ) : null}
              <Button
                asChild
                variant={selectedPeriodId ? 'outline' : 'default'}
                className="min-h-11"
              >
                <a href="/banking">Upload statement</a>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <a href="/banking?sample=1">Try sample</a>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Simple top: month + 3 big numbers */}
          <section aria-label="Profit summary" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 data-testid="profit-month" className="text-2xl font-bold tracking-tight">
                {showingPeriodName || 'Latest month with money'}
              </h2>
              {!selectedPeriodId && showingPeriodName ? (
                <span className="text-sm text-muted-foreground">Latest month with money</span>
              ) : null}
              {trialBalance ? (
                <Badge
                  variant="outline"
                  className={
                    trialBalance.isBalanced
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 text-xs gap-1'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20 text-xs gap-1'
                  }
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {trialBalance.isBalanced ? 'Books balance ✓' : 'Books do not balance yet'}
                </Badge>
              ) : null}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <BigNumber
                testId="money-in"
                label="Money in"
                value={formatCurrency(totalRev, reportCurrency)}
                tone="in"
              />
              <BigNumber
                testId="money-out"
                label="Money out"
                value={formatCurrency(totalExp, reportCurrency)}
                tone="out"
              />
              <BigNumber
                testId="profit-result"
                label={summary.resultLabel}
                value={formatCurrency(summary.resultDisplayCents / 100, reportCurrency)}
                tone={summary.isLoss ? 'loss' : 'profit'}
              />
            </div>
            <p className="text-sm text-muted-foreground">
              Profit = money in − money out
              {netMargin && !summary.isLoss ? ` · You kept ${netMargin}% of the money in.` : ''}
            </p>
          </section>

          {/* Where the money came from and went */}
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-4 border-b border-border/40">
              <CardTitle className="text-lg font-semibold">Where the money went</CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Money in and money out, by type.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-6 space-y-8">
              <div className="space-y-3">
                <div className="flex items-center justify-between pb-1 border-b border-border/50">
                  <h3 className="font-semibold text-sm flex items-center gap-1.5">
                    <ArrowUpRight className="w-4 h-4 text-emerald-500" />
                    Money in
                  </h3>
                  <span className="text-xs font-semibold text-muted-foreground">Amount</span>
                </div>
                <Table>
                  <TableBody>
                    {pnl?.revenues.map((item) => (
                      <TableRow key={item.accountId} className="hover:bg-muted/30">
                        <TableCell className="font-medium text-sm py-2.5">
                          <div>{item.accountName}</div>
                          <span className="text-xs font-mono text-muted-foreground">
                            Code {item.accountCode}
                          </span>
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-sm py-2.5 font-medium">
                          {formatCurrency(Number(item.amountCents) / 100, reportCurrency)}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="bg-muted/40 font-semibold border-t">
                      <TableCell className="text-sm">Total money in</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-sm font-bold text-foreground">
                        {formatCurrency(totalRev, reportCurrency)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between pb-1 border-b border-border/50">
                  <h3 className="font-semibold text-sm flex items-center gap-1.5">
                    <ArrowDownRight className="w-4 h-4 text-rose-500" />
                    Money out
                  </h3>
                  <span className="text-xs font-semibold text-muted-foreground">Amount</span>
                </div>
                <Table>
                  <TableBody>
                    {pnl?.expenses.map((item) => (
                      <TableRow key={item.accountId} className="hover:bg-muted/30">
                        <TableCell className="font-medium text-sm py-2.5">
                          <div>{item.accountName}</div>
                          <span className="text-xs font-mono text-muted-foreground">
                            Code {item.accountCode}
                          </span>
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-sm py-2.5 font-medium">
                          {formatCurrency(Number(item.amountCents) / 100, reportCurrency)}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="bg-muted/40 font-semibold border-t">
                      <TableCell className="text-sm">Total money out</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-sm font-bold text-foreground">
                        {formatCurrency(totalExp, reportCurrency)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>

              <div className="p-4 rounded-xl bg-card border-2 border-border flex flex-wrap items-center justify-between gap-2 shadow-xs">
                <div>
                  <div className="text-sm font-semibold text-foreground">{summary.resultLabel}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Money in minus money out
                  </div>
                </div>
                <div
                  className={`text-2xl font-bold tabular-nums ${
                    summary.isLoss
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {formatCurrency(summary.resultDisplayCents / 100, reportCurrency)}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Accountant detail: closed by default, one open at a time */}
          <section aria-label="For your accountant" className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold">For your accountant</h2>
              <p className="text-sm text-muted-foreground">
                Detail your accountant may ask for. You do not need to open this.
              </p>
            </div>

            <AccountantAccordion
              title="What you own and owe (Balance sheet)"
              help="What you own and what you owe."
              open={openSection === 'balance'}
              onToggle={() => toggleSection('balance')}
              testId="accountant-balance-sheet"
            >
              <div className="space-y-8">
                <div className="space-y-3">
                  <h3 className="font-semibold text-sm">What you own (assets)</h3>
                  <Table>
                    <TableBody>
                      {balanceSheet?.assets.map((item) => (
                        <TableRow key={item.accountId} className="hover:bg-muted/30">
                          <TableCell className="font-medium text-sm py-2.5">
                            <div>{item.accountName}</div>
                            <span className="text-xs font-mono text-muted-foreground">
                              Code {item.accountCode}
                            </span>
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-sm py-2.5 font-medium">
                            {formatCurrency(Number(item.amountCents) / 100, reportCurrency)}
                          </TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="bg-muted/40 font-semibold border-t">
                        <TableCell className="text-sm">Total you own</TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-sm font-bold">
                          {formatCurrency(totalAssets, reportCurrency)}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>

                <div className="space-y-3">
                  <h3 className="font-semibold text-sm">What you owe (liabilities)</h3>
                  <Table>
                    <TableBody>
                      {balanceSheet?.liabilities.map((item) => (
                        <TableRow key={item.accountId} className="hover:bg-muted/30">
                          <TableCell className="font-medium text-sm py-2.5">
                            <div>{item.accountName}</div>
                            <span className="text-xs font-mono text-muted-foreground">
                              Code {item.accountCode}
                            </span>
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-sm py-2.5 font-medium">
                            {formatCurrency(Number(item.amountCents) / 100, reportCurrency)}
                          </TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="bg-muted/40 font-semibold border-t">
                        <TableCell className="text-sm">Total you owe</TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-sm font-bold">
                          {formatCurrency(totalLiab, reportCurrency)}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>

                <div className="space-y-3">
                  <h3 className="font-semibold text-sm">Owner money (equity)</h3>
                  <Table>
                    <TableBody>
                      {balanceSheet?.equity.map((item) => (
                        <TableRow key={item.accountId} className="hover:bg-muted/30">
                          <TableCell className="font-medium text-sm py-2.5">
                            <div>{item.accountName}</div>
                            <span className="text-xs font-mono text-muted-foreground">
                              Code {item.accountCode}
                            </span>
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-sm py-2.5 font-medium">
                            {formatCurrency(Number(item.amountCents) / 100, reportCurrency)}
                          </TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="bg-muted/60 font-bold border-t-2">
                        <TableCell>Total you owe + owner money</TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                          {formatCurrency(totalLiab + totalEq, reportCurrency)}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </div>
            </AccountantAccordion>

            <AccountantAccordion
              title="Books balance check (Trial Balance)"
              help="Accountant check: both sides must match."
              open={openSection === 'trial'}
              onToggle={() => toggleSection('trial')}
              testId="accountant-trial-balance"
            >
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-28">Account code</TableHead>
                      <TableHead>Account name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">
                        Money out <span className="font-normal text-muted-foreground">(Debit)</span>
                      </TableHead>
                      <TableHead className="text-right">
                        Money in <span className="font-normal text-muted-foreground">(Credit)</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(trialBalance?.rows || trialBalance?.items || []).map((row) => {
                      const { debit: dr, credit: cr } = trialBalanceCells(row);
                      return (
                        <TableRow key={row.accountCode} className="hover:bg-muted/30">
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {row.accountCode}
                          </TableCell>
                          <TableCell className="font-medium text-sm">{row.accountName}</TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className="text-xs font-medium text-muted-foreground px-2 py-0.5"
                            >
                              {row.classification}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-sm font-medium">
                            {dr > 0 ? formatCurrency(dr, reportCurrency) : '—'}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-sm font-medium">
                            {cr > 0 ? formatCurrency(cr, reportCurrency) : '—'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    <TableRow className="bg-muted/70 font-bold border-t-2 text-sm">
                      <TableCell colSpan={3}>Books balance check</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                        {formatCurrency(totalTbDebit, reportCurrency)}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                        {formatCurrency(totalTbCredit, reportCurrency)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </AccountantAccordion>
          </section>
        </>
      )}
    </div>
  );
}
