'use client';

import * as React from 'react';
import {
  Check,
  AlertTriangle,
  FileQuestion,
  Building2,
  CheckCircle2,
  Bot,
  HelpCircle,
  XCircle,
  ArrowLeft,
  Sparkles,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  BookmarkCheck,
  Loader2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  LayoutList,
  Table2,
  X,
  AlertCircle,
  Wallet,
  Split,
  Plus,
  Trash2,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EmptyState } from '@/components/shared/empty-state';
import { formatCurrency, formatIsoDate } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';
import { ExceptionClustersBanner } from './exception-clusters-banner';
import { stableButtonCount } from '@/lib/group-list';
import { apiClient } from '@/lib/api-client';
import { hasRunningJob, type JobCenterJob } from '@/lib/job-center';
import { allDoneState, shouldApproveOnEnter } from '@/lib/qa-gate';
import { STANDARD_CATEGORIES, categoriesForDirection, categoryLabel } from '@/lib/categories';
import { searchCountLabel } from '@/lib/review-search';
import { PatternBulkCard } from './pattern-bulk-card';
import { ReviewCard, type LastApproved } from './review-card';
import {
  exceptionKeys,
  ExceptionItem,
  ExceptionType,
  PaginatedExceptionsResult,
  getPendingExceptions,
  resolveException,
  undoExceptionResolution,
  batchResolveExceptions,
  SplitAllocationPayload,
} from '@/lib/api/exceptions';

