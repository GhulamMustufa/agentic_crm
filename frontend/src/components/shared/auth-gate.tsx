'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { authGateDecision } from '@/lib/auth-redirect';
import { authStorage } from '@/lib/auth-storage';
import { SESSION_CHECK_TIMEOUT_MS } from '@/lib/session-check';

const GATED_PATHS = ['/login', '/register'];

/**
 * Keeps signed-in users off the login/register forms.
 *
 * The server proxy already redirects when the session cookie is live. This
 * gate covers sessions that only exist in local storage (cookie cleared, or
 * access token expired but refresh token still valid). While checking, a
 * neutral loading note shows instead of the form, so the form never flashes.
 * An ended session is cleared and lands on login with a plain message.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const gated = GATED_PATHS.includes(pathname);
  const [checkedPath, setCheckedPath] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!gated) return;
    // Never hang on "Checking your session…". The cap only acts while this
    // gate is still mounted on the gated path: cleanup always runs, so a
    // stale timer can never mark a later visit as already checked.
    let cap: ReturnType<typeof setTimeout> | undefined;
    try {
      const decision = authGateDecision({
        accessToken: authStorage.getAuthToken(),
        refreshToken: authStorage.getRefreshToken(),
      });
      if (decision.action === 'dashboard') {
        router.replace('/overview');
        // Navigation that never lands: hard-navigate, never show the form
        // to a still-signed-in user.
        cap = setTimeout(() => {
          window.location.href = '/overview';
        }, SESSION_CHECK_TIMEOUT_MS);
      } else if (decision.action === 'expired') {
        authStorage.clearAuthSession();
        const alreadyExplained =
          pathname === '/login' &&
          new URLSearchParams(window.location.search).get('expired') === 'true';
        if (!alreadyExplained && pathname !== '/login') {
          router.replace('/login?expired=true');
          cap = setTimeout(() => {
            window.location.href = '/login?expired=true';
          }, SESSION_CHECK_TIMEOUT_MS);
        } else {
          if (!alreadyExplained) {
            // Already on /login: a same-page router.replace would not re-run
            // this check. Put the flag in the URL so the login page shows the
            // plain message when it mounts below.
            window.history.replaceState({}, '', '/login?expired=true');
          }
          setCheckedPath(pathname);
        }
      } else {
        setCheckedPath(pathname);
      }
    } catch {
      authStorage.clearAuthSession();
      setCheckedPath(pathname);
    }
    return () => {
      if (cap) clearTimeout(cap);
    };
  }, [gated, pathname, router]);

  if (gated && checkedPath !== pathname) {
    return (
      <div
        className="flex flex-col items-center gap-3 py-16 text-center"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">Checking your session…</p>
      </div>
    );
  }

  return <>{children}</>;
}
