'use client';

import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { authStorage } from '@/lib/auth-storage';
import { cleanBankPayee } from '@/lib/api/exceptions';

// --- Query Key Factories ---
export const queryKeys = {
  all: ['dashboard'] as const,
  transactions: (tenantId?: string | null, page?: number, pageSize?: number, status?: string) =>
    [
      'bank-transactions',
      tenantId || 'active',
      page ?? 1,
      pageSize ?? 50,
      status || 'ALL',
    ] as const,
  accounts: (tenantId?: string | null) => ['bank-accounts', tenantId || 'active'] as const,
  statements: (tenantId?: string | null, bankAccountId?: string) =>
    ['bank-statements', tenantId || 'active', bankAccountId || 'all'] as const,
  freeUsage: (tenantId?: string | null) => ['free-usage', tenantId || 'active'] as const,
  invoices: (tenantId?: string | null) => ['invoices', tenantId || 'active'] as const,
  counterparties: (tenantId?: string | null) => ['counterparties', tenantId || 'active'] as const,
  ledgerAccounts: (tenantId?: string | null) => ['ledger-accounts', tenantId || 'active'] as const,
  overview: (tenantId?: string | null) => ['dashboard-overview', tenantId || 'active'] as const,
  reports: (reportType: string, periodId?: string, tenantId?: string | null) =>
    ['financial-reports', tenantId || 'active', reportType, periodId || 'default'] as const,
  periods: (tenantId?: string | null) => ['ledger-periods', tenantId || 'active'] as const,
};

// --- Interfaces ---
export interface TransactionItem {
  id: string;
  date: string;
  cleanPayee: string;
  rawMemo: string;
  accountName: string;
  accountCode: string;
  counterparty: string;
  inflow: number;
  outflow: number;
  status: 'RECONCILED' | 'AI_MATCHED' | 'PENDING_REVIEW';
  isAuditLocked: boolean;
  currency: string;
}

export interface RawBankTransaction {
  id: string;
  transactionDate: string;
  amountCents: string | number;
  rawDescription: string;
  normalizedPayee?: string;
  currency?: string;
  status: string;
  categorySuggestion?: string;
  createdAt: string;
}

export interface BankAccount {
  id: string;
  tenantId: string;
  ledgerAccountId: string;
  accountName: string;
  institutionName: string;
  accountType: 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD';
  currency: string;
  accountNumberLast4: string;
  currentBalanceCents: string | number;
  reconciledBalanceCents: string | number;
  statementNetCents?: string | number;
  approvedNetCents?: string | number;
  latestStatementBalanceCents?: string | number | null;
  balanceSource?: 'STATEMENT' | 'APPROVED' | 'NONE';
  rowCount?: number;
  waitingCount?: number;
  isActive: boolean;
  createdAt: string;
}

export interface BankStatementRecord {
  id: string;
  fileName: string;
  bankAccountId?: string | null;
  statementStartDate?: string;
  statementEndDate?: string;
  openingBalanceCents?: string | number;
  closingBalanceCents?: string | number;
  totalDebitsCents?: string | number;
  totalCreditsCents?: string | number;
  bankDetected?: string;
  status:
    'UPLOADED' | 'PROCESSING' | 'PARSED' | 'RECONCILED' | 'FAILED' | 'EXCEPTION' | 'NEEDS_REVIEW';
  errorMessage?: string;
  metadata?: {
    keptRowCount?: number;
    skippedRowCount?: number;
    skippedRows?: Array<{ row: number; reason: string }>;
    [key: string]: unknown;
  };
  createdAt: string;
}

export interface RawInvoice {
  id: string;
  invoiceNumber: string;
  invoiceType: 'INVOICE' | 'BILL';
  counterpartyId?: string;
  counterparty?: { legalName: string };
  issueDate: string;
  dueDate: string;
  totalCents: string | number;
  amountDueCents: string | number;
  currency?: string;
  status: 'DRAFT' | 'APPROVED' | 'POSTED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  type: 'ACCOUNTS_RECEIVABLE' | 'ACCOUNTS_PAYABLE';
  counterpartyName: string;
  issueDate: string;
  dueDate: string;
  totalAmount: number;
  amountDue: number;
  counterpartyId?: string;
  currency: string;
  status: 'DRAFT' | 'APPROVED' | 'POSTED' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'VOID';
}

export interface Counterparty {
  id: string;
  legalName: string;
  type: 'VENDOR' | 'CUSTOMER' | 'BOTH';
}

export interface LedgerAccount {
  id: string;
  accountCode: string;
  name: string;
  classification: string;
  subClassification?: string;
}

export interface StatementLineItem {
  accountId: string;
  accountCode: string;
  accountName: string;
  amountCents: string | number;
}