export function ExceptionListClient({
  initialData,
  searchTerm = '',
  searchPending = false,
}: {
  initialData?: ExceptionItem[];
  searchTerm?: string;
  /** Top search typed/cleared but not applied yet (debounce). */
  searchPending?: boolean;
}) {
  const queryClient = useQueryClient();
  const tenantCurrency = useTenantCurrency();
  const [selectedId, setSelectedId] = React.useState<string | null>(initialData?.[0]?.id || null);
  const [mobileView, setMobileView] = React.useState<'list' | 'detail'>('list');
  const [showRawMemo, setShowRawMemo] = React.useState(false);
  const [selectedCategoryCode, setSelectedCategoryCode] = React.useState<string>('5020');
  const [categoryForId, setCategoryForId] = React.useState<string | null>(null);
  const [rememberRule, setRememberRule] = React.useState(false);
  const [statusFilter, setStatusFilter] = React.useState<'ALL' | 'NEW_PAYEE' | 'NEEDS_CATEGORY'>(
    'ALL',
  );
  const [viewMode, setViewMode] = React.useState<'cards' | 'split' | 'table'>('cards');
  const [sessionReviewed, setSessionReviewed] = React.useState(0);
  const [lastApproved, setLastApproved] = React.useState<LastApproved | null>(null);
  type ExceptionSortColumn =
    'date' | 'cleanPayee' | 'friendlyTypeLabel' | 'amount' | 'confidenceScore';

  const [columnSort, setColumnSort] = React.useState<{
    column: ExceptionSortColumn | null;
    direction: 'asc' | 'desc';
  }>({ column: null, direction: 'asc' });

  const [currentPage, setCurrentPage] = React.useState(1);
  const pageSize = 50;

  const toggleColumnSort = (col: ExceptionSortColumn) => {
    setColumnSort((prev) => {
      if (prev.column === col) {
        if (prev.direction === 'asc') {
          return { column: col, direction: 'desc' };
        }
        return { column: null, direction: 'asc' };
      }
      return { column: col, direction: 'asc' };
    });
  };

  const renderSortIcon = (col: ExceptionSortColumn) => {
    if (columnSort.column !== col) {
      return (
        <ArrowUpDown className="w-3 h-3 ml-1 opacity-40 group-hover:opacity-100 transition-opacity shrink-0 inline" />
      );
    }
    return columnSort.direction === 'asc' ? (
      <ArrowUp className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    ) : (
      <ArrowDown className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    );
  };

  const {
    data: exceptionData,
    isLoading,
    isPlaceholderData,
    isFetching,
    isError,
    refetch,
  } = useQuery<PaginatedExceptionsResult>({
    queryKey: [...exceptionKeys.lists(), tenantCurrency, currentPage, pageSize, searchTerm],
    queryFn: ({ signal }) =>
      getPendingExceptions({
        page: currentPage,
        pageSize,
        fallbackCurrency: tenantCurrency,
        search: searchTerm,
        signal,
      }),
    placeholderData: keepPreviousData,
  });

  // Never "All done" while a background job may still add rows.
  const { data: jobsData } = useQuery({
    queryKey: ['job-center-running'],
    queryFn: () =>
      apiClient.get<{ data: { jobs: JobCenterJob[] } }>('/jobs', { silent: true }),
    refetchInterval: 15000,
    retry: false,
  });
  const jobsRunning = hasRunningJob(jobsData?.data?.jobs || []);

  // Shown rows may be the previous search's (placeholder), still
  // fetching, first-loading, or the top search was just typed/cleared
  // and has not applied yet. While stale, nothing approves/dismisses:
  // the user must never act on rows they are not looking at (round 3).
  const staleData = isPlaceholderData || isFetching || isLoading || searchPending;
  const blockIfStale = (): boolean => {
    if (!staleData) return false;
    toast.info('Searching… approve waits until the latest rows are ready.');
    return true;
  };

  // "3 · Approve" anchor: rendered in EVERY state (loading, empty,
  // all-done, loaded) so the menu step always lands somewhere.
  const approveGroupsAnchor = (
    <div id="approve-groups" className="scroll-mt-24" aria-hidden="true" />
  );

  const exceptions = React.useMemo(
    () => exceptionData?.items || initialData || [],
    [exceptionData?.items, initialData],
  );
  // Scroll to the groups anchor when it appears (after load), and
  // when the hash changes while already on this page. Once per hash.
  const scrolledToGroupsRef = React.useRef(false);
  React.useEffect(() => {
    const scrollToGroups = () => {
      if (window.location.hash !== '#approve-groups') return;
      document
        .getElementById('approve-groups')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const onHashChange = () => {
      scrolledToGroupsRef.current = true;
      scrollToGroups();
    };
    window.addEventListener('hashchange', onHashChange);
    if (!isLoading && !scrolledToGroupsRef.current && window.location.hash === '#approve-groups') {
      scrolledToGroupsRef.current = true;
      requestAnimationFrame(scrollToGroups);
    }
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [isLoading, exceptions.length]);

  const serverTotalCount = exceptionData?.totalCount ?? exceptions.length;
  const serverTotalPages = exceptionData?.totalPages ?? 1;

  const filteredExceptions = React.useMemo(() => {
    let result = exceptions;
    if (statusFilter === 'NEW_PAYEE') {
      result = result.filter((e) => e.friendlyTypeLabel === 'New Payee');
    } else if (statusFilter === 'NEEDS_CATEGORY') {
      result = result.filter(
        (e) => e.friendlyTypeLabel === 'Category Needed' || e.friendlyTypeLabel === 'Subscription',
      );
    }

    // Server already searched same fields as count; re-filtering here
    // dropped rows and made counts disagree.
    return result;
  }, [exceptions, searchTerm, statusFilter]);

  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, columnSort]);

  const sortedExceptions = React.useMemo(() => {
    const list = [...filteredExceptions];
    if (!columnSort.column) return list;
    return list.sort((a, b) => {
      let cmp = 0;
      switch (columnSort.column) {
        case 'date':
          cmp = new Date(a.date).getTime() - new Date(b.date).getTime();
          break;
        case 'cleanPayee':
          cmp = a.cleanPayee.localeCompare(b.cleanPayee);
          break;
        case 'friendlyTypeLabel':
          cmp = a.friendlyTypeLabel.localeCompare(b.friendlyTypeLabel);
          break;
        case 'amount':
          cmp = a.amount - b.amount;
          break;
        case 'confidenceScore':
          cmp = a.confidenceScore - b.confidenceScore;
          break;
      }
      return columnSort.direction === 'asc' ? cmp : -cmp;
    });
  }, [filteredExceptions, columnSort]);

  const totalPages = Math.max(1, serverTotalPages);
  const paginatedExceptions = sortedExceptions;

  React.useEffect(() => {
    if (
      (!selectedId || !sortedExceptions.some((e) => e.id === selectedId)) &&
      sortedExceptions.length > 0
    ) {
      setSelectedId(sortedExceptions[0].id);
    }
  }, [sortedExceptions, selectedId]);

  const selectedException = exceptions.find((e) => e.id === selectedId);

  // Auto-sync category selection when selected item changes
  interface SplitRow {
    accountCode: string;
    amountStr: string;
    memo: string;
  }

  const [splittingItem, setSplittingItem] = React.useState<ExceptionItem | null>(null);
  const [splitError, setSplitError] = React.useState('');
  const [splitRows, setSplitRows] = React.useState<SplitRow[]>([
    { accountCode: '6010', amountStr: '', memo: '' },
    { accountCode: '6020', amountStr: '', memo: '' },
  ]);

  React.useEffect(() => {
    if (selectedException) {
      setSelectedCategoryCode(selectedException.suggestedAccountCode || '5020');
      setCategoryForId(selectedException.id);
      setShowRawMemo(false);
    }
  }, [selectedException?.id]);

  React.useEffect(() => {
    if (splittingItem) {
      const allowed = categoriesForDirection(splittingItem.direction);
      const suggested = allowed.some((c) => c.code === splittingItem.suggestedAccountCode)
        ? splittingItem.suggestedAccountCode
        : allowed[0]?.code || '3020';
      const second = allowed.find((c) => c.code !== suggested)?.code || suggested;
      setSplitRows([
        { accountCode: suggested, amountStr: '', memo: '' },
        { accountCode: second, amountStr: '', memo: '' },
      ]);
    }
  }, [splittingItem?.id]);

  // Counts come from the server answer, never local maths that
  // drifts after approve/undo (PR46 retest).
  const applyRemainingCount = (data: unknown) => {
    const remaining = (data as { data?: { remainingCount?: number } })?.data?.remainingCount;
    if (typeof remaining !== 'number') return;
    queryClient.setQueriesData<PaginatedExceptionsResult>(
      { queryKey: exceptionKeys.lists() },
      (old) =>
        old && !Array.isArray(old)
          ? {
              ...old,
              overallCount: remaining,
              totalCount: searchTerm.trim() ? old.totalCount : remaining,
            }
          : old,
    );
  };

  // Optimistic Mutation: Approve
  const resolveMutation = useMutation({
    mutationFn: ({
      id,
      category,
      note,
      splits,
    }: {
      id: string;
      category?: string;
      note?: string;
      splits?: SplitAllocationPayload[];
    }) =>
      resolveException(
        id,
        'APPROVE',
        note ||
          (splits
            ? 'Split multi-category transaction'
            : `Approved under category ${category}. Rule remembered: ${rememberRule}`),
        category,
        splits,
      ),
    onMutate: async ({ id }) => {
      const doneItem = exceptions.find((e) => e.id === id);
      await queryClient.cancelQueries({ queryKey: exceptionKeys.lists() });
      const previousQueries = queryClient.getQueriesData<
        PaginatedExceptionsResult | ExceptionItem[]
      >({
        queryKey: exceptionKeys.lists(),
      });

      const filterItem = (old: PaginatedExceptionsResult | ExceptionItem[] | undefined) => {
        if (!old) return old;
        if (Array.isArray(old)) {
          return old.filter((item) => item.id !== id);
        }
        const updatedItems = old.items.filter((item) => item.id !== id);
        return {
          ...old,
          items: updatedItems,
          totalCount: Math.max(0, old.totalCount - (old.items.length - updatedItems.length)),
        };
      };

      queryClient.setQueriesData<PaginatedExceptionsResult | ExceptionItem[]>(
        { queryKey: exceptionKeys.lists() },
        filterItem,
      );
      queryClient.setQueryData<PaginatedExceptionsResult | ExceptionItem[]>(
        [...exceptionKeys.lists(), tenantCurrency],
        filterItem,
      );

      setSelectedExceptionIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });

      const currentData = queryClient.getQueryData<PaginatedExceptionsResult | ExceptionItem[]>([
        ...exceptionKeys.lists(),
        tenantCurrency,
      ]);
      const currentList = Array.isArray(currentData) ? currentData : currentData?.items || [];
      if (currentList.length > 0) {
        setSelectedId(currentList[0].id);
      } else {
        setSelectedId(null);
      }

      return { previousQueries, doneItem };
    },
    onSuccess: (data, variables, context) => {
      applyRemainingCount(data);
      const done = context?.doneItem || exceptions.find((e) => e.id === variables.id);
      if (done) {
        const cat = STANDARD_CATEGORIES.find((c) => c.code === variables.category);
        setLastApproved({
          exceptionId: done.id,
          payee: done.cleanPayee,
          amount: done.amount,
          currency: done.currency,
          categoryName:
            variables.category === '3020'
              ? 'Personal (owner draw)'
              : cat?.name || done.suggestedCategory.replace(/^\d+\s*-\s*/, ''),
        });
        setSessionReviewed((n) => n + 1);
      }
      if (variables?.splits) {
        toast.success(`Split into ${variables.splits.length} parts and recorded in your books`);
      } else if (variables?.category === '3020') {
        toast.success('Recorded as Personal (not business).');
      } else {
        toast.success('Approved & recorded in your books');
      }
    },
    onError: (err: unknown, variables, context) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(([key, val]) => {
          queryClient.setQueryData(key, val);
        });
      }
      showFriendlyError(err, {
        fallbackTitle: 'Could not approve this row',
        onAction: () => resolveMutation.mutate(variables),
      });
      console.error('Failed to resolve exception item:', err);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
  });

  // Optimistic Mutation: Dismiss
  const dismissMutation = useMutation({
    mutationFn: (id: string) =>
      resolveException(id, 'REJECT', 'Ignored and kept out of your books.'),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: exceptionKeys.lists() });
      const previousQueries = queryClient.getQueriesData<
        PaginatedExceptionsResult | ExceptionItem[]
      >({
        queryKey: exceptionKeys.lists(),
      });

      const filterItem = (old: PaginatedExceptionsResult | ExceptionItem[] | undefined) => {
        if (!old) return old;
        if (Array.isArray(old)) {
          return old.filter((item) => item.id !== id);
        }
        const updatedItems = old.items.filter((item) => item.id !== id);
        return {
          ...old,
          items: updatedItems,
          totalCount: Math.max(0, old.totalCount - (old.items.length - updatedItems.length)),
        };
      };

      queryClient.setQueriesData<PaginatedExceptionsResult | ExceptionItem[]>(
        { queryKey: exceptionKeys.lists() },
        filterItem,
      );
      queryClient.setQueryData<PaginatedExceptionsResult | ExceptionItem[]>(
        [...exceptionKeys.lists(), tenantCurrency],
        filterItem,
      );

      setSelectedExceptionIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });

      const currentData = queryClient.getQueryData<PaginatedExceptionsResult | ExceptionItem[]>([
        ...exceptionKeys.lists(),
        tenantCurrency,
      ]);
      const currentList = Array.isArray(currentData) ? currentData : currentData?.items || [];
      if (currentList.length > 0) {
        setSelectedId(currentList[0].id);
      } else {
        setSelectedId(null);
      }

      return { previousQueries };
    },
    onSuccess: () => {
      toast.success('Transaction excluded and left unmatched.');
    },
    onError: (err, id, context) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(([key, val]) => {
          queryClient.setQueryData(key, val);
        });
      }
      showFriendlyError(err, {
        fallbackTitle: 'Could not update this row',
        onAction: () => dismissMutation.mutate(id),
      });
      console.error('Failed to dismiss exception item:', err);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
  });

  // Batch Selection State
  const [selectedExceptionIds, setSelectedExceptionIds] = React.useState<Set<string>>(new Set());

  // Automatically prune any selected IDs that are no longer pending
  React.useEffect(() => {
    if (selectedExceptionIds.size === 0) return;
    const pendingIdSet = new Set(exceptions.map((e) => e.id));
    const pruned = new Set<string>();
    selectedExceptionIds.forEach((id) => {
      if (pendingIdSet.has(id)) {
        pruned.add(id);
      }
    });
    if (pruned.size !== selectedExceptionIds.size) {
      setSelectedExceptionIds(pruned);
    }
  }, [exceptions, selectedExceptionIds]);

  // Batch Mutation
  const batchResolveMutation = useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: 'APPROVE' | 'REJECT' }) =>
      batchResolveExceptions(
        ids,
        action,
        action === 'APPROVE'
          ? `Batch approved by supervisor`
          : 'Batch ignored and kept out of your books',
      ),
    onMutate: async ({ ids }) => {
      await queryClient.cancelQueries({ queryKey: exceptionKeys.lists() });
      const previousQueries = queryClient.getQueriesData<
        PaginatedExceptionsResult | ExceptionItem[]
      >({
        queryKey: exceptionKeys.lists(),
      });
      const idSet = new Set(ids);

      const filterItems = (old: PaginatedExceptionsResult | ExceptionItem[] | undefined) => {
        if (!old) return old;
        if (Array.isArray(old)) {
          return old.filter((item) => !idSet.has(item.id));
        }
        const updatedItems = old.items.filter((item) => !idSet.has(item.id));
        return {
          ...old,
          items: updatedItems,
          totalCount: Math.max(0, old.totalCount - (old.items.length - updatedItems.length)),
        };
      };

      queryClient.setQueriesData<PaginatedExceptionsResult | ExceptionItem[]>(
        { queryKey: exceptionKeys.lists() },
        filterItems,
      );
      queryClient.setQueryData<PaginatedExceptionsResult | ExceptionItem[]>(
        [...exceptionKeys.lists(), tenantCurrency],
        filterItems,
      );

      setSelectedExceptionIds((prev) => {
        const next = new Set(prev);
        idSet.forEach((item) => next.delete(item));
        return next;
      });

      const currentData = queryClient.getQueryData<PaginatedExceptionsResult | ExceptionItem[]>([
        ...exceptionKeys.lists(),
        tenantCurrency,
      ]);
      const currentList = Array.isArray(currentData) ? currentData : currentData?.items || [];
      if (currentList.length > 0) {
        setSelectedId(currentList[0].id);
      } else {
        setSelectedId(null);
      }

      return { previousQueries };
    },
    onSuccess: (result, variables) => {
      // Never fake success (QA 22 Dec): server may resolve 0 of N.
      const data = (result as { data?: { resolvedCount?: number; failedCount?: number } })?.data;
      const resolved = data?.resolvedCount ?? 0;
      const failed = data?.failedCount ?? variables.ids.length - resolved;
      if (resolved === 0) {
        showFriendlyError(new Error('Pick what it was for first. Nothing was recorded.'), {
          onAction: () =>
            document
              .getElementById('approve-groups')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        });
        return;
      }
      if (variables.action === 'APPROVE') {
        toast.success(`Recorded ${resolved} ${resolved === 1 ? 'row' : 'rows'} in your books.`);
      } else {
        toast.success(`Excluded ${resolved} ${resolved === 1 ? 'row' : 'rows'} from books.`);
      }
      if (failed > 0) {
        showFriendlyError(new Error('rows were not recorded'), {
          fallbackTitle: `${failed} ${failed === 1 ? 'row was' : 'rows were'} not recorded`,
          onAction: () => window.scrollTo({ top: 0, behavior: 'smooth' }),
        });
      }
    },
    onError: (err, variables, context) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(([key, val]) => {
          queryClient.setQueryData(key, val);
        });
      }
      showFriendlyError(err, {
        fallbackTitle: 'Could not approve these rows',
        onAction: () => batchResolveMutation.mutate(variables),
      });
      console.error('Batch resolution error:', err);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
  });

  const isAllOnPageSelected =
    paginatedExceptions.length > 0 &&
    paginatedExceptions.every((e) => selectedExceptionIds.has(e.id));

  const toggleSelectAllOnPage = () => {
    setSelectedExceptionIds((prev) => {
      const next = new Set(prev);
      if (isAllOnPageSelected) {
        paginatedExceptions.forEach((e) => next.delete(e.id));
      } else {
        paginatedExceptions.forEach((e) => next.add(e.id));
      }
      return next;
    });
  };

  const toggleSelectException = (id: string, e?: React.SyntheticEvent) => {
    if (e) e.stopPropagation();
    setSelectedExceptionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Pre-flight Batch Confirmation Modal State
  const [confirmBatchModalOpen, setConfirmBatchModalOpen] = React.useState(false);
  const [batchActionType, setBatchActionType] = React.useState<'APPROVE' | 'REJECT'>('APPROVE');

  const selectAllFilteredExceptions = () => {
    setSelectedExceptionIds(new Set(filteredExceptions.map((e) => e.id)));
    toast.info(`Selected all ${filteredExceptions.length} exceptions across all pages.`);
  };

  const highConfidenceExceptions = React.useMemo(() => {
    return filteredExceptions.filter((e) => e.confidenceScore >= 90);
  }, [filteredExceptions]);

  const selectAllHighConfidence = () => {
    if (blockIfStale()) return;
    setSelectedExceptionIds(new Set(highConfidenceExceptions.map((e) => e.id)));
    toast.info(`Selected ${highConfidenceExceptions.length} high-confidence exceptions (≥90%).`);
  };

  const selectedTotalAmount = React.useMemo(() => {
    return Array.from(selectedExceptionIds).reduce((sum, id) => {
      const exc = exceptions.find((e) => e.id === id);
      return sum + (exc ? exc.amount : 0);
    }, 0);
  }, [selectedExceptionIds, exceptions]);

  // Smart Financial Partitioning: Approvable vs. Critical Anomalies
  const batchItems = React.useMemo(() => {
    const selectedList = exceptions.filter((e) => selectedExceptionIds.has(e.id));
    const isAnomaly = (e: ExceptionItem) =>
      e.type === 'OUT_OF_BALANCE_TRANSACTION' ||
      e.type === 'DUPLICATE_STATEMENT' ||
      e.type === 'DUPLICATE' ||
      e.type === 'DUPLICATE_TRANSACTION' ||
      e.type === 'INVOICE_TOTAL_MISMATCH' ||
      e.type === 'AI_FAILURE';

    const approvable = selectedList.filter((e) => !isAnomaly(e));
    const anomalies = selectedList.filter((e) => isAnomaly(e));

    const categoryBreakdown: Record<string, { count: number; totalAmount: number; name: string }> =
      {};
    for (const item of approvable) {
      const code = item.suggestedAccountCode || '5020';
      const catName = item.suggestedCategory || 'Operating Expense';
      if (!categoryBreakdown[code]) {
        categoryBreakdown[code] = { count: 0, totalAmount: 0, name: catName };
      }
      categoryBreakdown[code].count += 1;
      categoryBreakdown[code].totalAmount += item.amount;
    }

    const approvableTotal = approvable.reduce((sum, e) => sum + e.amount, 0);

    return {
      selectedList,
      approvable,
      anomalies,
      categoryBreakdown,
      approvableTotal,
    };
  }, [selectedExceptionIds, exceptions]);

  const handleOpenBatchApprove = () => {
    if (blockIfStale()) return;
    if (selectedExceptionIds.size === 0) return;
    setBatchActionType('APPROVE');
    setConfirmBatchModalOpen(true);
  };

  const handleOpenBatchDismiss = () => {
    if (blockIfStale()) return;
    if (selectedExceptionIds.size === 0) return;
    setBatchActionType('REJECT');
    setConfirmBatchModalOpen(true);
  };

  const handleBatchApproveHighConfidence = () => {
    if (blockIfStale()) return;
    if (highConfidenceExceptions.length === 0 || batchResolveMutation.isPending) return;
    setSelectedExceptionIds(new Set(highConfidenceExceptions.map((e) => e.id)));
    setBatchActionType('APPROVE');
    setConfirmBatchModalOpen(true);
  };

  const handleExecuteBatch = () => {
    // Confirm modal may be open when fresh data starts loading:
    // keep it open, approve nothing until rows are fresh again.
    if (blockIfStale()) return;
    setConfirmBatchModalOpen(false);
    if (batchActionType === 'APPROVE') {
      if (batchItems.approvable.length === 0) {
        showFriendlyError(new Error('Pick what it was for first. Nothing was recorded.'), {
          fallbackTitle: 'Check these rows one by one',
          onAction: () => window.scrollTo({ top: 0, behavior: 'smooth' }),
        });
        return;
      }
      const idsToApprove = batchItems.approvable.map((e) => e.id);
      setSelectedExceptionIds(new Set());
      batchResolveMutation.mutate(
        {
          ids: idsToApprove,
          action: 'APPROVE',
        },
        {
          onSuccess: () => {
            const last = batchItems.approvable[batchItems.approvable.length - 1];
            if (last) {
              setLastApproved({
                exceptionId: last.id,
                payee: last.cleanPayee,
                amount: last.amount,
                currency: last.currency,
                categoryName: last.suggestedCategory.replace(/^\d+\s*-\s*/, ''),
              });
            }
            if (batchItems.anomalies.length > 0) {
              toast.info(
                `${batchItems.anomalies.length} items with critical anomalies remain in the queue for manual review.`,
              );
            }
          },
        },
      );
    } else {
      const idsToDismiss = Array.from(selectedExceptionIds);
      setSelectedExceptionIds(new Set());
      batchResolveMutation.mutate({
        ids: idsToDismiss,
        action: 'REJECT',
      });
    }
  };

  const undoMutation = useMutation({
    mutationFn: (id: string) => undoExceptionResolution(id),
    onSuccess: (data) => {
      applyRemainingCount(data);
      toast.success('Undone — entry reversed, card is back in your review list.');
      setLastApproved(null);
      setSessionReviewed((n) => Math.max(0, n - 1));
    },
    onError: (err: unknown, id) => {
      showFriendlyError(err, {
        fallbackTitle: 'Could not undo',
        onAction: () => undoMutation.mutate(id),
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: exceptionKeys.all });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-overview'] });
    },
  });

  const handleApprove = () => {
    if (blockIfStale()) return;
    if (selectedId && !resolveMutation.isPending) {
      resolveMutation.mutate({ id: selectedId, category: selectedCategoryCode });
    }
  };

  const handleDismiss = () => {
    if (blockIfStale()) return;
    if (selectedId && !dismissMutation.isPending) {
      dismissMutation.mutate(selectedId);
    }
  };

  const handlePersonal = (id: string) => {
    if (blockIfStale()) return;
    if (!resolveMutation.isPending) {
      resolveMutation.mutate({
        id,
        category: '3020',
        note: 'Personal / non-business (owner draw)',
      });
    }
  };

  const handleApproveRow = (exc: ExceptionItem) => {
    if (blockIfStale()) return;
    if (!resolveMutation.isPending) {
      resolveMutation.mutate({ id: exc.id, category: exc.suggestedAccountCode || '5020' });
    }
  };

  const handleSkip = () => {
    if (!selectedId || filteredExceptions.length === 0) return;
    if (filteredExceptions.length === 1) {
      toast.info('This is the only pending item in the queue.');
      return;
    }
    const currentIndex = filteredExceptions.findIndex((e) => e.id === selectedId);
    const nextIndex = (currentIndex + 1) % filteredExceptions.length;
    setSelectedId(filteredExceptions[nextIndex].id);
    toast.info(`Skipped to next item (${nextIndex + 1} of ${filteredExceptions.length})`);
  };

  // Keyboard shortcut listener (Enter = Approve, S = Skip).
  // Enter on a button/link/input does that control's job only; a
  // stale category from the previous card never approves backwards.
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const modalOpen =
        confirmBatchModalOpen ||
        !!splittingItem ||
        !!document.querySelector('[role="dialog"], [aria-modal="true"]');
      if (e.key === 'Enter') {
        if (
          shouldApproveOnEnter({
            key: e.key,
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            altKey: e.altKey,
            repeat: e.repeat,
            targetTag: target?.tagName,
            targetRole: target?.getAttribute?.('role'),
            targetInteractive: !!target?.closest?.(
              'button, a, input, textarea, select, summary, label, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="option"], [tabindex]:not([tabindex="-1"])',
            ),
            targetIsContentEditable: !!target?.isContentEditable,
            focusInReviewCard: !!target?.closest?.('[data-review-card]'),
            modalOpen,
            pending: resolveMutation.isPending,
            staleData,
            selectedId,
            categoryCode: selectedCategoryCode,
            categoryForId,
            direction: selectedException?.direction,
          })
        ) {
          e.preventDefault();
          handleApprove();
        }
      } else if (
        (e.key === 's' || e.key === 'S') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !modalOpen &&
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement) &&
        !(target instanceof HTMLSelectElement) &&
        !target?.isContentEditable
      ) {
        e.preventDefault();
        handleSkip();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const getConfidenceBadge = (confidence: number) => {
    if (confidence >= 80) {
      return (
        <Badge
          variant="outline"
          className="text-xs font-semibold border-emerald-500/30 text-emerald-600 bg-emerald-500/10 dark:text-emerald-400 shrink-0 px-2 py-0.5"
        >
          🟢 {confidence}% High Match
        </Badge>
      );
    }
    if (confidence >= 55) {
      return (
        <Badge
          variant="outline"
          className="text-xs font-semibold border-amber-500/30 text-amber-600 bg-amber-500/10 dark:text-amber-400 shrink-0 px-2 py-0.5"
        >
          🟡 {confidence}% Suggested
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="text-xs font-semibold border-rose-500/30 text-rose-600 bg-rose-500/10 dark:text-rose-400 shrink-0 px-2 py-0.5"
      >
        🔴 {confidence}% Review
      </Badge>
    );
  };

  const getTypeIcon = (type: ExceptionType) => {
    switch (type) {
      case 'unrecognized_vendor':
      case 'UNKNOWN_TRANSACTION':
        return <Building2 className="w-4 h-4 text-primary" />;
      case 'ambiguous_category':
      case 'AMBIGUOUS_TRANSACTION':
        return <Sparkles className="w-4 h-4 text-amber-500" />;
      case 'DUPLICATE':
      case 'DUPLICATE_TRANSACTION':
        return <AlertTriangle className="w-4 h-4 text-rose-500" />;
      case 'missing_receipt':
      case 'MISSING_RECEIPT':
        return <FileQuestion className="w-4 h-4 text-blue-500" />;
      default:
        return <HelpCircle className="w-4 h-4 text-primary" />;
    }
  };

  if (isLoading && exceptions.length === 0) {
    return (
      <>
        {approveGroupsAnchor}
        <div className="flex flex-col md:flex-row gap-4 flex-1 min-h-0">
          <div className="w-full md:w-5/12 flex flex-col gap-2.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="p-3.5 rounded-xl border border-border/70 bg-card space-y-2.5">
                <div className="flex justify-between items-center">
                  <div className="h-4 w-32 bg-muted animate-pulse rounded" />
                  <div className="h-4 w-16 bg-muted animate-pulse rounded" />
                </div>
                <div className="h-3 w-48 bg-muted/60 animate-pulse rounded" />
                <div className="flex justify-between items-center pt-1">
                  <div className="h-4 w-20 bg-muted animate-pulse rounded" />
                  <div className="h-3 w-14 bg-muted/60 animate-pulse rounded" />
                </div>
              </div>
            ))}
          </div>
          <div className="hidden md:flex w-full md:w-7/12 flex-col bg-card border border-border/80 rounded-2xl p-6 space-y-4">
            <div className="h-8 w-48 bg-muted animate-pulse rounded" />
            <div className="h-4 w-64 bg-muted/60 animate-pulse rounded" />
            <div className="h-28 bg-muted/40 animate-pulse rounded-xl" />
            <div className="h-10 w-full bg-muted animate-pulse rounded-lg mt-auto" />
          </div>
        </div>
      </>
    );
  }

  if (exceptions.length === 0) {
    if (serverTotalCount > 0 || batchResolveMutation.isPending || isFetching) {
      return (
        <>
          {approveGroupsAnchor}
          <div className="flex flex-col md:flex-row gap-4 flex-1 min-h-0">
            <div className="w-full md:w-5/12 flex flex-col gap-2.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="p-3.5 rounded-xl border border-border/70 bg-card space-y-2.5"
                >
                  <div className="flex justify-between items-center">
                    <div className="h-4 w-32 bg-muted animate-pulse rounded" />
                    <div className="h-4 w-16 bg-muted animate-pulse rounded" />
                  </div>
                  <div className="h-3 w-48 bg-muted/60 animate-pulse rounded" />
                  <div className="flex justify-between items-center pt-1">
                    <div className="h-4 w-20 bg-muted animate-pulse rounded" />
                    <div className="h-3 w-14 bg-muted/60 animate-pulse rounded" />
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden md:flex w-full md:w-7/12 flex-col bg-card border border-border/80 rounded-2xl p-6 items-center justify-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
              <p className="text-sm font-medium text-muted-foreground">
                Loading next batch of exceptions...
              </p>
            </div>
          </div>
        </>
      );
    }

    const emptyKind = allDoneState({
      loadError: isError,
      search: searchTerm,
      overallCount: exceptionData?.overallCount,
      filteredCount: 0,
      jobsRunning,
    });
    if (emptyKind === 'error') {
      return (
        <div className="flex flex-col h-full pt-12">
          {approveGroupsAnchor}
          <EmptyState
            icon={AlertTriangle}
            title="Could not load your review list"
            description="The server did not answer. Your rows are still there — nothing was approved or lost. Please try again."
            actionLabel="Try again"
            onAction={() => void refetch()}
          />
        </div>
      );
    }
    if (emptyKind === 'search-empty') {
      return (
        <div className="flex flex-col h-full pt-12">
          {approveGroupsAnchor}
          <EmptyState
            icon={CheckCircle2}
            title={`No rows match “${searchTerm.trim()}”`}
            description={
              (exceptionData?.overallCount ?? 0) > 0
                ? `${(exceptionData?.overallCount ?? 0).toLocaleString()} rows still need your OK. Clear the top search to see them.`
                : 'Clear the top search to see all rows.'
            }
          />
        </div>
      );
    }
    if (emptyKind === 'more-left') {
      return (
        <div className="flex flex-col h-full pt-12">
          {approveGroupsAnchor}
          <EmptyState
            icon={Loader2}
            title="Loading more rows…"
            description={`${(exceptionData?.overallCount ?? 0).toLocaleString()} rows still need your OK.`}
            actionLabel="Refresh"
            onAction={() => void refetch()}
          />
        </div>
      );
    }
    if (emptyKind === 'unknown') {
      return (
        <div className="flex flex-col h-full pt-12">
          {approveGroupsAnchor}
          <EmptyState
            icon={Loader2}
            title={jobsRunning ? 'Still working in the background…' : 'Checking your review list…'}
            description={
              jobsRunning
                ? 'A bank file is still being read. Rows will appear here when ready — check the bell for progress.'
                : 'We do not know yet if rows are left. Nothing was approved or lost.'
            }
            actionLabel="Refresh"
            onAction={() => void refetch()}
          />
        </div>
      );
    }
    return (
      <div className="flex flex-col h-full pt-12">
        {approveGroupsAnchor}
        <EmptyState
          icon={CheckCircle2}
          title="All done"
          description={
            sessionReviewed > 0
              ? `You reviewed ${sessionReviewed} item${sessionReviewed === 1 ? '' : 's'}. Nothing else needs your OK. See your profit report next.`
              : 'Nothing needs your OK right now. Upload a statement and we will ask only about rows we are not sure about.'
          }
          actionLabel="View profit report"
          actionHref="/reports"
        />
      </div>
    );
  }

  const selectedCategoryObj =
    STANDARD_CATEGORIES.find((c) => c.code === selectedCategoryCode) || STANDARD_CATEGORIES[0];

  return (
    <div className="flex flex-col flex-1 min-h-0 space-y-3">
      {/* Approve by pattern first: many new names on a first statement */}
      <PatternBulkCard topSearch={searchTerm} staleData={staleData} />

      {/* Smart Payee Clusters Banner for bulk approvals.
          Anchor for the "3 · Approve" menu step. */}
      {approveGroupsAnchor}
      <ExceptionClustersBanner
        items={filteredExceptions}
        topSearch={searchTerm}
        listStale={staleData}
      />

      <p aria-live="polite" className="text-xs font-medium text-muted-foreground">
        {searchCountLabel({
          search: searchTerm,
          matching: serverTotalCount,
          overall: exceptionData?.overallCount ?? serverTotalCount,
          searching: staleData,
        })}
      </p>

      {/* Filter Tabs Bar (Scrollable on Mobile) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-0.5">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar w-full sm:w-auto pb-1 sm:pb-0">
          <Button
            variant={statusFilter === 'ALL' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setStatusFilter('ALL')}
            className="min-h-11 text-xs font-semibold rounded-lg shrink-0"
          >
            All rows (
            {stableButtonCount(
              exceptionData?.overallCount,
              Math.max(serverTotalCount, exceptions.length),
            ).toLocaleString()}
            )
          </Button>
          <Button
            variant={statusFilter === 'NEW_PAYEE' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setStatusFilter('NEW_PAYEE')}
            className="min-h-11 text-xs font-semibold rounded-lg shrink-0"
          >
            👤 New Payees
          </Button>
          <Button
            variant={statusFilter === 'NEEDS_CATEGORY' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setStatusFilter('NEEDS_CATEGORY')}
            className="min-h-11 text-xs font-semibold rounded-lg shrink-0"
          >
            ⚡ What was it for?
          </Button>
        </div>

        <div className="flex items-center gap-2.5">
          {/* View Mode Toggle */}
          <div className="flex items-center bg-muted/70 p-0.5 rounded-lg border border-border/60">
            <Button
              variant={viewMode === 'cards' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setViewMode('cards')}
              className="min-h-11 text-xs px-2.5 gap-1.5 rounded-md font-medium"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              One by one
            </Button>
            <Button
              variant={viewMode === 'split' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setViewMode('split')}
              className="min-h-11 text-xs px-2.5 gap-1.5 rounded-md font-medium"
            >
              <LayoutList className="w-3.5 h-3.5" />
              Split
            </Button>
            <Button
              variant={viewMode === 'table' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setViewMode('table')}
              className="min-h-11 text-xs px-2.5 gap-1.5 rounded-md font-medium"
            >
              <Table2 className="w-3.5 h-3.5" />
              Table View
            </Button>
          </div>

          <div className="hidden lg:flex items-center gap-2 text-xs text-muted-foreground border-l border-border/60 pl-2.5">
            <span>Shortcuts (click card first):</span>
            <kbd className="px-1.5 py-0.5 text-xs font-mono bg-muted rounded border border-border font-semibold">
              Enter
            </kbd>
            <span>Approve</span>
            <kbd className="px-1.5 py-0.5 text-xs font-mono bg-muted rounded border border-border font-semibold">
              S
            </kbd>
            <span>Skip</span>
          </div>
        </div>
      </div>

      {/* ⚡ High-Confidence AI Sweep Banner (Approach 2) */}
      {highConfidenceExceptions.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 py-2.5 bg-primary/10 border border-primary/20 rounded-xl text-xs animate-in fade-in duration-200">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary shrink-0" />
            <span className="text-foreground">
              {staleData ? (
                <strong>Searching… clear items will show when the latest rows are ready.</strong>
              ) : (
                <>
                  <strong>
                    {highConfidenceExceptions.length}{' '}
                    {highConfidenceExceptions.length === 1 ? 'item looks' : 'items look'} clear
                  </strong>{' '}
                  — AI is fairly sure (90%+) about the category.
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="outline"
              className="min-h-11 text-xs px-2.5 border-primary/30 text-primary hover:bg-primary/20"
              onClick={selectAllHighConfidence}
              disabled={staleData}
            >
              {staleData
                ? 'Searching…'
                : `Select High Confidence (${highConfidenceExceptions.length})`}
            </Button>
            <Button
              size="sm"
              className="min-h-11 text-xs px-3 bg-primary text-primary-foreground font-medium shadow-xs"
              onClick={handleBatchApproveHighConfidence}
              disabled={batchResolveMutation.isPending || staleData}
            >
              {batchResolveMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
              ) : (
                <Check className="w-3.5 h-3.5 mr-1" />
              )}
              {staleData ? 'Searching…' : `Approve All ${highConfidenceExceptions.length}`}
            </Button>
          </div>
        </div>
      )}

      {sortedExceptions.length === 0 ? (
        <Card className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
          <HelpCircle className="w-10 h-10 text-muted-foreground/60" />
          <div>
            <h4 className="font-semibold text-sm">No Matching Review Items</h4>
            <p className="text-xs text-muted-foreground mt-1">
              No transactions match your current search criteria or filter.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setStatusFilter('ALL');
            }}
          >
            Reset Filters
          </Button>
        </Card>
      ) : viewMode === 'cards' && selectedException ? (
        <ReviewCard
          item={selectedException}
          position={sessionReviewed + 1}
          total={sessionReviewed + Math.max(serverTotalCount, sortedExceptions.length)}
          categories={categoriesForDirection(selectedException.direction)}
          selectedCategoryCode={selectedCategoryCode}
          onCategoryChange={(code) => {
            setSelectedCategoryCode(code);
            setCategoryForId(selectedException.id);
          }}
          onApprove={handleApprove}
          onPersonal={() => handlePersonal(selectedException.id)}
          onSkip={handleSkip}
          busy={resolveMutation.isPending || staleData}
          lastApproved={lastApproved}
          onUndo={lastApproved ? () => undoMutation.mutate(lastApproved.exceptionId) : undefined}
          undoBusy={undoMutation.isPending}
        />
      ) : viewMode === 'table' ? (
        <Card
          className={`flex-1 flex flex-col overflow-hidden border border-border/80 shadow-xs rounded-xl min-h-[480px] ${
            isPlaceholderData
              ? 'opacity-60 transition-opacity duration-150'
              : 'transition-opacity duration-150'
          }`}
        >
          <CardContent className="p-0 flex-1 overflow-auto flex flex-col">
            {isAllOnPageSelected && filteredExceptions.length > paginatedExceptions.length && (
              <div className="flex items-center justify-between px-4 py-2 bg-primary/10 border-b border-primary/20 text-xs shrink-0">
                <div className="flex items-center gap-1.5 flex-wrap text-foreground">
                  <span>
                    All <strong>{paginatedExceptions.length}</strong> exceptions on this page are
                    selected.
                  </span>
                  {selectedExceptionIds.size !== filteredExceptions.length ? (
                    <button
                      type="button"
                      onClick={selectAllFilteredExceptions}
                      className="font-semibold text-primary underline underline-offset-2 hover:text-primary/80 cursor-pointer ml-1"
                    >
                      Select all {filteredExceptions.length} exceptions matching this filter
                    </button>
                  ) : (
                    <span className="text-primary font-semibold ml-1">
                      ✓ All {filteredExceptions.length} exceptions in this filter are selected.
                    </span>
                  )}
                </div>
                {selectedExceptionIds.size === filteredExceptions.length && (
                  <button
                    type="button"
                    onClick={() => setSelectedExceptionIds(new Set())}
                    className="text-muted-foreground hover:text-foreground text-xs underline cursor-pointer font-medium"
                  >
                    Clear selection
                  </button>
                )}
              </div>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[44px] px-3">
                    <input
                      type="checkbox"
                      checked={
                        paginatedExceptions.length > 0 &&
                        paginatedExceptions.every((e) => selectedExceptionIds.has(e.id))
                      }
                      onChange={toggleSelectAllOnPage}
                      className="w-4 h-4 rounded border-border text-primary focus:ring-primary cursor-pointer accent-primary"
                      aria-label="Select all on this page"
                    />
                  </TableHead>
                  <TableHead
                    className="cursor-pointer hover:text-foreground select-none group w-[120px]"
                    onClick={() => toggleColumnSort('date')}
                  >
                    <div className="flex items-center">Date {renderSortIcon('date')}</div>
                  </TableHead>
                  <TableHead
                    className="cursor-pointer hover:text-foreground select-none group"
                    onClick={() => toggleColumnSort('cleanPayee')}
                  >
                    <div className="flex items-center">
                      Counterparty & Inquiry {renderSortIcon('cleanPayee')}
                    </div>
                  </TableHead>
                  <TableHead
                    className="cursor-pointer hover:text-foreground select-none group"
                    onClick={() => toggleColumnSort('friendlyTypeLabel')}
                  >
                    <div className="flex items-center">
                      Type {renderSortIcon('friendlyTypeLabel')}
                    </div>
                  </TableHead>
                  <TableHead
                    className="text-right cursor-pointer hover:text-foreground select-none group"
                    onClick={() => toggleColumnSort('amount')}
                  >
                    <div className="flex items-center justify-end">
                      Amount {renderSortIcon('amount')}
                    </div>
                  </TableHead>
                  <TableHead
                    className="cursor-pointer hover:text-foreground select-none group w-[150px]"
                    onClick={() => toggleColumnSort('confidenceScore')}
                  >
                    <div className="flex items-center">
                      Confidence {renderSortIcon('confidenceScore')}
                    </div>
                  </TableHead>
                  <TableHead className="text-right w-[180px]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedExceptions.map((exc) => {
                  const isOutflow = exc.direction === 'OUTFLOW';
                  const isChecked = selectedExceptionIds.has(exc.id);
                  return (
                    <TableRow
                      key={exc.id}
                      className={`hover:bg-muted/40 transition-colors ${
                        isChecked ? 'bg-primary/5' : ''
                      }`}
                    >
                      <TableCell className="w-[44px] px-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectException(exc.id)}
                          className="w-4 h-4 rounded border-border text-primary focus:ring-primary cursor-pointer accent-primary"
                          aria-label={`Select exception ${exc.cleanPayee}`}
                        />
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                        {formatIsoDate(exc.date)}
                      </TableCell>
                      <TableCell>
                        <div className="font-bold text-sm text-foreground flex items-center gap-2">
                          {getTypeIcon(exc.type)}
                          <span className="truncate">{exc.cleanPayee}</span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5 max-w-sm truncate">
                          {exc.friendlyQuestion}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5">
                          {exc.friendlyTypeLabel}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono font-bold text-sm tabular-nums whitespace-nowrap">
                        <span
                          className={
                            isOutflow ? 'text-foreground' : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {isOutflow ? '-' : '+'}
                          {formatCurrency(exc.amount, exc.currency || tenantCurrency)}
                        </span>
                      </TableCell>
                      <TableCell>{getConfidenceBadge(exc.confidenceScore)}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {isOutflow && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handlePersonal(exc.id)}
                              disabled={resolveMutation.isPending || staleData}
                              className="min-h-11 text-xs px-2 text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 font-medium cursor-pointer"
                              title="1-Click Owner Draw (Account 3020)"
                            >
                              <Wallet className="w-3 h-3 mr-1" />
                              Draw
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setSplitError('');
                              setSplittingItem(exc);
                            }}
                            className="min-h-11 text-xs px-2 text-indigo-600 dark:text-indigo-400 border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 font-medium cursor-pointer"
                            title="Split into parts"
                          >
                            <Split className="w-3 h-3 mr-1" />
                            Split
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setSelectedId(exc.id);
                              setViewMode('split');
                            }}
                            className="min-h-11 text-xs px-2.5 cursor-pointer"
                          >
                            Review
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => handleApproveRow(exc)}
                            disabled={resolveMutation.isPending || staleData}
                            className="min-h-11 text-xs px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                          >
                            <Check className="w-3 h-3 mr-1" />
                            Approve
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>

          {/* Table Pagination Footer */}
          {serverTotalCount > pageSize && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-2.5 border-t bg-muted/20 shrink-0">
              <div className="text-xs text-muted-foreground">
                Showing{' '}
                <span className="font-medium text-foreground">
                  {(currentPage - 1) * pageSize + 1}
                </span>{' '}
                to{' '}
                <span className="font-medium text-foreground">
                  {Math.min(currentPage * pageSize, serverTotalCount)}
                </span>{' '}
                of{' '}
                <span className="font-medium text-foreground">
                  {serverTotalCount.toLocaleString()}
                </span>{' '}
                exceptions
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="min-h-11 px-2.5 text-xs"
                >
                  <ChevronLeft className="w-3.5 h-3.5 mr-1" />
                  Previous
                </Button>
                <span className="text-xs font-mono px-2 text-muted-foreground">
                  Page {currentPage} of {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage >= totalPages}
                  className="min-h-11 px-2.5 text-xs"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5 ml-1" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      ) : (
        /* Main Master-Detail Split Screen */
        <div
          className={`flex flex-col md:flex-row gap-4 flex-1 min-h-[580px] md:h-[calc(100vh-14rem)] ${
            isPlaceholderData
              ? 'opacity-60 transition-opacity duration-150'
              : 'transition-opacity duration-150'
          }`}
        >
          {/* Left Pane: Triage Cards List (40% Width) */}
          <div
            className={`w-full md:w-5/12 flex-col gap-2 overflow-y-auto pr-1.5 ${
              mobileView === 'detail' ? 'hidden md:flex' : 'flex'
            }`}
          >
            <div className="flex items-center justify-between px-1 py-0.5 text-xs text-muted-foreground shrink-0">
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground select-none">
                <input
                  type="checkbox"
                  checked={
                    paginatedExceptions.length > 0 &&
                    paginatedExceptions.every((e) => selectedExceptionIds.has(e.id))
                  }
                  onChange={toggleSelectAllOnPage}
                  className="w-3.5 h-3.5 rounded border-border text-primary focus:ring-primary cursor-pointer accent-primary"
                />
                <span>Select all on page ({paginatedExceptions.length})</span>
              </label>
              {selectedExceptionIds.size > 0 && (
                <span className="font-semibold text-primary text-xs">
                  {selectedExceptionIds.size} selected
                </span>
              )}
            </div>
            {isAllOnPageSelected && filteredExceptions.length > paginatedExceptions.length && (
              <div className="p-2.5 rounded-xl bg-primary/10 border border-primary/20 text-xs text-foreground shrink-0 space-y-1">
                <div>
                  All <strong>{paginatedExceptions.length}</strong> items on this page are selected.
                </div>
                {selectedExceptionIds.size !== filteredExceptions.length ? (
                  <button
                    type="button"
                    onClick={selectAllFilteredExceptions}
                    className="font-semibold text-primary underline hover:text-primary/80 cursor-pointer block"
                  >
                    Select all {filteredExceptions.length} exceptions in this filter
                  </button>
                ) : (
                  <div className="font-semibold text-primary flex items-center justify-between">
                    <span>✓ All {filteredExceptions.length} exceptions selected</span>
                    <button
                      type="button"
                      onClick={() => setSelectedExceptionIds(new Set())}
                      className="text-muted-foreground hover:text-foreground underline text-xs cursor-pointer font-medium"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>
            )}
            {paginatedExceptions.map((exc) => {
              const isSelected = selectedId === exc.id;
              const isOutflow = exc.direction === 'OUTFLOW';
              const isChecked = selectedExceptionIds.has(exc.id);

              return (
                <div
                  key={exc.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSelectedId(exc.id);
                    setMobileView('detail');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(exc.id);
                      setMobileView('detail');
                    }
                  }}
                  className={`w-full shrink-0 text-left p-3.5 rounded-xl border transition-all cursor-pointer relative ${
                    isSelected
                      ? 'border-primary bg-primary/5 shadow-sm ring-1 ring-primary/40'
                      : isChecked
                        ? 'border-primary/50 bg-primary/5'
                        : 'border-border/80 bg-card hover:bg-muted/40 hover:border-border'
                  }`}
                >
                  {/* Active Indicator Strip */}
                  {isSelected && (
                    <div className="absolute left-0 top-2.5 bottom-2.5 w-1 bg-primary rounded-r" />
                  )}

                  <div className="flex items-start gap-2.5">
                    <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => toggleSelectException(exc.id, e)}
                        className="w-4 h-4 rounded border-border text-primary focus:ring-primary cursor-pointer accent-primary shrink-0"
                        aria-label={`Select ${exc.cleanPayee}`}
                      />
                    </div>
                    <div className="p-1.5 rounded-lg bg-muted/60 shrink-0 mt-0.5">
                      {getTypeIcon(exc.type)}
                    </div>

                    <div className="flex-1 min-w-0">
                      {/* Top Row: Clean Payee & Prominent Amount */}
                      <div className="flex justify-between items-start gap-2 mb-0.5">
                        <span className="font-bold text-sm text-foreground truncate">
                          {exc.cleanPayee}
                        </span>
                        <span
                          className={`font-mono tabular-nums font-bold text-sm whitespace-nowrap shrink-0 ${
                            isOutflow ? 'text-foreground' : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {isOutflow ? '-' : '+'}
                          {formatCurrency(exc.amount, exc.currency || tenantCurrency)}
                        </span>
                      </div>

                      {/* Middle Row: Plain-English Question */}
                      <p className="text-xs text-muted-foreground truncate mb-2">
                        {exc.friendlyQuestion}
                      </p>

                      {/* Bottom Row: Badges & Date */}
                      <div className="flex justify-between items-center text-xs">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge variant="secondary" className="text-xs font-medium px-2 py-0.5">
                            {exc.friendlyTypeLabel}
                          </Badge>
                          {getConfidenceBadge(exc.confidenceScore)}
                        </div>
                        <span className="tabular-nums font-mono text-muted-foreground text-xs shrink-0">
                          {formatIsoDate(exc.date)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Split View Left Pane Mini Pagination */}
            {serverTotalCount > pageSize && (
              <div className="flex items-center justify-between p-2 pt-3 border-t border-border/60 text-xs text-muted-foreground shrink-0 mt-auto">
                <span>
                  Page {currentPage} of {totalPages}
                  <span className="ml-1 text-xs text-muted-foreground">
                    ({serverTotalCount.toLocaleString()} total)
                  </span>
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-2 text-xs"
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage >= totalPages}
                    className="px-2 text-xs"
                    aria-label="Next page"
                  >
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Right Pane: Action & Decision Pane (60% Width) - Responsive & Accessible */}
          <div
            className={`w-full md:w-7/12 flex-col min-h-0 bg-card border border-border/80 rounded-2xl overflow-hidden shadow-sm ${
              mobileView === 'list' ? 'hidden md:flex' : 'flex'
            }`}
          >
            {selectedException ? (
              <>
                {/* Header Hero (Mobile-Responsive Amount & Labels) */}
                <div className="p-4 sm:p-5 border-b border-border/60 bg-muted/20 shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setMobileView('list')}
                    className="md:hidden self-start -ml-2 text-muted-foreground hover:text-foreground min-h-11 px-2 mb-2 text-xs"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 mr-1" /> Back to review list
                  </Button>

                  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 sm:gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                        <Badge
                          variant="outline"
                          className="font-mono text-xs font-semibold bg-background shrink-0 px-2 py-0.5"
                        >
                          ID: {selectedException.id.slice(0, 8).toUpperCase()}
                        </Badge>
                        {getConfidenceBadge(selectedException.confidenceScore)}
                        <span className="text-xs font-mono text-muted-foreground shrink-0">
                          • {formatIsoDate(selectedException.date)}
                        </span>
                      </div>
                      <h2 className="text-lg sm:text-2xl font-bold text-foreground tracking-tight truncate">
                        {selectedException.cleanPayee}
                      </h2>
                    </div>

                    <div className="sm:text-right shrink-0 flex sm:flex-col items-baseline sm:items-end justify-between sm:justify-start gap-2 pt-1 sm:pt-0 border-t sm:border-t-0 border-border/40">
                      <div className="text-xs text-muted-foreground uppercase font-bold tracking-wider">
                        Amount
                      </div>
                      <div
                        className={`text-xl sm:text-3xl font-mono tabular-nums font-bold tracking-tight ${
                          selectedException.direction === 'OUTFLOW'
                            ? 'text-foreground'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {selectedException.direction === 'OUTFLOW' ? '-' : '+'}
                        {formatCurrency(
                          selectedException.amount,
                          selectedException.currency || tenantCurrency,
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Inline Raw Memo Drawer Toggle */}
                  <div className="mt-2.5 pt-2 border-t border-border/40">
                    <button
                      type="button"
                      onClick={() => setShowRawMemo(!showRawMemo)}
                      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      <span>{showRawMemo ? 'Hide raw bank memo' : 'View bank statement memo'}</span>
                      {showRawMemo ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>

                    {showRawMemo && (
                      <div className="mt-2 p-2.5 rounded-lg bg-background/80 border border-border/70 font-mono text-xs text-muted-foreground break-all leading-relaxed">
                        {selectedException.rawMemo || 'Memo unavailable for this item.'}
                        {selectedException.statementPage && selectedException.statementLine ? (
                          <div className="mt-1">
                            Page {selectedException.statementPage} · Statement line{' '}
                            {selectedException.statementLine}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>

                {/* Body: Unified View */}
                <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between space-y-4 bg-background/40 overflow-y-auto">
                  {/* 1. Compact AI Assistant Recommendation */}
                  <div className="p-3 rounded-xl border border-primary/20 bg-primary/5 flex items-start gap-2.5 shrink-0">
                    <div className="p-1.5 rounded-md bg-primary/10 text-primary shrink-0 mt-0.5">
                      <Bot className="w-4 h-4" />
                    </div>
                    <div className="text-xs text-foreground leading-relaxed">
                      <span className="font-semibold text-primary">AI Recommendation: </span>
                      {selectedException.aiProposal}
                    </div>
                  </div>

                  {/* 2. Interactive Category & Rule Configuration */}
                  <div className="p-3.5 sm:p-4 rounded-xl border border-border/80 bg-card space-y-3 shrink-0 shadow-none">
                    <div>
                      <label className="text-xs font-semibold text-foreground mb-1.5 flex items-center justify-between">
                        <span>What was it for?</span>
                        <span className="text-xs font-semibold text-muted-foreground font-mono">
                          Code: {selectedCategoryCode}
                        </span>
                      </label>
                      <select
                        value={selectedCategoryCode}
                        onChange={(e) => {
                          setSelectedCategoryCode(e.target.value);
                          setCategoryForId(selectedException.id);
                        }}
                        className="w-full h-9 px-3 text-xs bg-background border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary font-medium"
                      >
                        {categoriesForDirection(selectedException.direction).map((cat) => (
                          <option key={cat.code} value={cat.code}>
                            {categoryLabel(cat)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <input
                        type="checkbox"
                        id="rememberRule"
                        checked={rememberRule}
                        onChange={(e) => setRememberRule(e.target.checked)}
                        className="w-3.5 h-3.5 text-primary rounded border-border focus:ring-primary cursor-pointer"
                      />
                      <label
                        htmlFor="rememberRule"
                        className="text-xs text-foreground font-medium cursor-pointer"
                      >
                        Always remember this choice for future &ldquo;
                        {selectedException.cleanPayee}
                        &rdquo; transfers
                      </label>
                    </div>

                    {/* Double-Entry Ledger Guarantee */}
                    <div className="p-2.5 rounded-lg bg-muted/40 border border-border/60 text-xs text-muted-foreground flex items-center gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>
                        Money {selectedException.direction === 'OUTFLOW' ? 'out' : 'in'} ·{' '}
                        <strong>{selectedCategoryObj.name}</strong>{' '}
                        <span className="text-muted-foreground">
                          (Debit/Credit kept for your accountant)
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Spacer */}
                  <div className="flex-1" />
                </div>

                {/* Footer Actions (Responsive Buttons & Sticky on Mobile) */}
                <div className="p-3 sm:p-4 border-t border-border/60 bg-muted/20 shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleDismiss}
                    disabled={dismissMutation.isPending || resolveMutation.isPending || staleData}
                    className="text-xs text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer h-8 px-2.5 justify-center sm:justify-start order-3 sm:order-1"
                    title="Exclude from books without recording to your books"
                  >
                    <XCircle className="w-3.5 h-3.5 mr-1" />
                    Ignore / Exclude
                  </Button>

                  <div className="flex items-center gap-2 w-full sm:w-auto order-1 sm:order-2 flex-wrap">
                    {selectedException.direction === 'OUTFLOW' && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => selectedId && handlePersonal(selectedId)}
                        disabled={resolveMutation.isPending || staleData}
                        className="text-xs cursor-pointer h-8 px-3 text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 font-medium"
                        title="1-Click Owner Draw: Categorizes personal debit to Equity Account 3020 with 100% tax compliance"
                      >
                        <Wallet className="w-3.5 h-3.5 mr-1 text-amber-600 dark:text-amber-400" />
                        Owner&apos;s Draw (3020)
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (selectedException) {
                          setSplitError('');
                          setSplittingItem(selectedException);
                        }
                      }}
                      disabled={resolveMutation.isPending}
                      className="text-xs cursor-pointer h-8 px-3 text-indigo-600 dark:text-indigo-400 border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 font-medium"
                      title="Split into parts"
                    >
                      <Split className="w-3.5 h-3.5 mr-1" />
                      Split
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleSkip}
                      disabled={resolveMutation.isPending}
                      className="text-xs cursor-pointer h-8 px-3 flex-1 sm:flex-initial"
                    >
                      Skip (S)
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      onClick={handleApprove}
                      disabled={resolveMutation.isPending || staleData}
                      className="text-xs bg-primary hover:bg-primary/90 text-primary-foreground font-semibold h-8 px-4 cursor-pointer shadow-sm flex-1 sm:flex-initial"
                    >
                      {resolveMutation.isPending ? (
                        <>
                          <Loader2 className="w-3 h-3 mr-1.5 animate-spin" />
                          Recording...
                        </>
                      ) : staleData ? (
                        'Searching…'
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5 mr-1.5" />
                          Approve & Record
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center p-8 text-center text-muted-foreground text-xs">
                <p>Select a transaction from the list on the left to review details.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Batch Action Bar (Approach 1) */}
      {selectedExceptionIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 sm:gap-3 bg-card/95 backdrop-blur-md border border-border/80 px-4 py-2.5 rounded-2xl shadow-2xl animate-in slide-in-from-bottom-5 duration-200 max-w-[95vw] sm:max-w-none">
          <div className="flex items-center gap-2 pr-2.5 sm:pr-3 border-r border-border/60 shrink-0">
            <Badge variant="default" className="text-xs px-2 py-0.5 font-medium">
              {selectedExceptionIds.size} Selected
            </Badge>
            <span className="text-xs font-mono font-bold text-foreground tabular-nums hidden sm:inline">
              {formatCurrency(selectedTotalAmount, tenantCurrency)}
            </span>
          </div>
          <Button
            size="sm"
            className="h-8 text-xs px-3 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold gap-1.5 shadow-sm cursor-pointer"
            disabled={batchResolveMutation.isPending || staleData}
            onClick={handleOpenBatchApprove}
          >
            {batchResolveMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            {staleData ? 'Searching…' : `Approve Selected (${selectedExceptionIds.size})`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs px-2.5 text-destructive border-destructive/30 hover:bg-destructive/10 gap-1.5 cursor-pointer"
            disabled={batchResolveMutation.isPending || staleData}
            onClick={handleOpenBatchDismiss}
          >
            <XCircle className="w-3.5 h-3.5" />
            Dismiss
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-xs px-2 text-muted-foreground hover:text-foreground cursor-pointer"
            onClick={() => setSelectedExceptionIds(new Set())}
          >
            Clear
          </Button>
        </div>
      )}

      {/* Pre-Flight Batch Resolution Confirmation Modal */}
      {confirmBatchModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div
            className="bg-card border border-border shadow-2xl rounded-2xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-confirm-title"
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between p-5 border-b border-border/80 bg-muted/20">
              <div className="flex items-start gap-3">
                <div
                  className={`p-2 rounded-xl shrink-0 ${
                    batchActionType === 'APPROVE'
                      ? 'bg-primary/10 text-primary'
                      : 'bg-destructive/10 text-destructive'
                  }`}
                >
                  {batchActionType === 'APPROVE' ? (
                    <ShieldCheck className="w-5 h-5" />
                  ) : (
                    <XCircle className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 id="batch-confirm-title" className="text-base font-bold text-foreground">
                    {batchActionType === 'APPROVE'
                      ? 'Pre-Flight Batch Approval Review'
                      : 'Confirm Batch Dismissal'}
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {batchActionType === 'APPROVE'
                      ? 'Review financial impact and your books partitions before recording.'
                      : 'Dismissed transactions are excluded from books and will not post to the ledger.'}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground cursor-pointer rounded-lg"
                onClick={() => setConfirmBatchModalOpen(false)}
                disabled={batchResolveMutation.isPending}
              >
                <X className="w-4 h-4" />
                <span className="sr-only">Close</span>
              </Button>
            </div>

            {/* Modal Content */}
            <div className="p-5 space-y-4 overflow-y-auto">
              {batchActionType === 'APPROVE' ? (
                <>
                  {/* Summary Metric Cards */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 bg-muted/40 rounded-xl border border-border/60">
                      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        Approvable For Posting
                      </div>
                      <div className="text-lg font-bold text-foreground mt-0.5">
                        {batchItems.approvable.length}{' '}
                        <span className="text-xs font-normal text-muted-foreground">txns</span>
                      </div>
                      <div className="text-xs font-mono font-semibold text-primary mt-0.5">
                        {formatCurrency(batchItems.approvableTotal, tenantCurrency)}
                      </div>
                    </div>
                    <div className="p-3 bg-muted/40 rounded-xl border border-border/60">
                      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        Excluded / Anomalies
                      </div>
                      <div className="text-lg font-bold text-foreground mt-0.5">
                        {batchItems.anomalies.length}{' '}
                        <span className="text-xs font-normal text-muted-foreground">txns</span>
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Requires manual review
                      </div>
                    </div>
                  </div>

                  {/* Safety Partition Alert if anomalies exist */}
                  {batchItems.anomalies.length > 0 && (
                    <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <strong className="font-semibold">
                          {batchItems.anomalies.length} Critical Anomaly{' '}
                          {batchItems.anomalies.length === 1 ? 'Item' : 'Items'} Excluded:
                        </strong>{' '}
                        Items flagged with critical severity or reconciliation discrepancy will not
                        be auto-posted. They remain safely in your review queue.
                      </div>
                    </div>
                  )}

                  {/* your books Category Allocation Breakdown */}
                  {Object.keys(batchItems.categoryBreakdown).length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-foreground px-0.5">
                        <span>What it was for — breakdown</span>
                        <span className="text-muted-foreground font-medium text-xs font-mono">
                          Bank money (1010)
                        </span>
                      </div>
                      <div className="border border-border/70 rounded-xl divide-y divide-border/50 max-h-44 overflow-y-auto bg-muted/20">
                        {Object.entries(batchItems.categoryBreakdown).map(([code, item]) => (
                          <div
                            key={code}
                            className="p-2.5 flex items-center justify-between text-xs hover:bg-muted/30"
                          >
                            <div>
                              <div className="font-semibold text-foreground">
                                <span className="font-mono text-muted-foreground mr-1.5">
                                  {code}
                                </span>
                                {item.name}
                              </div>
                              <div className="text-xs text-muted-foreground mt-0.5">
                                {item.count} {item.count === 1 ? 'transaction' : 'transactions'}
                              </div>
                            </div>
                            <div className="text-right font-mono font-semibold text-foreground">
                              {formatCurrency(item.totalAmount, tenantCurrency)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Accounting Invariant Notice */}
                  <div className="text-xs text-muted-foreground flex items-center gap-1.5 px-0.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span>
                      Every row balances: money out equals money in. Your accountant can check it.
                    </span>
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <div className="p-3.5 bg-destructive/10 border border-destructive/20 rounded-xl text-xs text-destructive flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <strong className="font-semibold">
                        Dismiss {selectedExceptionIds.size} transactions:
                      </strong>
                      <p className="mt-1 text-muted-foreground text-xs">
                        These items will be marked as dismissed and excluded from your financial
                        statements without creating records.
                      </p>
                    </div>
                  </div>
                  <div className="p-3 bg-muted/40 rounded-xl border border-border/60 text-xs">
                    <div className="text-muted-foreground">Total Value:</div>
                    <div className="text-base font-mono font-bold text-foreground mt-0.5">
                      {formatCurrency(selectedTotalAmount, tenantCurrency)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-border/80 bg-muted/10 flex items-center justify-end gap-2.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmBatchModalOpen(false)}
                disabled={batchResolveMutation.isPending}
                className="h-8 text-xs cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleExecuteBatch}
                disabled={
                  batchResolveMutation.isPending ||
                  staleData ||
                  (batchActionType === 'APPROVE' && batchItems.approvable.length === 0)
                }
                className={`h-8 text-xs font-semibold cursor-pointer ${
                  batchActionType === 'APPROVE'
                    ? 'bg-primary hover:bg-primary/90 text-primary-foreground'
                    : 'bg-destructive hover:bg-destructive/90 text-destructive-foreground'
                }`}
              >
                {batchResolveMutation.isPending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                    Processing...
                  </>
                ) : staleData ? (
                  'Searching… approve waits'
                ) : batchActionType === 'APPROVE' ? (
                  <>
                    <Check className="w-3.5 h-3.5 mr-1.5" />
                    Post {batchItems.approvable.length} to your books
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 mr-1.5" />
                    Dismiss {selectedExceptionIds.size} Items
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Split Transaction Modal */}
      {splittingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget && !resolveMutation.isPending) {
              setSplittingItem(null);
            }
          }}
        >
          <div className="relative w-full max-w-2xl bg-card border border-border rounded-xl shadow-2xl p-6 animate-in fade-in-0 zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-border/60">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-500">
                  <Split className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                    Split this row: {splittingItem.cleanPayee}
                    <Badge
                      variant="outline"
                      className="text-[10px] font-semibold bg-indigo-500/5 text-indigo-600 dark:text-indigo-400 border-indigo-500/20"
                    >
                      Split into parts
                    </Badge>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Total Amount:{' '}
                    <span className="font-mono font-bold text-foreground">
                      {formatCurrency(
                        splittingItem.amount,
                        splittingItem.currency || tenantCurrency,
                      )}
                    </span>{' '}
                    • {formatIsoDate(splittingItem.date)}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSplittingItem(null)}
                disabled={resolveMutation.isPending}
                aria-label="Close split"
                className="min-h-11 min-w-11 p-0 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            <p className="text-xs text-muted-foreground mb-4">
              Allocate this bank transaction across multiple accounts in your your books. The sum of
              all line items must equal the total transaction amount.
            </p>

            <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {splitRows.map((row, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-muted/20"
                >
                  <div className="flex-1 min-w-[160px]">
                    <label className="text-[10px] uppercase font-bold text-muted-foreground tracking-wider mb-1 block">
                      What was it for?
                    </label>
                    <select
                      value={row.accountCode}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSplitRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, accountCode: val } : r)),
                        );
                      }}
                      className="w-full h-8 text-xs rounded-md border border-border bg-background px-2 font-medium"
                    >
                      {categoriesForDirection(splittingItem.direction).map((cat) => (
                        <option key={cat.code} value={cat.code}>
                          {categoryLabel(cat)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="w-32">
                    <label className="text-[10px] uppercase font-bold text-muted-foreground tracking-wider mb-1 block">
                      Amount ({splittingItem.currency || tenantCurrency})
                    </label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      placeholder="0.00"
                      value={row.amountStr}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSplitRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, amountStr: val } : r)),
                        );
                      }}
                      className="h-8 text-xs font-mono font-bold"
                    />
                  </div>

                  <div className="flex-1 min-w-[140px]">
                    <label className="text-[10px] uppercase font-bold text-muted-foreground tracking-wider mb-1 block">
                      Memo / Note (Optional)
                    </label>
                    <Input
                      type="text"
                      placeholder="e.g. Office Equipment"
                      value={row.memo}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSplitRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, memo: val } : r)),
                        );
                      }}
                      className="h-8 text-xs"
                    />
                  </div>

                  <div className="pt-5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (splitRows.length > 2) {
                          setSplitRows((prev) => prev.filter((_, i) => i !== idx));
                        }
                      }}
                      disabled={splitRows.length <= 2 || resolveMutation.isPending}
                      aria-label="Remove split line"
                      className="min-h-11 min-w-11 p-0 text-muted-foreground hover:text-destructive cursor-pointer disabled:opacity-30"
                      title={
                        splitRows.length <= 2
                          ? 'Minimum 2 split lines required'
                          : 'Remove split line'
                      }
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSplitRows((prev) => [
                    ...prev,
                    {
                      accountCode:
                        categoriesForDirection(splittingItem.direction)[0]?.code || '3020',
                      amountStr: '',
                      memo: '',
                    },
                  ]);
                }}
                disabled={splitRows.length >= 10 || resolveMutation.isPending}
                className="text-xs h-8 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Split Line
              </Button>

              {/* Balance Verification Indicator */}
              <div className="flex items-center gap-2">
                {(() => {
                  const totalCents = Math.round(splittingItem.amount * 100);
                  const allocatedCents = splitRows.reduce((sum, r) => {
                    const parsed = parseFloat(r.amountStr);
                    return sum + (isNaN(parsed) ? 0 : Math.round(parsed * 100));
                  }, 0);
                  const remainingCents = totalCents - allocatedCents;

                  if (remainingCents === 0 && splitRows.every((r) => parseFloat(r.amountStr) > 0)) {
                    return (
                      <Badge className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-xs py-1 px-2.5 flex items-center gap-1.5 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Balanced (100% matched)
                      </Badge>
                    );
                  }

                  if (remainingCents > 0) {
                    return (
                      <Badge
                        variant="outline"
                        className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 text-xs py-1 px-2.5 flex items-center gap-1.5 font-medium"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Remaining:{' '}
                        {formatCurrency(
                          remainingCents / 100,
                          splittingItem.currency || tenantCurrency,
                        )}
                      </Badge>
                    );
                  }

                  return (
                    <Badge
                      variant="outline"
                      className="bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30 text-xs py-1 px-2.5 flex items-center gap-1.5 font-medium"
                    >
                      <AlertCircle className="w-3.5 h-3.5" />
                      Over by:{' '}
                      {formatCurrency(
                        Math.abs(remainingCents) / 100,
                        splittingItem.currency || tenantCurrency,
                      )}
                    </Badge>
                  );
                })()}
              </div>
            </div>

            {splitError && (
              <p role="alert" className="mt-3 text-xs font-medium text-destructive">
                {splitError}
              </p>
            )}

            {/* Modal Actions */}
            <div className="mt-6 pt-4 border-t border-border flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSplittingItem(null)}
                disabled={resolveMutation.isPending}
                className="text-xs h-8 cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  if (blockIfStale()) return;
                  const totalCents = Math.round(splittingItem.amount * 100);
                  const allocatedCents = splitRows.reduce((sum, r) => {
                    const parsed = parseFloat(r.amountStr);
                    return sum + (isNaN(parsed) ? 0 : Math.round(parsed * 100));
                  }, 0);
                  if (allocatedCents !== totalCents) {
                    setSplitError('Parts must equal the total. Check the amounts.');
                    return;
                  }
                  resolveMutation.mutate({
                    id: splittingItem.id,
                    splits: splitRows.map((r) => ({
                      accountCode: r.accountCode,
                      amountCents: Math.round(parseFloat(r.amountStr) * 100),
                      memo: r.memo.trim() || undefined,
                    })),
                  });
                  setSplittingItem(null);
                }}
                disabled={
                  resolveMutation.isPending ||
                  staleData ||
                  splitRows.length < 2 ||
                  splitRows.some((r) => !parseFloat(r.amountStr) || parseFloat(r.amountStr) <= 0) ||
                  splitRows.reduce(
                    (sum, r) => sum + Math.round((parseFloat(r.amountStr) || 0) * 100),
                    0,
                  ) !== Math.round(splittingItem.amount * 100)
                }
                className="text-xs h-8 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer shadow-sm disabled:opacity-50"
              >
                {resolveMutation.isPending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                    Saving…
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5 mr-1.5" />
                    Save split ({splitRows.length} parts)
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
