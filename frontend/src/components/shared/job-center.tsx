'use client';

/**
 * Job Center bell (Phase 2). One place for long background work:
 * upload reading + clear-all delete. Server is truth (poll /jobs),
 * so refresh / close / return shows real status. Toast on start
 * (from the screen that started it), done, and fail — one toast
 * per job, bell remembers if the toast was missed.
 *
 * Retest fixes: first load retries in seconds (never false
 * empty/Failed while the workspace wakes), the panel never blocks
 * the page behind it, finished-while-away unread dot survives a
 * refresh, duplicate uploads read as calm already-uploaded, and
 * percent never goes backwards.
 */
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Bell, X } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { apiClient } from '@/lib/api-client';
import { authStorage } from '@/lib/auth-storage';
import { showFriendlyError } from '@/lib/friendly-toast';
import {
  createJobCenterPoller,
  dedupeJobs,
  estimateTimeLeft,
  isRunning,
  jobKey,
  jobStatusLabel,
  lastSeenKey,
  mergeJobPercents,
  nextPollDelayMs,
  sortJobs,
  unreadCount,
  type JobCenterJob,
  type JobCenterPoller,
} from '@/lib/job-center';

// Per tenant + user (round 3 LOW): another workspace/account on
// this browser must not inherit this one's unread dot.
function currentLastSeenKey(): string {
  try {
    return lastSeenKey(authStorage.getActiveTenantId(), authStorage.getAuthUser()?.id);
  } catch {
    return lastSeenKey(null, null);
  }
}
export const JOB_CENTER_REFRESH_EVENT = 'job-center-refresh';

export function refreshJobCenter(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(JOB_CENTER_REFRESH_EVENT));
  }
}

const STATUS_STYLE: Record<JobCenterJob['status'], string> = {
  waiting: 'bg-muted text-muted-foreground',
  working: 'bg-primary/10 text-primary',
  done: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  failed: 'bg-destructive/10 text-destructive',
  stopped: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
};

function isAlreadyUploaded(job: JobCenterJob): boolean {
  // Exact-duplicate result words only (round 2): an actionable
  // failure never carries this result text.
  return (job.resultText || '').startsWith('Already uploaded —');
}

