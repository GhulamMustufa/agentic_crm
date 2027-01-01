'use client';

/**
 * Job Center bell (Phase 2). One place for long background work:
 * upload reading + clear-all delete. Server is truth (poll /jobs),
 * so refresh / close / return shows real status. Toast on start
 * (from the screen that started it), done, and fail — one toast
 * per job, bell remembers if the toast was missed.
 */
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Bell, X } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { apiClient } from '@/lib/api-client';
import { showFriendlyError } from '@/lib/friendly-toast';
import {
  estimateTimeLeft,
  isRunning,
  jobStatusLabel,
  sortJobs,
  unreadCount,
  type JobCenterJob,
} from '@/lib/job-center';

const LAST_SEEN_KEY = 'job-center-last-seen';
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

export function JobCenter() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [jobs, setJobs] = React.useState<JobCenterJob[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [lastSeenAt, setLastSeenAt] = React.useState<number>(() => {
    if (typeof window === 'undefined') return Date.now();
    const raw = Number(localStorage.getItem(LAST_SEEN_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : Date.now();
  });
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const prevRef = React.useRef<Map<string, JobCenterJob['status']>>(new Map());
  const firstLoadRef = React.useRef(true);

  const fetchJobs = React.useCallback(async () => {
    try {
      const res = await apiClient.get<{ data: { jobs: JobCenterJob[] } }>('/jobs', {
        silent: true,
      });
      const next = sortJobs(res.data?.jobs || []);
      // Toast only on a real change we watched happen, never a
      // stack of old results on first load. One toast per job id.
      if (!firstLoadRef.current) {
        for (const job of next) {
          const before = prevRef.current.get(job.id);
          if (before && isRunning({ ...job, status: before }) && !isRunning(job)) {
            if (job.status === 'done') {
              toast.success(job.resultText || `${job.title} — done.`, {
                id: `job-${job.id}`,
                duration: 8000,
                action: {
                  label: 'Check now',
                  onClick: () => router.push(job.kind === 'statement' ? '/exceptions' : '/banking'),
                },
              });
            } else if (job.status === 'stopped') {
              // The user stopped it: calm words, not a red error.
              // Stopped-before-start is not running, so this fires
              // once when it leaves waiting/working (round 4).
              toast.info(job.errorText || `${job.title} — Stopped.`, {
                id: `job-${job.id}`,
                duration: 8000,
                action: job.canRetry
                  ? { label: 'Retry', onClick: () => void act(job, 'retry') }
                  : undefined,
              });
            } else {
              toast.error(job.errorText || `${job.title} — ${jobStatusLabel(job.status)}.`, {
                id: `job-${job.id}`,
                duration: 8000,
                action: job.canRetry
                  ? { label: 'Retry', onClick: () => void act(job, 'retry') }
                  : undefined,
              });
            }
          }
        }
      }
      firstLoadRef.current = false;
      prevRef.current = new Map(next.map((j) => [j.id, j.status]));
      setJobs(next);
      setLoaded(true);
      setLoadFailed(false);
    } catch {
      // Server waking / offline: keep last true list, never fake empty.
      setLoadFailed(true);
      setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  React.useEffect(() => {
    void fetchJobs();
    const onRefresh = () => void fetchJobs();
    window.addEventListener(JOB_CENTER_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(JOB_CENTER_REFRESH_EVENT, onRefresh);
  }, [fetchJobs]);

  const anyRunning = jobs.some(isRunning);
  React.useEffect(() => {
    const ms = anyRunning || open ? 4000 : 20000;
    const timer = setInterval(() => void fetchJobs(), ms);
    return () => clearInterval(timer);
  }, [anyRunning, open, fetchJobs]);

  const unread = unreadCount(jobs, lastSeenAt);
  const toggle = () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      const now = Date.now();
      setLastSeenAt(now);
      try {
        localStorage.setItem(LAST_SEEN_KEY, String(now));
      } catch {
        // ignore
      }
      void fetchJobs();
    }
  };

  async function act(job: JobCenterJob, action: 'cancel' | 'retry') {
    setBusyId(job.id);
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
          id: `job-act-${job.id}`,
        },
      );
      await fetchJobs();
    } catch (err) {
      showFriendlyError(err, {
        fallbackTitle: action === 'cancel' ? 'Could not stop this job' : 'Could not retry',
        onAction: () => void act(job, action),
      });
    } finally {
      setBusyId(null);
    }
  }

  const now = Date.now();

  return (
    <div className="relative">
      <Button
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
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden />
          <div
            role="dialog"
            aria-label="Background jobs"
            className="fixed right-2 top-16 z-50 w-[min(92vw,380px)] max-h-[75vh] overflow-y-auto rounded-xl border bg-background shadow-lg sm:absolute sm:right-0 sm:top-12"
          >
            <div className="flex items-center justify-between px-4 py-2 border-b">
              <p className="text-sm font-semibold">Background jobs</p>
              <Button
                variant="ghost"
                size="icon"
                className="min-h-11 min-w-11"
                aria-label="Close background jobs"
                onClick={() => setOpen(false)}
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div className="p-3 space-y-3">
              {!loaded && <p className="text-sm text-muted-foreground">Checking jobs…</p>}
              {loaded && loadFailed && jobs.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Starting up… your data is safe. Jobs will show here in a moment.
                </p>
              )}
              {loaded && !loadFailed && jobs.length === 0 && (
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
                          disabled={busyId === job.id}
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
                          disabled={busyId === job.id}
                          onClick={() => void act(job, 'retry')}
                        >
                          Retry
                        </Button>
                      )}
                      {job.status === 'done' && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-11"
                          onClick={() => {
                            setOpen(false);
                            router.push(job.kind === 'statement' ? '/exceptions' : '/banking');
                          }}
                        >
                          View result
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