export interface ProfitAndLossData {
  periodId?: string;
  periodName?: string;
  baseCurrency?: string;
  revenues: StatementLineItem[];
  expenses: StatementLineItem[];
  totalRevenueCents: string | number;
  totalExpenseCents: string | number;
  netIncomeCents: string | number;
}

export interface BalanceSheetData {
  periodName?: string;
  baseCurrency?: string;
  assets: StatementLineItem[];
  liabilities: StatementLineItem[];
  equity: StatementLineItem[];
  totalAssetsCents: string | number;
  totalLiabilitiesCents: string | number;
  totalEquityCents: string | number;
  isBalanced: boolean;
}

export interface TrialBalanceRow {
  accountCode: string;
  accountName: string;
  classification: string;
  debitCents: string | number;
  creditCents: string | number;
}

export interface TrialBalanceData {
  periodName?: string;
  rows?: TrialBalanceRow[];
  items?: TrialBalanceRow[];
  totalDebitCents: string | number;
  totalCreditCents: string | number;
  isBalanced: boolean;
}

export interface DashboardOverviewData {
  accounts: BankAccount[];
  transactions: RawBankTransaction[];
  exceptionsCount: number;
  totalBalanceCents: number;
  totalReconciledCents: number;
  transactionCount: number;
  recentTransactions: RawBankTransaction[];
  primaryCurrency: string;
}

function getActiveTenantId(): string | null {
  return typeof window !== 'undefined' ? authStorage.getActiveTenantId() : null;
}

function getActiveTenantCurrency(): string {
  return (typeof window !== 'undefined' ? authStorage.getTenantCurrency() : 'MYR') || 'MYR';
}

export interface RawBankTransactionEnvelope {
  data: RawBankTransaction[];
  meta?: {
    pagination?: {
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    };
    totals?: {
      totalCount: number;
      inflowCents: string | number;
      outflowCents: string | number;
      netCents: string | number;
      reconciledCount: number;
    };
  };
}

export interface BankTransactionsQueryResult {
  items: TransactionItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Totals over ALL filtered rows (server), not just this page. */
  totals?: {
    inflow: number;
    outflow: number;
    net: number;
    reconciledCount: number;
    overallCount?: number;
    overallReconciledCount?: number;
  };
}

export interface BankTransactionsQueryOptions {
  page?: number;
  pageSize?: number;
  status?: string;
  fallbackCurrency?: string;
  search?: string;
}

/**
 * 1. Bank Transactions Query
 * Caches bank transactions with mapped formatting for 0ms page transitions.
 * Exposes server total count and pagination metadata.
 */
export function useBankTransactionsQuery(
  optionsOrCurrency?: BankTransactionsQueryOptions | string,
) {
  const options =
    typeof optionsOrCurrency === 'string'
      ? { fallbackCurrency: optionsOrCurrency }
      : optionsOrCurrency || {};

  const tenantId = getActiveTenantId();
  const defaultCurrency = options.fallbackCurrency || getActiveTenantCurrency();
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 50;
  const status = options.status && options.status !== 'ALL' ? options.status : undefined;

  return useQuery<BankTransactionsQueryResult>({
    queryKey: [...queryKeys.transactions(tenantId, page, pageSize, status), options.search || ''],
    queryFn: async () => {
      const params: Record<string, string | number> = {
        page,
        pageSize,
      };
      if (status) {
        params.status = status;
      }
      if (options.search?.trim()) {
        params.search = options.search.trim();
      }

      const res = await apiClient.get<RawBankTransactionEnvelope>('/banking/transactions', {
        params,
      });
      const rawList = res.data || [];
      const totalCount = res.meta?.pagination?.totalCount ?? rawList.length;
      const serverPage = res.meta?.pagination?.page ?? page;
      const serverPageSize = res.meta?.pagination?.pageSize ?? pageSize;
      const totalPages =
        res.meta?.pagination?.totalPages ?? Math.max(1, Math.ceil(totalCount / serverPageSize));

      const items: TransactionItem[] = rawList.map((tx) => {
        const rawAmount = Number(tx.amountCents || 0) / 100;
        const isDeposit = rawAmount > 0;
        const absAmount = Math.abs(rawAmount);

        let txStatus: TransactionItem['status'] = 'PENDING_REVIEW';
        if (tx.status === 'RECONCILED') txStatus = 'RECONCILED';
        else if (tx.status === 'MATCHED' || tx.status === 'PROPOSED') txStatus = 'AI_MATCHED';

        const rawMemo = tx.rawDescription || '';
        const cleanName = tx.normalizedPayee || cleanBankPayee(rawMemo);

        return {
          id: tx.id,
          date: tx.transactionDate || tx.createdAt,
          cleanPayee: cleanName,
          rawMemo: rawMemo,
          accountName: tx.categorySuggestion?.replace(/^\d+\s*-\s*/, '') || 'Not categorised yet',
          accountCode: tx.categorySuggestion?.match(/^(\d+)/)?.[1] || '',
          counterparty: cleanName,
          inflow: isDeposit ? absAmount : 0,
          outflow: isDeposit ? 0 : absAmount,
          status: txStatus,
          isAuditLocked: tx.status === 'RECONCILED',
          currency: tx.currency || defaultCurrency,
        };
      });

      const t = res.meta?.totals;
      return {
        items,
        totalCount,
        page: serverPage,
        pageSize: serverPageSize,
        totalPages,
        totals: t
          ? {
              inflow: Number(t.inflowCents || 0) / 100,
              outflow: Number(t.outflowCents || 0) / 100,
              net: Number(t.netCents || 0) / 100,
              reconciledCount: t.reconciledCount || 0,
              overallCount: (t as { overallCount?: number }).overallCount,
              overallReconciledCount: (t as { overallReconciledCount?: number })
                .overallReconciledCount,
            }
          : undefined,
      };
    },
    staleTime: 15 * 1000,
    refetchOnMount: 'always',
    placeholderData: keepPreviousData,
  });
}

