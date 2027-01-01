'use client';

import { toast } from 'sonner';
import { shouldShowError, supportDetails, translateError } from './friendly-error';

/**
 * Default next tap for every label except "Try again": the button
 * must do what its label says (round 3 blocker). A caller's onAction
 * is a retry of the failed thing, so it runs ONLY when the error is
 * retryable and the label is "Try again". For OK / Sign in / Choose
 * file / Open it / Refresh etc. the default below wins — tapping
 * "Open it" must never re-run an upload, "OK" must only dismiss.
 */
function defaultAction(label: string): (() => void) | undefined {
  const go = (href: string) => () => {
    if (typeof window !== 'undefined') window.location.href = href;
  };
  switch (label) {
    case 'Sign in':
      return go('/login');
    case 'Choose file':
      // Banking page opens the file picker when it sees ?choose=1.
      return go('/banking?choose=1');
    case 'Open it':
      return go('/banking#bank-files');
    case 'See review list':
    case 'Pick one':
      return go('/exceptions#approve-groups');
    case 'See rows':
      return go('/exceptions');
    case 'Pick account':
      return go('/banking');
    case 'Refresh':
    case 'Try again':
      return () => {
        if (typeof window !== 'undefined') window.location.reload();
      };
    case 'OK':
      return () => toast.dismiss('app-error');
    default:
      return undefined;
  }
}

/**
 * The only way screens show an error toast (Phase 1B).
 * One error at a time: fixed id, new replaces old.
 * Same error inside 10 seconds: shown once.
 * One next tap when it can help; "Copy details" hides support info.
 */
export function showFriendlyError(
  err: unknown,
  options?: {
    fallbackTitle?: string;
    /** Retry of the failed thing. Runs only for a retryable "Try again". */
    onAction?: () => void;
    upload?: boolean;
  },
): boolean {
  const t = translateError(err, options?.fallbackTitle, { upload: options?.upload });
  const callerRetry = t.retryable && t.actionLabel === 'Try again' ? options?.onAction : undefined;
  if (!shouldShowError(err, Date.now(), Boolean(callerRetry))) {
    return false;
  }
  const onAction = callerRetry ?? (t.actionLabel ? defaultAction(t.actionLabel) : undefined);
  toast.error(t.title, {
    id: 'app-error',
    description: t.body,
    duration: 8000,
    action: t.actionLabel && onAction ? { label: t.actionLabel, onClick: onAction } : undefined,
    cancel: {
      label: 'Copy details',
      onClick: () => {
        void navigator.clipboard?.writeText(supportDetails(err)).catch(() => undefined);
        toast.success('Details copied. Send them to support.', { id: 'app-error-copied' });
      },
    },
  });
  return true;
}

/** Calm loading note while the server wakes. One, never stacked. */
export function showWakingNote(message: string): void {
  toast.loading(message, { id: 'server-waking' });
}

export function hideWakingNote(): void {
  toast.dismiss('server-waking');
}
