'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  UploadCloud,
  Building2,
  CheckCircle2,
  Clock,
  MoreVertical,
  Loader2,
  AlertCircle,
  Plus,
  FileText,
  ArrowRight,
  RefreshCw,
  Landmark,
  Sparkles,
  ShieldCheck,
  Check,
  CreditCard,
  Wallet,
  FileCheck2,
  RotateCcw,
  ExternalLink,
  HelpCircle,
  FileDown,
  X,
  CheckCircle,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';
import { skippedRowReasonText, translateError } from '@/lib/friendly-error';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiClient } from '@/lib/api-client';
import { ConfirmModal } from '@/components/shared/confirm-modal';
import { refreshJobCenter } from '@/components/shared/job-center';
import { isAlreadyUploadedMessage, monotonicPercent } from '@/lib/job-center';
import { formatCurrency, formatIsoDate } from '@/lib/formatters';
import { BATCH_QUEUE_STORAGE_KEY, pruneFinishedQueue } from '@/lib/heavy-e2e';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';
import {
  formatProgressDetail,
  isRetryableUploadError,
  plainUploadError,
  type UploadProgressFields,
} from '@/lib/upload-progress';

import {
  useBankAccountsQuery,
  useBankStatementsQuery,
  useFreePlanUsageQuery,
  useSmartInvalidate,
  type BankAccount,
  type BankStatementRecord,
} from '@/hooks/use-dashboard-queries';

interface LedgerAccount {
  id: string;
  accountCode: string;
  name: string;
  classification: string;
  subClassification: string;
}

interface UploadResult {
  alreadyUploaded?: boolean;
  transactionCount?: number;
  proposalsCount?: number;
  exceptionsCount?: number;
  statement: {
    id: string;
    fileName: string;
    fileSha256: string;
    status: string;
    createdAt: string;
  };
  transactions?: Array<{
    id: string;
    transactionDate: string;
    amountCents: string | number;
    rawDescription: string;
    status: string;
  }>;
  proposals?: Array<{
    id: string;
    proposalType: string;
    confidenceScore: number;
    status: string;
  }>;
  exceptions?: Array<{
    id: string;
    exceptionType: string;
    severity: string;
    reason: string;
  }>;
}