/**
 * 2. Bank Accounts Query
 */
export function useBankAccountsQuery() {
  const tenantId = getActiveTenantId();

  return useQuery<BankAccount[]>({
    queryKey: queryKeys.accounts(tenantId),
    queryFn: async () => {
      const res = await apiClient.get<{ data: BankAccount[] }>('/banking/accounts');
      return res.data || [];
    },
    staleTime: 15 * 1000,
    refetchOnMount: 'always',
  });
}

/**
 * 3. Bank Statements Query
 */
export function useBankStatementsQuery(bankAccountId?: string) {
  const tenantId = getActiveTenantId();

  return useQuery<BankStatementRecord[]>({
    queryKey: queryKeys.statements(tenantId, bankAccountId),
    queryFn: async () => {
      const res = await apiClient.get<{ data: BankStatementRecord[] }>('/banking/statements', {
        params: bankAccountId ? { bankAccountId } : undefined,
      });
      return res.data || [];
    },
    staleTime: 10 * 1000,
    refetchOnMount: 'always',
    refetchInterval: (query) => {
      const data = query.state.data;
      if (
        Array.isArray(data) &&
        data.some((s) => s.status === 'PROCESSING' || s.status === 'UPLOADED')
      ) {
        return 2000;
      }
      return false;
    },
  });
}

/**
 * 4. Invoices & Bills Query
 */