export function JobCenter() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [jobs, setJobs] = React.useState<JobCenterJob[]>([]);
  // loadedOk = we have heard true words from the server at least
  // once. Until then the panel says "starting up", never empty.
  const [loadedOk, setLoadedOk] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  // Null until read after mount: first render must match the
  // server (no localStorage in the first render = no hydration
  // mismatch), then the true last-seen time loads.
  const [lastSeenAt, setLastSeenAt] = React.useState<number | null>(null);
  // Busy is keyed kind:id (round 4 LOW), same as toast/prev.
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const prevRef = React.useRef<Map<string, JobCenterJob['status']>>(new Map());
  const jobsRef = React.useRef<JobCenterJob[]>([]);
  const firstLoadRef = React.useRef(true);
  const busyRef = React.useRef<Set<string>>(new Set());
  const rootRef = React.useRef<HTMLDivElement>(null);
  const bellRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const pollerRef = React.useRef<JobCenterPoller | null>(null);
  // Round 3 B3: consecutive failures drive exponential backoff;
  // hidden tab slows polling (see nextPollDelayMs).
  const failuresRef = React.useRef(0);
  const loadedOkRef = React.useRef(false);
  const loadFailedRef = React.useRef(false);
  const openRef = React.useRef(false);
  openRef.current = open;

  React.useEffect(() => {
    try {
      const raw = Number(localStorage.getItem(currentLastSeenKey()));
      // Never opened before: finished jobs are truly unread, so a
      // job that finished while away still gets its dot.
      setLastSeenAt(Number.isFinite(raw) && raw > 0 ? raw : 0);
    } catch {
      setLastSeenAt(0);
    }
  }, []);

  const markSeen = React.useCallback(() => {
    const now = Date.now();
    setLastSeenAt(now);
    try {
      localStorage.setItem(currentLastSeenKey(), String(now));
    } catch {
      // ignore
    }
  }, []);

  const fetchJobs = React.useCallback(async () => {
    try {
      const res = await apiClient.get<{ data: { jobs: JobCenterJob[] } }>('/jobs', {
        silent: true,
      });
      const next = sortJobs(mergeJobPercents(jobsRef.current, dedupeJobs(res.data?.jobs || [])));
      // Toast only on a real change we watched happen, never a
      // stack of old results on first load. One toast per job id:
      // the banking card uses this same kind:id, so done shows once.
      if (!firstLoadRef.current) {
        for (const job of next) {
          const before = prevRef.current.get(jobKey(job));
          if (before && isRunning({ ...job, status: before }) && !isRunning(job)) {
            if (job.status === 'done' && isAlreadyUploaded(job)) {
              toast.info(job.resultText || 'Already uploaded — no rows were doubled.', {
                id: `job-${jobKey(job)}`,
                duration: 8000,
                action: {
                  label: 'Open it',
                  onClick: () => router.push('/banking#bank-files'),
                },
              });
            } else if (job.status === 'done') {
              toast.success(job.resultText || `${job.title} — done.`, {
                id: `job-${jobKey(job)}`,
                duration: 8000,
                action: {
                  label: 'Check now',
                  onClick: () => router.push(job.kind === 'statement' ? '/exceptions' : '/banking'),
                },
              });
            } else if (job.status === 'stopped') {
              // The user stopped it: calm words, not a red error.
              toast.info(job.errorText || `${job.title} — Stopped.`, {
                id: `job-${jobKey(job)}`,
                duration: 8000,
                action: job.canRetry
                  ? { label: 'Retry', onClick: () => void act(job, 'retry') }
                  : undefined,
              });
            } else {
              toast.error(job.errorText || `${job.title} — ${jobStatusLabel(job.status)}.`, {
                id: `job-${jobKey(job)}`,
                duration: 8000,
                action: job.canRetry
                  ? { label: 'Retry', onClick: () => void act(job, 'retry') }
                  : undefined,
              });
            }
          }
        }
      }
      failuresRef.current = 0;
      loadedOkRef.current = true;
      loadFailedRef.current = false;
      firstLoadRef.current = false;
      prevRef.current = new Map(next.map((j) => [jobKey(j), j.status]));
      jobsRef.current = next;
      setJobs(next);
      setLoadedOk(true);
      setLoadFailed(false);
      // Panel open and true list just arrived: the user is seeing
      // these now, so they are no longer unread.
      if (openRef.current) markSeen();
    } catch {
      // Server waking / offline: keep last true list, never fake
      // empty. First retry is fast (2.5s), then backoff grows
      // 5 -> 10 -> 20s cap (round 3 B3).
      failuresRef.current += 1;
      loadFailedRef.current = true;
      setLoadFailed(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, markSeen]);

  const anyRunning = jobs.some(isRunning);
  const anyRunningRef = React.useRef(false);
  anyRunningRef.current = anyRunning;

  // Reviewer round 2: the poller re-arms after EVERY fetch,
  // success or failure. The old state-change timer died after
  // the 2nd failed fetch because no state changed to re-arm it.
  React.useEffect(() => {
    const poller = createJobCenterPoller({
      run: fetchJobs,
      // Read fresh every cycle: failures backoff + hidden slowdown.
      delayMs: () =>
        nextPollDelayMs({
          loadedOk: loadedOkRef.current,
          loadFailed: loadFailedRef.current,
          anyRunning: anyRunningRef.current,
          open: openRef.current,
          failures: failuresRef.current,
          hidden: typeof document !== 'undefined' && document.hidden,
        }),
    });
    pollerRef.current = poller;
    poller.start();
    const onRefresh = () => void poller.poke();
    // Fast first recovery (round 3 B3): tab visible again or
    // connection back = check now, not after the backoff wait.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void poller.poke();
    };
    const onOnline = () => void poller.poke();
    window.addEventListener(JOB_CENTER_REFRESH_EVENT, onRefresh);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener(JOB_CENTER_REFRESH_EVENT, onRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      poller.stop();
      pollerRef.current = null;
    };
  }, [fetchJobs]);

  const closePanel = React.useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) bellRef.current?.focus();
  }, []);

  // Focus moves into the panel on open (round 2 LOW), so keyboard
  // and screen-reader users land on the jobs, not behind them.
  React.useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  // Non-blocking panel (retest): no full-screen overlay capturing
  // clicks. The page behind stays scrollable and clickable; an
  // outside tap or Escape only closes the panel, the tap itself
  // still lands on the page.
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        // Outside tap: close only — the tap (and focus) lands on
        // the page, we never steal it back to the bell.
        closePanel(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePanel(true);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, closePanel]);

  const unread = lastSeenAt === null ? 0 : unreadCount(jobs, lastSeenAt);
  const toggle = () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      // Only mark seen once we have the true list; opening while
      // the server wakes must not wipe the unread dot unseen.
      if (loadedOk) markSeen();
      void pollerRef.current?.poke();
    }
  };

  async function act(job: JobCenterJob, action: 'cancel' | 'retry') {
    // Double-tap safe: one act per job at a time.
    if (busyRef.current.has(jobKey(job))) return;
    busyRef.current.add(jobKey(job));
    setBusyKey(jobKey(job));
    try {
      await apiClient.post<{ data: { message: string } }>(
        `/jobs/${job.kind}/${encodeURIComponent(job.id)}/${action}`,
        {},
      );
      toast.info(
        action === 'cancel'
          ? 'Stopping at the next safe point…'
          : 'Trying again in the background.',
        {
          // Same kind:id as the done/stopped toast: one toast per job.
          id: `job-${jobKey(job)}`,
        },
      );
      await pollerRef.current?.poke();
    } catch (err) {
      showFriendlyError(err, {
        fallbackTitle: action === 'cancel' ? 'Could not stop this job' : 'Could not retry',
        onAction: () => void act(job, action),
      });
    } finally {
      busyRef.current.delete(jobKey(job));
      setBusyKey(null);
    }
  }

  const now = Date.now();

  return (
    <div className="relative" ref={rootRef}>
      <Button
        ref={bellRef}
        variant="ghost"
        size="icon"
        className="relative min-h-11 min-w-11"
        aria-label={
          anyRunning
            ? 'Background jobs, some still working'
            : unread > 0
              ? `Background jobs, ${unread} new`
              : 'Background jobs'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <Bell className="w-5 h-5" />
        {(unread > 0 || anyRunning) && (
          <span
            data-testid="job-center-dot"
            className={`absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full ${
              unread > 0 ? 'bg-red-500' : 'bg-primary animate-pulse'
            }`}
          />
        )}
      </Button>

      {open && (
        <div
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-label="Background jobs"
          className="fixed right-2 top-16 z-50 w-[min(92vw,380px)] max-h-[75vh] overflow-y-auto overflow-x-hidden rounded-xl border bg-background shadow-lg sm:absolute sm:right-0 sm:top-12"
        >
          <div className="flex items-center justify-between px-4 py-2 border-b">
            <p className="text-sm font-semibold">Background jobs</p>
            <Button
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11"
              aria-label="Close background jobs"
              onClick={() => closePanel(true)}
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
          <div className="p-3 space-y-3">
            {!loadedOk && jobs.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Starting up… your data is safe. Jobs will show here in a moment.
              </p>
            )}
            {loadedOk && loadFailed && jobs.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Starting up… showing your last true list. We keep checking.
              </p>
            )}
            {loadedOk && !loadFailed && jobs.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No background jobs yet. Reading a bank file or deleting old data will show here.
              </p>
            )}
            {jobs.map((job) => {
              const timeLeft = estimateTimeLeft(job, now);
              return (
                <div key={`${job.kind}-${job.id}`} className="rounded-lg border p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium break-words min-w-0">{job.title}</p>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[job.status]}`}
                    >
                      {jobStatusLabel(job.status)}
                    </span>
                  </div>
                  {isRunning(job) && (
                    <>
                      {job.percent !== null ? (
                        <div className="flex items-center gap-2">
                          <Progress value={job.percent} className="h-2 flex-1" />
                          <span className="text-xs font-medium tabular-nums">{job.percent}%</span>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {job.status === 'waiting' ? 'Waiting to start…' : 'Still working…'}
                        </p>
                      )}
                      {(job.detail || timeLeft) && (
                        <p className="text-xs text-muted-foreground break-words">
                          {[job.detail, timeLeft].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </>
                  )}
                  {job.status === 'done' && job.resultText && (
                    <p className="text-xs text-muted-foreground break-words">{job.resultText}</p>
                  )}
                  {(job.status === 'failed' || job.status === 'stopped') && job.errorText && (
                    <p className="text-xs text-muted-foreground break-words">{job.errorText}</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {job.canCancel && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        disabled={busyKey === jobKey(job)}
                        onClick={() => void act(job, 'cancel')}
                      >
                        Cancel
                      </Button>
                    )}
                    {job.canRetry && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        disabled={busyKey === jobKey(job)}
                        onClick={() => void act(job, 'retry')}
                      >
                        Retry
                      </Button>
                    )}
                    {job.status === 'failed' &&
                      job.kind === 'statement' &&
                      /needs a bank account|did not finish|these dates/i.test(
                        job.errorText || '',
                      ) && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-11"
                          onClick={() => {
                            closePanel(false);
                            router.push('/banking#bank-files');
                          }}
                        >
                          Open it
                        </Button>
                      )}
                    {job.status === 'done' && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        onClick={() => {
                          closePanel(false);
                          router.push(
                            isAlreadyUploaded(job)
                              ? '/banking#bank-files'
                              : job.kind === 'statement'
                                ? '/exceptions'
                                : '/banking',
                          );
                        }}
                      >
                        {isAlreadyUploaded(job) ? 'Open it' : 'View result'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