interface BatchQueueItem {
  id: string;
  file?: File;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status:
    | 'QUEUED'
    | 'UPLOADING'
    | 'EXTRACTING'
    | 'VALIDATING'
    | 'CATEGORIZING'
    | 'RECONCILING'
    | 'COMPLETED'
    | 'FAILED';
  stageName: string;
  progress: number;
  step: number;
  jobId?: string;
  statementId?: string;
  transactionsCount?: number;
  progressDetail?: string;
  errorMessage?: string;
  result?: UploadResult | null;
  startedAt: number;
  completedAt?: number;
  /** Loaded from storage on a later visit: its review count may be stale. */
  restoredFromStorage?: boolean;
  /** Duplicate upload: calm already-uploaded card, never Failed. */
  alreadyUploaded?: boolean;
  /** User stopped it: calm Stopped card, never false Failed. */
  stopped?: boolean;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
const activePollingJobIds = new Set<string>();

export default function BankingPage() {
  const isMountedRef = React.useRef(true);
  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const {
    data: accounts = [],
    isLoading: isLoadingAccounts,
    refetch: refetchAccounts,
  } = useBankAccountsQuery();
  const [selectedAccountId, setSelectedAccountId] = React.useState<string>('');

  // Statements History Cached Query
  const {
    data: statements = [],
    isLoading: isLoadingStatements,
    refetch: refetchStatements,
  } = useBankStatementsQuery();
  const { data: freeUsage } = useFreePlanUsageQuery();
  const { invalidateBanking } = useSmartInvalidate();
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<
    | { kind: 'statement'; id: string; label: string }
    | { kind: 'account'; id: string; label: string }
    | null
  >(null);
  const [isDeleting, setIsDeleting] = React.useState(false);

  // Account Creation Form State
  const [isAddingAccount, setIsAddingAccount] = React.useState(false);
  const [isSubmittingAccount, setIsSubmittingAccount] = React.useState(false);
  const [newAccountName, setNewAccountName] = React.useState('');
  const [newInstitution, setNewInstitution] = React.useState('');
  const [newAccountType, setNewAccountType] = React.useState<
    'CHECKING' | 'SAVINGS' | 'CREDIT_CARD'
  >('CHECKING');
  const tenantCurrency = useTenantCurrency();
  const [newLast4, setNewLast4] = React.useState('');
  const [newCurrency, setNewCurrency] = React.useState('MYR');

  React.useEffect(() => {
    if (tenantCurrency) {
      setNewCurrency(tenantCurrency);
    }
  }, [tenantCurrency]);

  // Manual Bank Selection for Upload
  const [manualBankName, setManualBankName] = React.useState('');
  const [manualAccountType, setManualAccountType] = React.useState<
    'CHECKING' | 'SAVINGS' | 'CREDIT_CARD'
  >('CHECKING');
  const [manualLast4, setManualLast4] = React.useState('');

  // Multi-File Batch Upload Queue State
  const [isDragging, setIsDragging] = React.useState(false);
  // First render matches the server (empty); the saved queue is
  // restored after mount, so there is no hydration mismatch.
  const [batchQueue, setBatchQueue] = React.useState<BatchQueueItem[]>([]);
  const [queueRestored, setQueueRestored] = React.useState(false);
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(BATCH_QUEUE_STORAGE_KEY);
      if (raw) {
        const parsed: BatchQueueItem[] = JSON.parse(raw);
        // Finished cards never restore — stale list auto-clears on load.
        setBatchQueue(
          pruneFinishedQueue(parsed.map((item) => ({ ...item, restoredFromStorage: true }))),
        );
      }
    } catch {
      // ignore
    }
    setQueueRestored(true);
  }, []);
  const inFlightIdsRef = React.useRef<Set<string>>(new Set());
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Persist batch queue state across page navigation and refreshes
  React.useEffect(() => {
    if (typeof window === 'undefined' || !queueRestored) return;
    try {
      const serializable = batchQueue.map(({ file, ...rest }) => rest);
      localStorage.setItem(BATCH_QUEUE_STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // ignore
    }
  }, [batchQueue, queueRestored]);

  // Always refresh statement history immediately whenever user navigates to the banking screen
  React.useEffect(() => {
    refetchStatements();
  }, [refetchStatements]);

  // Auto-refresh statement history after queue items finish, so the new
  // statement appears without pressing Refresh. A short delayed refetch
  // covers the record becoming visible just after completion.
  const finishedQueueCount = batchQueue.filter(
    (i) => i.status === 'COMPLETED' || i.status === 'FAILED',
  ).length;
  const prevFinishedQueueCountRef = React.useRef(finishedQueueCount);
  React.useEffect(() => {
    if (finishedQueueCount > prevFinishedQueueCountRef.current) {
      refetchStatements();
      const timer = setTimeout(() => refetchStatements(), 3000);
      prevFinishedQueueCountRef.current = finishedQueueCount;
      return () => clearTimeout(timer);
    }
    prevFinishedQueueCountRef.current = finishedQueueCount;
  }, [finishedQueueCount, refetchStatements]);

  const loadAccounts = React.useCallback(async () => {
    await refetchAccounts();
  }, [refetchAccounts]);

  const loadStatements = React.useCallback(async () => {
    await refetchStatements();
  }, [refetchStatements]);

  type StatementSortColumn =
    'filename' | 'account' | 'period' | 'moneyOut' | 'moneyIn' | 'status' | 'uploaded';

  const [statementSort, setStatementSort] = React.useState<{
    column: StatementSortColumn | null;
    direction: 'asc' | 'desc';
  }>({ column: null, direction: 'asc' });

  const [statementPage, setStatementPage] = React.useState(1);
  const statementPageSize = 50;

  const toggleStatementSort = (col: StatementSortColumn) => {
    setStatementSort((prev) => {
      if (prev.column === col) {
        if (prev.direction === 'asc') return { column: col, direction: 'desc' };
        return { column: null, direction: 'asc' };
      }
      return { column: col, direction: 'asc' };
    });
  };

  const renderStatementSortIcon = (col: StatementSortColumn) => {
    if (statementSort.column !== col) {
      return (
        <ArrowUpDown className="w-3 h-3 ml-1 opacity-40 group-hover:opacity-100 transition-opacity shrink-0 inline" />
      );
    }
    return statementSort.direction === 'asc' ? (
      <ArrowUp className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    ) : (
      <ArrowDown className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    );
  };

  const sortedStatements = React.useMemo(() => {
    const list = [...statements];
    if (!statementSort.column) return list;
    return list.sort((a, b) => {
      let cmp = 0;
      switch (statementSort.column) {
        case 'filename':
          cmp = (a.fileName || '').localeCompare(b.fileName || '');
          break;
        case 'account': {
          const accA =
            accounts.find((x) => x.id === a.bankAccountId)?.institutionName || a.bankDetected || '';
          const accB =
            accounts.find((x) => x.id === b.bankAccountId)?.institutionName || b.bankDetected || '';
          cmp = accA.localeCompare(accB);
          break;
        }
        case 'period':
          cmp =
            new Date(a.statementStartDate || '').getTime() -
            new Date(b.statementStartDate || '').getTime();
          break;
        case 'moneyOut':
          cmp = Number(a.totalDebitsCents || 0) - Number(b.totalDebitsCents || 0);
          break;
        case 'moneyIn':
          cmp = Number(a.totalCreditsCents || 0) - Number(b.totalCreditsCents || 0);
          break;
        case 'status':
          cmp = (a.status || '').localeCompare(b.status || '');
          break;
        case 'uploaded':
          cmp = new Date(a.createdAt || '').getTime() - new Date(b.createdAt || '').getTime();
          break;
      }
      return statementSort.direction === 'asc' ? cmp : -cmp;
    });
  }, [statements, statementSort, accounts]);

  React.useEffect(() => {
    setStatementPage(1);
  }, [statementSort, statements.length]);

  const totalStatementPages = Math.max(1, Math.ceil(sortedStatements.length / statementPageSize));
  const paginatedStatements = React.useMemo(() => {
    const start = (statementPage - 1) * statementPageSize;
    return sortedStatements.slice(start, start + statementPageSize);
  }, [sortedStatements, statementPage, statementPageSize]);

  const pollStatementJob = React.useCallback(
    async (jobId: string, item: BatchQueueItem) => {
      if (activePollingJobIds.has(item.id)) return;
      activePollingJobIds.add(item.id);

      const updateItem = (updater: Partial<BatchQueueItem>) => {
        if (!isMountedRef.current) return;
        setBatchQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  ...updater,
                  // Percent the user sees never goes backwards.
                  progress:
                    monotonicPercent(q.progress, updater.progress ?? q.progress) ?? q.progress,
                }
              : q,
          ),
        );
      };
      let attempts = 0;
      let completed = false;
      while (attempts < 200 && !completed && isMountedRef.current) {
        attempts++;
        try {
          const statusRes = await apiClient.get<{
            data: {
              id: string;
              state: string;
              result: UploadResult | null;
              failedReason?: string;
              progress?: UploadProgressFields | number;
            };
          }>(`/banking/statements/jobs/${jobId}`, {
            silent: true,
          });
          const { state, result, failedReason, progress } = statusRes.data;
          if (progress && typeof progress === 'object') {
            const progressDetail = formatProgressDetail(progress);
            const pagePercent =
              progress.totalPages && progress.pagesDone
                ? Math.round((progress.pagesDone / progress.totalPages) * 100)
                : undefined;
            const percent = progress.percent ?? pagePercent;
            if (progress.stage === 'DOWNLOADING' || progress.stage === 'EXTRACTING') {
              updateItem({
                status: 'EXTRACTING',
                stageName: 'Reading your statement…',
                step: 1,
                progress: percent || 35,
                progressDetail,
              });
            } else if (progress.stage === 'VALIDATING') {
              updateItem({
                status: 'VALIDATING',
                stageName: 'Checking the numbers add up…',
                step: 2,
                progress: percent || 55,
                progressDetail,
              });
            } else if (
              progress.stage === 'CATEGORIZING' ||
              progress.stage === 'AI_BATCH_START' ||
              progress.stage === 'AI_BATCH_COMPLETE'
            ) {
              updateItem({
                status: 'CATEGORIZING',
                stageName: 'Sorting rows and suggesting categories…',
                step: 3,
                progress: percent || 75,
                progressDetail,
              });
            } else if (
              progress.stage === 'RECONCILING' ||
              progress.stage === 'BATCH_DB_PERSISTED'
            ) {
              updateItem({
                status: 'RECONCILING',
                stageName: 'Almost done — saving your rows…',
                step: 4,
                progress: percent || 95,
                progressDetail,
              });
            } else if (progressDetail || percent) {
              updateItem({ progress: percent || item.progress, progressDetail });
            }
          }
          if (state === 'completed' && result?.statement?.status === 'NEEDS_REVIEW') {
            // Round 3: zero rows added is not Done. Failed card
            // with the honest delete/choose/upload path.
            const needsAccount =
              'This statement needs a bank account, and no rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.';
            updateItem({
              status: 'FAILED',
              stageName: 'Failed',
              progress: 100,
              errorMessage: needsAccount,
            });
            invalidateBanking();
            refetchStatements();
            toast.error(needsAccount, {
              id: `job-statement:${jobId}`,
              duration: 8000,
              action: {
                label: 'Open it',
                onClick: () =>
                  document
                    .getElementById('bank-files')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
              },
            });
            refreshJobCenter();
            completed = true;
            break;
          } else if (state === 'completed' && result) {
            // Duplicate race: calm already-uploaded, never Failed.
            const alreadyUploaded =
              result.alreadyUploaded === true || result.statement?.status === 'ALREADY_UPLOADED';
            const uploadStatus = alreadyUploaded
              ? 'Already uploaded'
              : result.statement?.status === 'RECONCILED'
                ? 'Reconciled'
                : 'Ready to review';
            updateItem({
              status: 'COMPLETED',
              stageName: uploadStatus,
              progress: 100,
              step: 4,
              alreadyUploaded,
              statementId: result.statement?.id || undefined,
              transactionsCount: result.transactionCount ?? result.transactions?.length ?? 0,
              result,
              completedAt: Date.now(),
            });
            invalidateBanking();
            refetchStatements();
            if (alreadyUploaded) {
              toast.info('Already uploaded — no rows were doubled. Open the first copy.', {
                id: `job-statement:${jobId}`,
                duration: 8000,
                action: {
                  label: 'Open it',
                  onClick: () =>
                    document
                      .getElementById('bank-files')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
                },
              });
            } else {
              // Same toast id as the bell: done shows once only.
              toast.success(`Statement "${item.fileName}" ${uploadStatus.toLowerCase()}.`, {
                id: `job-statement:${jobId}`,
                duration: 8000,
              });
            }
            refreshJobCenter();
            completed = true;
            break;
          } else if (state === 'failed' && isAlreadyUploadedMessage(failedReason || '')) {
            // Older server shape: still calm, never false Failed.
            updateItem({
              status: 'COMPLETED',
              stageName: 'Already uploaded',
              progress: 100,
              step: 4,
              alreadyUploaded: true,
              completedAt: Date.now(),
            });
            invalidateBanking();
            refetchStatements();
            toast.info('Already uploaded — no rows were doubled. Open the first copy.', {
              id: `job-statement:${jobId}`,
              duration: 8000,
              action: {
                label: 'Open it',
                onClick: () =>
                  document
                    .getElementById('bank-files')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
              },
            });
            refreshJobCenter();
            completed = true;
            break;
          } else if (state === 'failed') {
            const stopped = /stopped by you/i.test(failedReason || '');
            updateItem({
              status: 'FAILED',
              stageName: stopped ? 'Stopped' : 'Failed',
              stopped,
              progress: 100,
              errorMessage: plainUploadError(failedReason || 'Processing failed'),
            });
            invalidateBanking();
            refetchStatements();
            // Reviewer round 2: emit the failure here too, under
            // the SAME job-statement:<id> toast id as the bell. Sonner
            // dedupes by id, so it still shows once — but if the
            // bell's first load missed the change, the failure is
            // never hidden. Stopped stays calm, not red.
            // Round 3 LOW: this toast shares the bell's job-statement:<id>
            // id, so it must carry the same Retry action — the
            // second emitter must not replace and lose it.
            const retryAction =
              stopped || isRetryableUploadError(failedReason || '')
                ? {
                    label: 'Retry',
                    onClick: () => {
                      void apiClient
                        .post(`/jobs/statement/${encodeURIComponent(jobId)}/retry`, {})
                        .then(() => {
                          toast.info('Trying again in the background.', {
                            id: `job-statement:${jobId}`,
                          });
                          refreshJobCenter();
                        })
                        .catch((retryErr: unknown) =>
                          showFriendlyError(retryErr, { fallbackTitle: 'Could not retry' }),
                        );
                    },
                  }
                : undefined;
            if (stopped) {
              toast.info(plainUploadError(failedReason || 'Stopped.'), {
                id: `job-statement:${jobId}`,
                duration: 8000,
                action: retryAction,
              });
            } else {
              toast.error(plainUploadError(failedReason || 'Processing failed'), {
                id: `job-statement:${jobId}`,
                duration: 8000,
                action: retryAction,
              });
            }
            refreshJobCenter();
            completed = true;
            break;
          } else if (state === 'active' && !(progress && typeof progress === 'object')) {
            updateItem({ status: 'VALIDATING', stageName: 'Processing statement…', step: 2 });
          } else if (state === 'not_found') {
            updateItem({
              status: 'FAILED',
              stageName: 'Status unavailable',
              progress: 100,
              errorMessage: 'Check Imported Statements before uploading this file again.',
            });
            invalidateBanking();
            refetchStatements();
            completed = true;
            break;
          }
        } catch (pollErr: any) {
          if (!isMountedRef.current) break;
          const is429 =
            pollErr?.status === 429 ||
            pollErr?.statusCode === 429 ||
            `${pollErr?.message || ''}`.includes('Too Many');
          if (is429) {
            console.warn('Rate limited on statement job polling; backing off 6s...');
            await new Promise((resolve) => setTimeout(resolve, 6000));
            continue;
          }
          console.warn('Queue item poll retry:', pollErr);
        }
        if (!isMountedRef.current) break;
        if (attempts === 120) {
          updateItem({
            stageName:
              'Still processing — you can leave this page and check Your bank files later.',
          });
        }
        // Fast checks first (~5 min), then slow checks so the card never
        // silently freezes on a long statement.
        await new Promise((resolve) => setTimeout(resolve, attempts < 120 ? 2500 : 15000));
      }
      if (!completed && isMountedRef.current) {
        updateItem({
          stageName: 'Still processing — you can leave this page and check Your bank files later.',
        });
        refetchStatements();
      }
      activePollingJobIds.delete(item.id);
      inFlightIdsRef.current.delete(item.id);
    },
    [invalidateBanking, refetchStatements],
  );

  // Individual Queue Item Worker (Unified Object Storage & Background Queue)
  const processQueueItem = React.useCallback(
    async (item: BatchQueueItem) => {
      if (inFlightIdsRef.current.has(item.id)) return;
      inFlightIdsRef.current.add(item.id);

      const targetAccountId = selectedAccountId || undefined;

      const updateItem = (updater: Partial<BatchQueueItem>) => {
        setBatchQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  ...updater,
                  progress:
                    monotonicPercent(q.progress, updater.progress ?? q.progress) ?? q.progress,
                }
              : q,
          ),
        );
      };

      try {
        updateItem({
          status: 'UPLOADING',
          stageName: 'Uploading statement...',
          progress: 15,
          step: 1,
        });

        if (!item.file) {
          throw new Error(
            'File object is no longer available in memory. Please select the file again.',
          );
        }

        let mimeType: 'text/csv' | 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' =
          'text/csv';

        const lowerName = item.fileName.toLowerCase();
        if (lowerName.endsWith('.pdf') || item.mimeType.includes('pdf')) {
          mimeType = 'application/pdf';
        } else if (lowerName.endsWith('.png') || item.mimeType.includes('png')) {
          mimeType = 'image/png';
        } else if (lowerName.endsWith('.webp') || item.mimeType.includes('webp')) {
          mimeType = 'image/webp';
        } else if (
          lowerName.endsWith('.jpg') ||
          lowerName.endsWith('.jpeg') ||
          item.mimeType.includes('jpeg') ||
          item.mimeType.includes('jpg')
        ) {
          mimeType = 'image/jpeg';
        }

        // 1. Request presigned upload URL from backend (S3 in production, Local Storage in development)
        const presignedRes = await apiClient.post<{ data: { url: string; objectKey: string } }>(
          '/banking/statements/presigned-url',
          {
            fileName: item.fileName,
            mimeType,
            fileSize: item.file.size,
          },
        );
        const { url, objectKey } = presignedRes.data;

        updateItem({ progress: 30 });

        // Upload using the URL as signed by the storage service.
        const uploadRes = await fetch(url, {
          method: 'PUT',
          body: item.file,
          headers: { 'Content-Type': mimeType },
        });

        if (!uploadRes.ok) {
          throw new Error(`Object storage upload failed with status ${uploadRes.status}`);
        }

        updateItem({
          status: 'EXTRACTING',
          stageName: 'Reading document layout & tables...',
          progress: 45,
          step: 2,
        });

        // 3. Queue background parsing & reconciliation.
        // Send the file hash so the server can say "already uploaded"
        // immediately instead of after processing.
        let fileSha256: string | undefined;
        try {
          const digest = await crypto.subtle.digest('SHA-256', await item.file.arrayBuffer());
          fileSha256 = Array.from(new Uint8Array(digest))
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
        } catch {
          fileSha256 = undefined;
        }
        const payload: any = {
          fileName: item.fileName,
          mimeType,
          objectKey,
          ...(fileSha256 ? { fileSha256 } : {}),
        };
        if (targetAccountId && targetAccountId !== 'NEW_MANUAL') {
          payload.bankAccountId = targetAccountId;
        } else if (targetAccountId === 'NEW_MANUAL') {
          payload.manualBankName = manualBankName.trim();
          payload.manualAccountType = manualAccountType;
          payload.manualAccountNumberLast4 = manualLast4.trim();
        }

        const queueRes = await apiClient.post<{ data: { jobId: string; status: string } }>(
          '/banking/statements/queue-upload',
          payload,
        );

        const jobId = queueRes.data.jobId;
        updateItem({ jobId });
        // Background job: user can leave; bell keeps true status.
        toast.info('Reading your file in the background. You can keep working.', {
          id: `upload-started-${jobId}`,
          duration: 6000,
        });
        refreshJobCenter();

        await pollStatementJob(jobId, { ...item, jobId });
      } catch (err: unknown) {
        // Duplicate pre-check (retest): calm already-uploaded card
        // + Open it, never a false Failed card or red toast. No
        // background job was created, so no bell entry either.
        if (isAlreadyUploadedMessage(err)) {
          updateItem({
            status: 'COMPLETED',
            stageName: 'Already uploaded',
            progress: 100,
            alreadyUploaded: true,
            completedAt: Date.now(),
          });
          invalidateBanking();
          refetchStatements();
          toast.info('Already uploaded — no rows were doubled. Open the first copy.', {
            id: `upload-duplicate-${item.id}`,
            duration: 8000,
            action: {
              label: 'Open it',
              onClick: () =>
                document
                  .getElementById('bank-files')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
            },
          });
          return;
        }
        // Empty file slipped past the picker check: blocked
        // friendly, no Failed card, no background job.
        if (/empty/i.test(plainUploadError(err)) && item.file?.size === 0) {
          setBatchQueue((prev) => prev.filter((q) => q.id !== item.id));
          showFriendlyError(new Error('This file is empty'), {
            upload: true,
            onAction: () => fileInputRef.current?.click(),
          });
          return;
        }
        const errorMsg = plainUploadError(err);
        updateItem({
          status: 'FAILED',
          stageName: 'Failed',
          progress: 100,
          errorMessage: errorMsg,
        });
        invalidateBanking();
        const label = translateError(err, undefined, { upload: true }).actionLabel;
        showFriendlyError(err, {
          upload: true,
          onAction: () => {
            if (label === 'Open it') {
              document
                .getElementById('bank-files')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } else if (label === 'Try again' && item.file) {
              // Real retry: put the same file back in the queue.
              setBatchQueue((prev) =>
                prev.map((q) =>
                  q.id === item.id ? { ...q, status: 'QUEUED', progress: 0, errorMessage: '' } : q,
                ),
              );
            } else if (fileInputRef.current) {
              fileInputRef.current.value = '';
              fileInputRef.current.click();
            }
          },
        });
      } finally {
        inFlightIdsRef.current.delete(item.id);
      }
    },
    [
      selectedAccountId,
      manualBankName,
      manualAccountType,
      manualLast4,
      invalidateBanking,
      refetchStatements,
      pollStatementJob,
    ],
  );

  // Resume polling for any in-flight items restored from localStorage
  React.useEffect(() => {
    batchQueue.forEach((item) => {
      const isInFlight =
        item.status === 'UPLOADING' ||
        item.status === 'EXTRACTING' ||
        item.status === 'VALIDATING' ||
        item.status === 'CATEGORIZING' ||
        item.status === 'RECONCILING';

      if (isInFlight) {
        if (
          item.jobId &&
          !inFlightIdsRef.current.has(item.id) &&
          !activePollingJobIds.has(item.id)
        ) {
          inFlightIdsRef.current.add(item.id);
          pollStatementJob(item.jobId, item);
        } else if (!item.jobId && !item.file) {
          // File was lost before being uploaded to S3 / queued
          setBatchQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'FAILED',
                    stageName: 'Interrupted',
                    progress: 100,
                    errorMessage:
                      'Upload interrupted when leaving page. Please re-select the file.',
                  }
                : q,
            ),
          );
        }
      }
    });
  }, [batchQueue, pollStatementJob]);

  // Queue Dispatcher Effect (Sequential Batch Queue Dispatcher, Concurrency = 1)
  React.useEffect(() => {
    const queuedItems = batchQueue.filter((item) => item.status === 'QUEUED');
    const runningCount = batchQueue.filter(
      (item) =>
        item.status === 'UPLOADING' ||
        item.status === 'EXTRACTING' ||
        item.status === 'VALIDATING' ||
        item.status === 'CATEGORIZING' ||
        item.status === 'RECONCILING',
    ).length;

    if (runningCount === 0 && queuedItems.length > 0) {
      const nextItem = queuedItems[0];
      if (nextItem) {
        processQueueItem(nextItem);
      }
    }
  }, [batchQueue, processQueueItem]);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmittingAccount(true);

    try {
      let ledgerRes = await apiClient.get<{ data: LedgerAccount[] }>('/ledger/accounts');
      let ledgerAccounts = ledgerRes.data || [];

      if (ledgerAccounts.length === 0) {
        const seeded = await apiClient.post<{ data: LedgerAccount[] }>(
          '/ledger/accounts/seed-standard',
          {},
        );
        ledgerAccounts = seeded.data || [];
      }

      const cashAccount =
        ledgerAccounts.find(
          (acc) => acc.accountCode === '1010' || acc.subClassification === 'CASH',
        ) || ledgerAccounts[0];

      if (!cashAccount) {
        throw new Error('Unable to locate cash account in .');
      }

      const res = await apiClient.post<{ data: BankAccount }>('/banking/accounts', {
        ledgerAccountId: cashAccount.id,
        accountName: newAccountName.trim(),
        institutionName: newInstitution.trim(),
        accountType: newAccountType,
        currency: newCurrency,
        accountNumberLast4: newLast4.trim(),
      });

      const created = res.data;
      invalidateBanking();
      if (created?.id) {
        setSelectedAccountId(created.id);
      }
      setIsAddingAccount(false);
      toast.success('Account name saved');
    } catch (err) {
      console.error(err);
      showFriendlyError(err, {
        fallbackTitle: 'Could not save bank account',
        onAction: () => void handleCreateAccount(e),
      });
    } finally {
      setIsSubmittingAccount(false);
    }
  };

  const resolveStatementMimeType = (
    file: File,
  ): 'text/csv' | 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' => {
    const name = file.name.toLowerCase();
    if (name.endsWith('.pdf') || file.type.includes('pdf')) return 'application/pdf';
    if (name.endsWith('.png') || file.type.includes('png')) return 'image/png';
    if (name.endsWith('.webp') || file.type.includes('webp')) return 'image/webp';
    if (
      name.endsWith('.jpg') ||
      name.endsWith('.jpeg') ||
      file.type.includes('jpeg') ||
      file.type.includes('jpg')
    ) {
      return 'image/jpeg';
    }
    return 'text/csv';
  };

  const triggerUploadClick = React.useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  }, []);

  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('choose') === '1') {
      triggerUploadClick();
    }
  }, [triggerUploadClick]);

  const handleFilesProcess = (files: FileList | File[]) => {
    const fileList = Array.from(files);
    const validFiles = fileList.filter((f) => {
      const name = f.name.toLowerCase();
      return (
        name.endsWith('.pdf') ||
        name.endsWith('.csv') ||
        name.endsWith('.png') ||
        name.endsWith('.jpg') ||
        name.endsWith('.jpeg') ||
        name.endsWith('.webp') ||
        f.type.includes('pdf') ||
        f.type.includes('csv') ||
        f.type.includes('image')
      );
    });

    if (validFiles.length === 0) {
      showFriendlyError(new Error('Unsupported file type'), {
        upload: true,
        onAction: triggerUploadClick,
      });
      return;
    }
    const nonEmpty = validFiles.filter((f) => f.size > 0);
    if (nonEmpty.length < validFiles.length) {
      showFriendlyError(new Error('This file is empty'), {
        upload: true,
        onAction: triggerUploadClick,
      });
      if (nonEmpty.length === 0) return;
    }

    const uploadable = nonEmpty.filter((file) => {
      const isImage = resolveStatementMimeType(file).startsWith('image/');
      return file.size <= (isImage ? 10 : 25) * 1024 * 1024;
    });
    if (uploadable.length < nonEmpty.length) {
      showFriendlyError(new Error('File too large: limit is 25 MB'), {
        upload: true,
        onAction: triggerUploadClick,
      });
    }
    if (uploadable.length === 0) return;

    const newItems: BatchQueueItem[] = uploadable.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      file,
      fileName: file.name,
      fileSize: file.size,
      mimeType: resolveStatementMimeType(file),
      status: 'QUEUED',
      stageName: 'Queued in batch...',
      progress: 0,
      step: 1,
      startedAt: Date.now(),
    }));

    setBatchQueue((prev) => [...newItems, ...prev]);
    toast.info(
      `Added ${uploadable.length} statement${uploadable.length > 1 ? 's' : ''} to upload queue`,
    );
  };

  const [sampleLoading, setSampleLoading] = React.useState(false);
  const handleTrySample = React.useCallback(async () => {
    setSampleLoading(true);
    try {
      const res = await fetch('/sample-statement.csv');
      if (!res.ok) throw new Error('Sample file not found');
      const blob = await res.blob();
      const file = new File([blob], 'SAMPLE-statement.csv', { type: 'text/csv' });
      toast.info('SAMPLE data: 6 example rows will be added so you can try review.');
      handleFilesProcess([file]);
    } catch {
      showFriendlyError(new Error('sample'), {
        fallbackTitle: 'Could not load the sample',
        onAction: triggerUploadClick,
      });
    } finally {
      setSampleLoading(false);
    }
    // handleFilesProcess is stable enough for this one-click sample path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sampleAutoRan = React.useRef(false);
  React.useEffect(() => {
    if (sampleAutoRan.current) return;
    if (
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('sample') === '1'
    ) {
      sampleAutoRan.current = true;
      void handleTrySample();
    }
  }, [handleTrySample]);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFilesProcess(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFilesProcess(e.dataTransfer.files);
    }
  };

  const handleClearCompleted = () => {
    setBatchQueue((prev) => prev.filter((item) => item.status !== 'COMPLETED'));
  };

  const handleRemoveQueueItem = (id: string) => {
    const item = batchQueue.find((q) => q.id === id);
    const running = item && item.status !== 'COMPLETED' && item.status !== 'FAILED' && item.jobId;
    inFlightIdsRef.current.delete(id);
    setBatchQueue((prev) => prev.filter((q) => q.id !== id));
    if (running) {
      // Real cancel on the server, not just removing the card.
      // Worker stops at next safe point; saved rows are kept.
      void apiClient
        .post<{ data: { message: string } }>(
          `/jobs/statement/${encodeURIComponent(item.jobId!)}/cancel`,
          {},
        )
        .then((res) => {
          toast.info('Stopping at the next safe point. Saved rows are kept.', {
            id: `upload-cancel-${item.jobId}`,
          });
          refreshJobCenter();
        })
        .catch((err: unknown) => {
          showFriendlyError(err, { fallbackTitle: 'Could not stop this file' });
        });
    }
  };

  const handleRetryStatement = async (statementId: string) => {
    setRetryingId(statementId);
    try {
      await apiClient.post(`/banking/statements/${statementId}/retry`, {});
      toast.success('Statement re-queued for processing');
      invalidateBanking();
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not retry this file',
        onAction: () => void handleRetryStatement(statementId),
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      if (deleteTarget.kind === 'statement') {
        await apiClient.delete(`/banking/statements/${deleteTarget.id}`);
        setBatchQueue((prev) =>
          prev.filter(
            (item) =>
              item.statementId !== deleteTarget.id &&
              item.result?.statement?.id !== deleteTarget.id,
          ),
        );
        toast.success('Statement deleted. Its unapproved rows are gone.');
      } else {
        await apiClient.delete(`/banking/accounts/${deleteTarget.id}`);
        if (selectedAccountId === deleteTarget.id) setSelectedAccountId('');
        toast.success('Bank account deleted.');
      }
      setDeleteTarget(null);
      invalidateBanking();
      await Promise.all([refetchStatements(), refetchAccounts()]);
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not delete',
        onAction: () => void handleDeleteConfirmed(),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto w-full pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-3xl font-bold tracking-tight">1 · Upload bank file</h1>
            <Badge
              variant="secondary"
              className="gap-1 px-2.5 py-0.5 font-medium text-xs bg-primary/10 text-primary border-primary/20"
            >
              <Landmark className="w-3 h-3 text-primary" />
              {accounts.length} account{accounts.length === 1 ? '' : 's'} saved
            </Badge>
          </div>
          <p className="text-muted-foreground text-sm mt-1">
            Upload a statement first — adding an account name is optional and can be done below.
          </p>
          {freeUsage && (
            <p className="text-sm font-medium text-primary mt-2">
              {freeUsage.remaining} free statement{freeUsage.remaining === 1 ? '' : 's'} left this
              month · up to {freeUsage.maxPagesPerStatement} pages each · sample is free
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              loadAccounts();
              loadStatements();
            }}
            disabled={isLoadingAccounts || isLoadingStatements}
            className="h-9"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 mr-2 ${
                isLoadingAccounts || isLoadingStatements ? 'animate-spin' : ''
              }`}
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* Main Grid: Connected Accounts vs. Statement Uploader */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-12">
        {/* Left Column (5 cols): Connected Bank Accounts */}
        <div className="order-2 lg:order-1 lg:col-span-5 flex flex-col gap-4">
          <Card className="border-border/70 shadow-sm flex-1">
            <CardHeader className="pb-3 border-b border-border/40">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base font-semibold">Your bank accounts</CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    Pick which account your uploads belong to. Optional — we can find it from the
                    statement.
                  </CardDescription>
                </div>
                <Badge
                  variant="outline"
                  className="text-xs font-mono text-muted-foreground px-2 py-0.5"
                >
                  {accounts.length} {accounts.length === 1 ? 'Account' : 'Accounts'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              {isLoadingAccounts ? (
                <div className="py-12 flex flex-col items-center justify-center text-muted-foreground gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  <span className="text-xs">Loading accounts...</span>
                </div>
              ) : (
                <>
                  {/* Option 1: AI Auto-Detect */}
                  <div
                    onClick={() => setSelectedAccountId('')}
                    className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3.5 ${
                      !selectedAccountId || selectedAccountId === 'NEW_MANUAL'
                        ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/30'
                        : 'border-border/60 hover:border-border hover:bg-muted/30'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 mt-0.5">
                      <Sparkles className="w-4 h-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-foreground">
                          Find from statement
                        </span>
                        {!selectedAccountId && (
                          <Badge
                            variant="secondary"
                            className="text-xs bg-primary/15 text-primary border-primary/20 font-semibold px-2 py-0.5"
                          >
                            Active
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        AI reads the bank name, currency, and account number automatically.
                      </p>
                    </div>
                  </div>

                  {/* List of Your bank accounts */}
                  {accounts.map((acc) => {
                    const balanceNum = Number(acc.currentBalanceCents || 0) / 100;
                    const isSelected = selectedAccountId === acc.id;

                    return (
                      <div
                        key={acc.id}
                        onClick={() => setSelectedAccountId(acc.id)}
                        className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3.5 ${
                          isSelected
                            ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/30'
                            : 'border-border/60 hover:border-border hover:bg-muted/30'
                        }`}
                      >
                        <div className="w-9 h-9 rounded-lg bg-muted border border-border/50 flex items-center justify-center shrink-0 mt-0.5">
                          {acc.accountType === 'CREDIT_CARD' ? (
                            <CreditCard className="w-4 h-4 text-muted-foreground" />
                          ) : (
                            <Landmark className="w-4 h-4 text-muted-foreground" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sm truncate text-foreground">
                              {acc.accountName}
                            </span>
                            {isSelected && (
                              <Badge
                                variant="secondary"
                                className="text-xs bg-primary/15 text-primary border-primary/20 font-semibold px-2 py-0.5"
                              >
                                Selected
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center justify-between mt-1 text-xs">
                            <span className="text-muted-foreground truncate">
                              {acc.institutionName} •••• {acc.accountNumberLast4}
                            </span>
                            <span className="font-mono font-medium text-foreground">
                              {formatCurrency(balanceNum, acc.currency)}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {acc.balanceSource === 'STATEMENT'
                              ? 'Closing balance from latest statement'
                              : acc.balanceSource === 'APPROVED'
                                ? 'Approved in books so far'
                                : 'No statement rows yet'}
                            {acc.statementNetCents !== undefined &&
                              ` · Statement net ${formatCurrency(Number(acc.statementNetCents) / 100, acc.currency)}`}
                            {acc.approvedNetCents !== undefined &&
                              ` · Approved ${formatCurrency(Number(acc.approvedNetCents) / 100, acc.currency)}`}
                            {acc.waitingCount !== undefined &&
                              acc.waitingCount > 0 &&
                              ` · ${acc.waitingCount.toLocaleString()} waiting your OK`}
                          </p>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="mt-1 min-h-11 px-2 text-xs text-destructive hover:bg-destructive/10"
                            aria-label={`Delete bank account ${acc.accountName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteTarget({
                                kind: 'account',
                                id: acc.id,
                                label: acc.accountName,
                              });
                            }}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete account
                          </Button>
                        </div>
                      </div>
                    );
                  })}

                  {/* Option 3: Manual Entry Override */}
                  <div
                    onClick={() =>
                      setSelectedAccountId(selectedAccountId === 'NEW_MANUAL' ? '' : 'NEW_MANUAL')
                    }
                    className={`p-3 rounded-lg border transition-all cursor-pointer flex items-center justify-between text-xs ${
                      selectedAccountId === 'NEW_MANUAL'
                        ? 'border-primary/40 bg-primary/5 font-medium'
                        : 'border-dashed border-border/70 hover:bg-muted/30 text-muted-foreground'
                    }`}
                  >
                    <span>Need to enter bank name manually for this upload?</span>
                    <span className="text-primary hover:underline font-medium">
                      {selectedAccountId === 'NEW_MANUAL' ? 'Hide Details' : 'Manual Entry →'}
                    </span>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column (7 cols): Modern Statement Uploader & Stepper */}
        <div className="order-1 lg:order-2 lg:col-span-7 flex flex-col gap-4">
          {/* Permanent Upload Dropzone Card */}
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <UploadCloud className="w-4 h-4 text-primary" />
                    Upload Bank Statements
                  </CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    PDF, CSV, PNG, JPG or WebP · up to 25 MB. Big PDF? Up to 2,000 pages is OK.
                  </CardDescription>
                </div>
                <Badge
                  variant="outline"
                  className="text-xs font-mono text-emerald-600 dark:text-emerald-400 border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-semibold"
                >
                  <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                  Stored safely
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              {/* Manual Bank Details Form (Shown if Manual Selected) */}
              {selectedAccountId === 'NEW_MANUAL' && (
                <div className="p-4 bg-muted/40 rounded-xl space-y-3 border border-border/60 text-sm animate-in fade-in duration-200">
                  <div className="font-semibold text-xs uppercase tracking-wider text-muted-foreground">
                    Bank name or account label
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="manualBankName" className="text-xs">
                        Bank Name
                      </Label>
                      <Input
                        id="manualBankName"
                        className="h-8 text-xs"
                        value={manualBankName}
                        onChange={(e) => setManualBankName(e.target.value)}
                        placeholder="e.g. JPMorgan Chase"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="manualAccountType" className="text-xs">
                        Account Type
                      </Label>
                      <select
                        id="manualAccountType"
                        className="flex h-8 w-full rounded-md border border-input bg-background px-2 py-1 text-xs"
                        value={manualAccountType}
                        onChange={(e) => setManualAccountType(e.target.value as any)}
                      >
                        <option value="CHECKING">Checking</option>
                        <option value="SAVINGS">Savings</option>
                        <option value="CREDIT_CARD">Credit Card</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="manualLast4" className="text-xs">
                        Last 4 digits (needed if you save)
                      </Label>
                      <Input
                        id="manualLast4"
                        maxLength={4}
                        className="h-8 text-xs font-mono"
                        value={manualLast4}
                        onChange={(e) => setManualLast4(e.target.value.replace(/\D/g, ''))}
                        placeholder="e.g. 1234"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Hidden File Input with multiple attribute */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.csv,.png,.jpg,.jpeg,.webp,text/csv,application/pdf,image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={handleFileInputChange}
              />

              {/* Upload Dropzone */}
              <div
                className={`border-2 border-dashed rounded-xl p-7 flex flex-col items-center justify-center text-center space-y-3 transition-all cursor-pointer ${
                  isDragging
                    ? 'border-primary bg-primary/10 ring-4 ring-primary/10'
                    : 'hover:bg-muted/40 border-border/80 hover:border-primary/50'
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={triggerUploadClick}
              >
                <div className="w-12 h-12 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shadow-sm">
                  <UploadCloud className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-semibold text-sm text-foreground">
                    Click or drag bank statements & photos here
                  </h3>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    PDF, CSV, PNG, JPG or WebP · up to 25 MB
                  </p>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    Big statement? A PDF up to 2,000 pages works, but it can take a few minutes. A
                    CSV from your bank is much faster.
                  </p>
                </div>

                {/* Compatibility Badges */}
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                  {[
                    'Maybank',
                    'Mercury',
                    'Chase',
                    'Stripe',
                    'Wise',
                    'Standard CSV',
                    'Image & Photos (Vision)',
                    'Multi-File Batch',
                  ].map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center text-xs font-medium px-2.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/50"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-col items-center gap-1.5 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleTrySample}
                  disabled={sampleLoading}
                >
                  {sampleLoading ? (
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  Try a sample statement
                </Button>
                <p className="text-xs text-muted-foreground text-center">
                  Adds 6 clearly labelled SAMPLE rows so you can try the review flow. Do not approve
                  them into real books.
                </p>
              </div>
            </CardContent>
          </Card>

          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsAddingAccount((prev) => !prev)}
              className="h-9"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              {isAddingAccount ? 'Cancel' : 'Add account name (optional)'}
            </Button>
          </div>

          {/* Files being read Card (Rendered whenever batchQueue has items) */}
          {batchQueue.length > 0 && (
            <Card className="border-border/70 shadow-sm animate-in fade-in duration-300">
              <CardHeader className="pb-3 border-b border-border/40">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-primary" />
                    <div>
                      <CardTitle className="text-sm font-semibold">Files being read</CardTitle>
                      <CardDescription className="text-xs">
                        {batchQueue.filter((i) => i.status === 'COMPLETED').length} of{' '}
                        {batchQueue.length} completed
                        {batchQueue.some(
                          (i) => i.status !== 'COMPLETED' && i.status !== 'FAILED',
                        ) && ' • Processing in background'}
                      </CardDescription>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {batchQueue.some((i) => i.status === 'COMPLETED') && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 text-xs text-muted-foreground hover:text-foreground"
                        onClick={handleClearCompleted}
                      >
                        Clear Completed
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-4 space-y-3">
                {batchQueue.map((item) => {
                  const isDone = item.status === 'COMPLETED';
                  const isFail = item.status === 'FAILED';
                  const isRunning = !isDone && !isFail && item.status !== 'QUEUED';
                  const isQueued = item.status === 'QUEUED';

                  return (
                    <div
                      key={item.id}
                      className={`p-3.5 rounded-xl border transition-all ${
                        isDone
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : isFail
                            ? 'border-destructive/30 bg-destructive/5'
                            : isRunning
                              ? 'border-primary/40 bg-primary/5 ring-1 ring-primary/20'
                              : 'border-border/60 bg-muted/20'
                      }`}
                    >
                      {/* Item Top Row */}
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-7 min-h-11 rounded-lg flex items-center justify-center shrink-0 text-xs font-semibold ${
                              isDone
                                ? 'bg-emerald-500 text-white'
                                : isFail
                                  ? 'bg-destructive text-destructive-foreground'
                                  : isRunning
                                    ? 'bg-primary text-primary-foreground'
                                    : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            {isDone ? (
                              <Check className="w-4 h-4" />
                            ) : isFail ? (
                              <AlertCircle className="w-4 h-4" />
                            ) : isRunning ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Clock className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-xs text-foreground font-mono truncate max-w-[200px] sm:max-w-xs">
                                {item.fileName}
                              </span>
                              <span className="text-xs font-mono text-muted-foreground">
                                ({formatFileSize(item.fileSize)})
                              </span>
                            </div>
                            <div className="text-xs text-muted-foreground break-words mt-0.5">
                              {item.stageName}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isQueued && (
                            <Badge
                              variant="outline"
                              className="text-xs bg-muted/60 text-muted-foreground border-border/70 px-2 py-0.5 font-medium"
                            >
                              Queued
                            </Badge>
                          )}
                          {isRunning && (
                            <Badge
                              variant="outline"
                              className="text-xs bg-primary/10 text-primary border-primary/30 font-semibold px-2 py-0.5"
                            >
                              <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                              {item.progress}%
                            </Badge>
                          )}
                          {isDone && (
                            <Badge
                              variant="outline"
                              className="text-xs bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 font-semibold px-2 py-0.5"
                            >
                              {item.stageName}
                            </Badge>
                          )}
                          {isFail &&
                            (item.stopped ? (
                              <Badge
                                variant="outline"
                                className="text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 px-2 py-0.5 font-semibold"
                              >
                                Stopped
                              </Badge>
                            ) : (
                              <Badge
                                variant="destructive"
                                className="text-xs px-2 py-0.5 font-semibold"
                              >
                                Failed
                              </Badge>
                            ))}

                          <Button
                            variant="ghost"
                            size="icon"
                            className="min-h-11 min-w-11 text-muted-foreground hover:text-foreground rounded-md"
                            onClick={() => handleRemoveQueueItem(item.id)}
                            title={isDone || isFail ? 'Remove from list' : 'Cancel upload'}
                            aria-label={`${isDone || isFail ? 'Remove' : 'Cancel upload of'} ${item.fileName || 'this file'}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>

                      {/* Progress Bar (for In-Flight & Queued) */}
                      {!isDone && !isFail && (
                        <div className="mt-2.5 space-y-1">
                          <Progress value={item.progress} className="h-1.5 rounded-full" />
                          <p className="text-xs text-muted-foreground break-words">
                            {item.progressDetail ? `${item.progressDetail} · ` : ''}
                            You can leave this page — we keep working, email you when it is ready,
                            and it will show in Your bank files below.
                          </p>
                        </div>
                      )}

                      {/* Completed Summary & Action Buttons */}
                      {isDone && item.alreadyUploaded && (
                        <div className="mt-3 pt-2.5 border-t border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-sm text-muted-foreground">
                            <strong className="text-foreground">Already uploaded.</strong> No rows
                            were doubled.
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="min-h-11 text-xs"
                            onClick={() =>
                              document
                                .getElementById('bank-files')
                                ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                            }
                          >
                            Open it <ArrowRight className="w-3 h-3 ml-1" />
                          </Button>
                        </div>
                      )}
                      {isDone && !item.alreadyUploaded && (
                        <div className="mt-3 pt-2.5 border-t border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-3 text-muted-foreground">
                            <span className="text-sm">
                              <strong className="text-foreground">Done.</strong>{' '}
                              <strong className="text-foreground font-mono">
                                {(
                                  item.transactionsCount ||
                                  item.result?.transactions?.length ||
                                  0
                                ).toLocaleString()}
                              </strong>{' '}
                              rows sorted.{' '}
                              <strong className="text-amber-600 dark:text-amber-400 font-mono">
                                {(
                                  item.result?.exceptionsCount ??
                                  item.result?.exceptions?.length ??
                                  0
                                ).toLocaleString()}
                              </strong>{' '}
                              need your OK.
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              asChild
                              size="sm"
                              variant="outline"
                              className="min-h-11 text-xs"
                            >
                              <Link href="/transactions">
                                View Transactions <ArrowRight className="w-3 h-3 ml-1" />
                              </Link>
                            </Button>
                            {!item.restoredFromStorage &&
                              (item.result?.exceptionsCount ??
                                item.result?.exceptions?.length ??
                                0) > 0 && (
                                <Button
                                  asChild
                                  size="sm"
                                  variant="outline"
                                  className="min-h-11 text-xs border-amber-500/30 text-amber-800 dark:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20"
                                >
                                  <Link href="/exceptions">
                                    Review now (
                                    {item.result?.exceptionsCount ??
                                      item.result?.exceptions?.length}
                                    )
                                  </Link>
                                </Button>
                              )}
                          </div>
                        </div>
                      )}

                      {/* Failure Message & Action */}
                      {isFail && (
                        <div className="mt-2.5 pt-2 border-t border-destructive/20 flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`font-medium break-words min-w-0 ${item.stopped ? 'text-muted-foreground' : 'text-destructive'}`}
                          >
                            {plainUploadError(item.errorMessage || 'Statement processing failed')}
                          </span>
                          {isRetryableUploadError(item.errorMessage || '') ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="min-h-11 text-xs px-2.5 font-medium"
                              onClick={() => {
                                if (item.file) {
                                  setBatchQueue((prev) =>
                                    prev.map((q) =>
                                      q.id === item.id
                                        ? {
                                            ...q,
                                            status: 'QUEUED',
                                            progress: 0,
                                            errorMessage: undefined,
                                            stageName: 'Queued in batch...',
                                          }
                                        : q,
                                    ),
                                  );
                                } else if (item.statementId) {
                                  handleRetryStatement(item.statementId);
                                }
                              }}
                            >
                              Retry
                            </Button>
                          ) : (
                            <span className="text-muted-foreground shrink-0">
                              Fix the file, then upload again.
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Add Account Inline Form */}
      {isAddingAccount && (
        <Card className="border-primary/30 bg-primary/5 shadow-sm animate-in fade-in duration-200">
          <CardHeader className="pb-3 border-b border-primary/10">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base font-semibold">
                  Add account name (optional)
                </CardTitle>
                <CardDescription className="text-xs mt-0.5">
                  Opening this form is optional. If you save, the name, bank and last 4 digits are
                  needed. This only saves a name for sorting — it does not connect to your bank.
                </CardDescription>
              </div>
              <Badge
                variant="outline"
                className="text-xs bg-primary/10 border-primary/20 text-primary"
              >
                Optional
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleCreateAccount} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="accountName" className="text-xs font-medium">
                    Account name (needed if you save)
                  </Label>
                  <Input
                    id="accountName"
                    value={newAccountName}
                    onChange={(e) => setNewAccountName(e.target.value)}
                    placeholder="e.g. Primary Operating Checking"
                    className="h-9 text-sm"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="institution" className="text-xs font-medium">
                    Bank name (needed if you save)
                  </Label>
                  <Input
                    id="institution"
                    value={newInstitution}
                    onChange={(e) => setNewInstitution(e.target.value)}
                    placeholder="e.g. Maybank, Chase"
                    className="h-9 text-sm"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="accountType" className="text-xs font-medium">
                    Account Type
                  </Label>
                  <select
                    id="accountType"
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    value={newAccountType}
                    onChange={(e) =>
                      setNewAccountType(e.target.value as 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD')
                    }
                  >
                    <option value="CHECKING">Checking Account</option>
                    <option value="SAVINGS">Savings Account</option>
                    <option value="CREDIT_CARD">Corporate Credit Card</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="currency" className="text-xs font-medium">
                    Currency
                  </Label>
                  <select
                    id="currency"
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    value={newCurrency}
                    onChange={(e) => setNewCurrency(e.target.value)}
                  >
                    <option value="USD">USD (US$ - US Dollar)</option>
                    <option value="MYR">MYR (RM - Malaysian Ringgit)</option>
                    <option value="SGD">SGD (S$ - Singapore Dollar)</option>
                    <option value="EUR">EUR (€ - Euro)</option>
                    <option value="GBP">GBP (£ - British Pound)</option>
                    <option value="AED">AED (AED - UAE Dirham)</option>
                    <option value="CAD">CAD (C$ - Canadian Dollar)</option>
                    <option value="AUD">AUD (A$ - Australian Dollar)</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="last4" className="text-xs font-medium">
                    Last 4 digits (needed if you save)
                  </Label>
                  <Input
                    id="last4"
                    maxLength={4}
                    value={newLast4}
                    onChange={(e) => setNewLast4(e.target.value.replace(/\D/g, ''))}
                    placeholder="e.g. 1234"
                    className="h-9 text-sm font-mono"
                    required
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsAddingAccount(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isSubmittingAccount}>
                  {isSubmittingAccount ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    'Save Account'
                  )}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Statement History & Upload Activity Section */}
      <Card id="bank-files" className="border-border/70 shadow-sm scroll-mt-24">
        <CardHeader className="pb-3 border-b border-border/40">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <FileText className="w-4 h-4 text-primary" />
                Your bank files
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Every bank file you added, and what happened to it.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs font-mono text-muted-foreground">
                {statements.length} {statements.length === 1 ? 'Statement' : 'Statements'}
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={loadStatements}
                disabled={isLoadingStatements}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1 ${isLoadingStatements ? 'animate-spin' : ''}`}
                />
                Refresh
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {isLoadingStatements ? (
            <div className="py-12 flex flex-col items-center justify-center text-muted-foreground gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
              <span className="text-xs">Loading your bank files…</span>
            </div>
          ) : statements.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground space-y-2">
              <FileText className="w-8 h-8 mx-auto text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">No bank files yet</p>
              <p className="text-xs max-w-sm mx-auto">
                Add your first bank file above. We sort the rows, you approve.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent border-b border-border/50">
                    <TableHead
                      className="text-xs font-semibold cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('filename')}
                    >
                      <div className="flex items-center">
                        Bank file
                        {renderStatementSortIcon('filename')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('account')}
                    >
                      <div className="flex items-center">
                        Bank / Account
                        {renderStatementSortIcon('account')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('period')}
                    >
                      <div className="flex items-center">
                        Period
                        {renderStatementSortIcon('period')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold text-right cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('moneyOut')}
                    >
                      <div className="flex items-center justify-end">
                        Money Out
                        {renderStatementSortIcon('moneyOut')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold text-right cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('moneyIn')}
                    >
                      <div className="flex items-center justify-end">
                        Money In
                        {renderStatementSortIcon('moneyIn')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold text-center cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('status')}
                    >
                      <div className="flex items-center justify-center">
                        Status
                        {renderStatementSortIcon('status')}
                      </div>
                    </TableHead>
                    <TableHead
                      className="text-xs font-semibold cursor-pointer hover:text-foreground transition-colors group select-none"
                      onClick={() => toggleStatementSort('uploaded')}
                    >
                      <div className="flex items-center">
                        Uploaded
                        {renderStatementSortIcon('uploaded')}
                      </div>
                    </TableHead>
                    <TableHead className="text-xs font-semibold text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedStatements.map((stmt) => {
                    const linkedAccount = accounts.find((a) => a.id === stmt.bankAccountId);
                    const debitsNum = Number(stmt.totalDebitsCents || 0) / 100;
                    const creditsNum = Number(stmt.totalCreditsCents || 0) / 100;
                    const currency = linkedAccount?.currency || tenantCurrency || 'MYR';

                    let statusBadge = (
                      <Badge
                        variant="outline"
                        className="text-xs font-semibold bg-muted text-muted-foreground px-2 py-0.5"
                      >
                        {stmt.status}
                      </Badge>
                    );

                    if (stmt.status === 'RECONCILED') {
                      statusBadge = (
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 gap-1.5 px-2 py-0.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          Reconciled
                        </Badge>
                      );
                    } else if (stmt.status === 'PARSED') {
                      statusBadge = (
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20 gap-1.5 px-2 py-0.5"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                          Parsed
                        </Badge>
                      );
                    } else if (stmt.status === 'PROCESSING' || stmt.status === 'UPLOADED') {
                      statusBadge = (
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 gap-1.5 px-2 py-0.5"
                        >
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 dark:text-amber-400" />
                          Processing
                        </Badge>
                      );
                    } else if (stmt.status === 'FAILED') {
                      statusBadge = (
                        <Badge
                          variant="destructive"
                          className="text-xs font-semibold gap-1.5 px-2 py-0.5"
                        >
                          <AlertCircle className="w-3.5 h-3.5" />
                          Failed
                        </Badge>
                      );
                    } else if (stmt.status === 'NEEDS_REVIEW' || stmt.status === 'EXCEPTION') {
                      statusBadge = (
                        <Badge
                          variant="outline"
                          className="text-xs font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 gap-1.5 px-2 py-0.5"
                        >
                          <AlertCircle className="w-3.5 h-3.5" />
                          Needs Review
                        </Badge>
                      );
                    }

                    return (
                      <TableRow key={stmt.id} className="hover:bg-muted/40 transition-colors">
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            <FileText className="w-4 h-4 text-primary shrink-0" />
                            <div className="min-w-0">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-foreground truncate block max-w-[200px] sm:max-w-xs">
                                  {stmt.fileName}
                                </span>
                                {/sample/i.test(stmt.fileName) && (
                                  <Badge className="shrink-0 bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/40 text-[10px] font-bold">
                                    SAMPLE
                                  </Badge>
                                )}
                              </span>
                              {(stmt.metadata?.skippedRowCount ?? 0) > 0 && (
                                <span className="text-xs text-amber-700 dark:text-amber-300 break-words block max-w-[260px]">
                                  {stmt.metadata?.keptRowCount ?? 0} good rows kept,{' '}
                                  {stmt.metadata?.skippedRowCount} bad rows skipped:{' '}
                                  {(stmt.metadata?.skippedRows ?? [])
                                    .slice(0, 5)
                                    .map((r) => `Row ${r.row} (${skippedRowReasonText(r.reason)})`)
                                    .join('; ')}
                                  {(stmt.metadata?.skippedRows?.length ?? 0) > 5
                                    ? '; and more'
                                    : ''}
                                </span>
                              )}
                              {stmt.errorMessage && (
                                <span className="text-xs text-destructive break-words block max-w-[200px]">
                                  {plainUploadError(stmt.errorMessage)}
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {linkedAccount ? (
                            <span>
                              {linkedAccount.institutionName} ••••{' '}
                              {linkedAccount.accountNumberLast4}
                            </span>
                          ) : stmt.status === 'NEEDS_REVIEW' || !stmt.bankAccountId ? (
                            // Round 4 LOW: hint first — a detected bank
                            // name must not hide the next step.
                            <span className="text-amber-700 dark:text-amber-300">
                              {stmt.bankDetected ? (
                                <>
                                  <span className="capitalize">{stmt.bankDetected}</span> found
                                  —{' '}
                                </>
                              ) : null}
                              No bank account yet — delete this copy, choose the account above, then
                              upload again
                            </span>
                          ) : stmt.bankDetected ? (
                            <span className="capitalize">{stmt.bankDetected}</span>
                          ) : (
                            <span className="text-muted-foreground italic">Found for you</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-muted-foreground whitespace-nowrap">
                          {stmt.statementStartDate && stmt.statementEndDate ? (
                            <span>
                              {formatIsoDate(stmt.statementStartDate)} →{' '}
                              {formatIsoDate(stmt.statementEndDate)}
                              {stmt.openingBalanceCents !== undefined &&
                                stmt.closingBalanceCents !== undefined && (
                                  <span className="block text-muted-foreground">
                                    Opening{' '}
                                    {formatCurrency(
                                      Number(stmt.openingBalanceCents) / 100,
                                      currency,
                                    )}{' '}
                                    → Closing{' '}
                                    {formatCurrency(
                                      Number(stmt.closingBalanceCents) / 100,
                                      currency,
                                    )}
                                  </span>
                                )}
                            </span>
                          ) : (
                            <span>—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-right text-rose-600 dark:text-rose-400 tabular-nums">
                          {debitsNum > 0 ? formatCurrency(debitsNum, currency) : '—'}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-right text-emerald-600 dark:text-emerald-400 tabular-nums">
                          {creditsNum > 0 ? formatCurrency(creditsNum, currency) : '—'}
                        </TableCell>
                        <TableCell className="text-center">{statusBadge}</TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {formatIsoDate(stmt.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {stmt.status === 'FAILED' ? (
                              <Button
                                variant="outline"
                                size="sm"
                                className="min-h-11 text-xs px-2 gap-1 border-destructive/30 text-destructive hover:bg-destructive/10"
                                onClick={() => handleRetryStatement(stmt.id)}
                                disabled={retryingId === stmt.id}
                              >
                                <RotateCcw
                                  className={`w-3 h-3 ${retryingId === stmt.id ? 'animate-spin' : ''}`}
                                />
                                Retry
                              </Button>
                            ) : (
                              <Button
                                asChild
                                variant="ghost"
                                size="sm"
                                className="min-h-11 text-xs px-2"
                              >
                                <Link href="/transactions">
                                  Transactions <ArrowRight className="w-3 h-3 ml-1" />
                                </Link>
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="min-h-11 px-2 text-xs text-destructive hover:bg-destructive/10"
                              aria-label={`Delete statement ${stmt.fileName}`}
                              onClick={() =>
                                setDeleteTarget({
                                  kind: 'statement',
                                  id: stmt.id,
                                  label: stmt.fileName,
                                })
                              }
                            >
                              <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete statement
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {sortedStatements.length > statementPageSize && (
                <div className="flex items-center justify-between px-4 py-3 border-t border-border/50 bg-muted/20">
                  <div className="text-xs text-muted-foreground">
                    Showing{' '}
                    <span className="font-medium text-foreground">
                      {(statementPage - 1) * statementPageSize + 1}
                    </span>{' '}
                    to{' '}
                    <span className="font-medium text-foreground">
                      {Math.min(statementPage * statementPageSize, sortedStatements.length)}
                    </span>{' '}
                    of{' '}
                    <span className="font-medium text-foreground">{sortedStatements.length}</span>{' '}
                    statements
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 px-2 text-xs gap-1"
                      onClick={() => setStatementPage((p) => Math.max(1, p - 1))}
                      disabled={statementPage <= 1}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Previous
                    </Button>
                    <span className="text-xs text-muted-foreground font-mono">
                      Page {statementPage} of {totalStatementPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 px-2 text-xs gap-1"
                      onClick={() => setStatementPage((p) => Math.min(totalStatementPages, p + 1))}
                      disabled={statementPage >= totalStatementPages}
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <ConfirmModal
        open={deleteTarget !== null}
        title={
          deleteTarget?.kind === 'account' ? 'Delete this bank account?' : 'Delete this statement?'
        }
        description={
          deleteTarget?.kind === 'account'
            ? `"${deleteTarget.label}" will be deleted only if it is empty. If it still has statements, nothing will be deleted.`
            : `"${deleteTarget?.label ?? ''}" and its unapproved rows will be deleted. If some rows are already approved and in your books, nothing will be deleted.`
        }
        confirmLabel={deleteTarget?.kind === 'account' ? 'Delete account' : 'Delete statement'}
        danger
        busy={isDeleting}
        onConfirm={handleDeleteConfirmed}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