export function useInvoicesQuery() {
  const tenantId = getActiveTenantId();

  return useQuery<InvoiceRecord[]>({
    queryKey: queryKeys.invoices(tenantId),
    queryFn: async () => {
      const res = await apiClient.get<{ data: RawInvoice[] }>('/invoices');
      const list = res.data || [];

      return list.map((inv) => {
        let mappedStatus: InvoiceRecord['status'] = 'DRAFT';
        if (inv.status === 'PAID') mappedStatus = 'PAID';
        else if (inv.status === 'VOID') mappedStatus = 'VOID';
        else if (inv.status === 'POSTED' || inv.status === 'APPROVED') mappedStatus = 'POSTED';
        else mappedStatus = 'DRAFT';

        // Check if overdue
        if (mappedStatus === 'POSTED' && new Date(inv.dueDate) < new Date()) {
          mappedStatus = 'OVERDUE';
        }

        return {
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          type:
            inv.invoiceType === 'INVOICE'
              ? ('ACCOUNTS_RECEIVABLE' as const)
              : ('ACCOUNTS_PAYABLE' as const),
          counterpartyName: inv.counterparty?.legalName || 'Unspecified Customer / Vendor',
          issueDate: inv.issueDate,
          dueDate: inv.dueDate,
          totalAmount: Number(inv.totalCents || 0) / 100,
          amountDue: Number(inv.amountDueCents ?? inv.totalCents ?? 0) / 100,
          counterpartyId: inv.counterpartyId,
          currency: inv.currency || getActiveTenantCurrency(),
          status: mappedStatus,
        };
      });
    },
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * 5. Counterparties Query
 */
export function useCounterpartiesQuery() {
  const tenantId = getActiveTenantId();

  return useQuery<Counterparty[]>({
    queryKey: queryKeys.counterparties(tenantId),
    queryFn: async () => {
      const res = await apiClient.get<{ data: Counterparty[] }>('/counterparties');
      return res.data || [];
    },
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * 6. Ledger Accounts Query (with auto-seed fallback)
 */
export function useLedgerAccountsQuery() {
  const tenantId = getActiveTenantId();

  return useQuery<LedgerAccount[]>({
    queryKey: queryKeys.ledgerAccounts(tenantId),
    queryFn: async () => {
      const accRes = await apiClient.get<{ data: LedgerAccount[] }>('/ledger/accounts');
      let accounts = accRes.data || [];

      if (accounts.length === 0) {
        try {
          const seedRes = await apiClient.post<{ data: LedgerAccount[] }>(
            '/ledger/accounts/seed-standard',
            {},
          );
          accounts = seedRes.data || [];
        } catch {
          // Ignore seed errors if already seeded concurrently
        }
      }
      return accounts;
    },
    staleTime: 10 * 60 * 1000,
  });
}

/**
 * 7. Dashboard Overview Metrics Query
 */
export function useDashboardOverviewQuery() {
  const tenantId = getActiveTenantId();
  const defaultCurrency = getActiveTenantCurrency();

  return useQuery<DashboardOverviewData>({
    queryKey: queryKeys.overview(tenantId),
    queryFn: async () => {
      const [accountsRes, txRes, excRes] = await Promise.allSettled([
        apiClient.get<{ data: BankAccount[] }>('/banking/accounts'),
        apiClient.get<RawBankTransactionEnvelope>('/banking/transactions'),
        apiClient.get<{
          data: Array<{ id: string; status: string }>;
          meta?: { pagination?: { totalCount: number } };
        }>('/banking/exceptions', {
          params: { status: 'OPEN' },
        }),
      ]);

      const accounts = accountsRes.status === 'fulfilled' ? accountsRes.value.data || [] : [];
      const txPayload = txRes.status === 'fulfilled' ? txRes.value : null;
      const transactions = txPayload?.data || [];
      const excPayload = excRes.status === 'fulfilled' ? excRes.value : null;
      const exceptions = excPayload?.data || [];

      const openExceptions = exceptions.filter(
        (e) => !e.status || (e.status !== 'RESOLVED' && e.status !== 'DISMISSED'),
      );

      const serverTxCount = txPayload?.meta?.pagination?.totalCount ?? transactions.length;
      const serverExcCount = excPayload?.meta?.pagination?.totalCount ?? openExceptions.length;

      const totalBalanceCents = accounts.reduce(
        (sum, a) => sum + Number(a.currentBalanceCents || 0),
        0,
      );

      const reconciledSum = transactions
        .filter((t) => t.status === 'RECONCILED' || t.status === 'MATCHED')
        .reduce((sum, t) => sum + Math.abs(Number(t.amountCents || 0)), 0);

      const primaryCurrency = accounts[0]?.currency || transactions[0]?.currency || defaultCurrency;

      return {
        accounts,
        transactions,
        exceptionsCount: serverExcCount,
        totalBalanceCents,
        totalReconciledCents: reconciledSum,
        transactionCount: serverTxCount,
        recentTransactions: transactions.slice(0, 5),
        primaryCurrency,
      };
    },
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * 8. Accounting Periods Query
 */
export function usePeriodsQuery() {
  const tenantId = getActiveTenantId();

  return useQuery<
    Array<{ id: string; periodName: string; startDate?: string; endDate?: string; status?: string }>
  >({
    queryKey: queryKeys.periods(tenantId),
    queryFn: async () => {
      const res = await apiClient.get<{
        data: Array<{
          id: string;
          periodName: string;
          startDate?: string;
          endDate?: string;
          status?: string;
        }>;
      }>('/ledger/periods');
      return res.data || [];
    },
    staleTime: 10 * 60 * 1000,
  });
}

// --- Invalidation Hooks ---

/**
 * Hook providing granular and coordinated cache invalidation helpers.
 */
export function useSmartInvalidate() {
  const queryClient = useQueryClient();

  return {
    invalidateBanking: () => {
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['bank-statements'] });
      queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      queryClient.invalidateQueries({ queryKey: ['exceptions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
    invalidateInvoices: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
      queryClient.invalidateQueries({ queryKey: ['ledger-accounts'] });
    },
    invalidateExceptions: () => {
      queryClient.invalidateQueries({ queryKey: ['exceptions'] });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
    invalidateReports: () => {
      queryClient.invalidateQueries({ queryKey: ['financial-reports'] });
    },
  };
}

export interface FreePlanUsage {
  limit: number;
  used: number;
  remaining: number;
  maxPagesPerStatement: number;
}

export function useFreePlanUsageQuery() {
  const tenantId = getActiveTenantId();
  return useQuery<FreePlanUsage | null>({
    queryKey: queryKeys.freeUsage(tenantId),
    queryFn: async () => {
      try {
        const res = await apiClient.get<{ data: FreePlanUsage }>('/banking/statements/free-usage');
        return res.data || null;
      } catch {
        return null;
      }
    },
    staleTime: 10 * 1000,
    refetchOnMount: 'always',
  });
}
