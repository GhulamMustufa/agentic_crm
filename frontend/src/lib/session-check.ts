import { isAccessTokenValid } from './auth-redirect';
import type { AuthUser } from './auth-storage';

/**
 * Session check for the signed-in area.
 *
 * Gold bug: the dashboard could sit on "Verifying session..." forever when
 * the stored session was stale/corrupt, storage was blocked, or navigation
 * never landed. The check is local and fast, so it gets a hard time cap:
 * after the cap the user sees a friendly card with Try again / Sign out,
 * never an endless spinner. A stale session is cleared, not kept.
 */
export const SESSION_CHECK_TIMEOUT_MS = 8000;

export const SESSION_ERROR_TITLE = 'We could not check your sign-in';
export const SESSION_ERROR_BODY = 'Your data is safe. Try again, or sign out and sign in again.';

export type SessionCheckResult =
  | { status: 'ok'; user: AuthUser }
  | { status: 'missing'; clearStale: true }
  | { status: 'stale'; clearStale: true };

function isValidUser(user: unknown): user is AuthUser {
  if (typeof user !== 'object' || user === null) return false;
  const candidate = user as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.email === 'string' &&
    candidate.email.length > 0 &&
    typeof candidate.fullName === 'string' &&
    candidate.fullName.length > 0
  );
}

/** JWT-shaped (three parts) but unreadable or without a live expiry. */
function isDeadJwt(token: string | null | undefined, nowSeconds: number): boolean {
  if (!token || token.split('.').length !== 3) return false;
  return !isAccessTokenValid(token, nowSeconds);
}

export function checkStoredSession(
  input: {
    accessToken: string | null | undefined;
    refreshToken: string | null | undefined;
    user: unknown;
  },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionCheckResult {
  const hasToken = Boolean(input.accessToken || input.refreshToken);

  if (!hasToken) {
    // Always clear: leftover user/tenant rows, and a live session cookie
    // with no local session would bounce /login back to the dashboard in
    // an endless loop. Clearing when nothing exists is harmless.
    return input.user
      ? { status: 'stale', clearStale: true }
      : { status: 'missing', clearStale: true };
  }

  // A live access token, or a live refresh token the API client can
  // exchange, means the session can still work.
  const liveToken =
    isAccessTokenValid(input.accessToken, nowSeconds) ||
    isAccessTokenValid(input.refreshToken, nowSeconds);

  // Opaque (non-JWT) tokens cannot be judged here; the API decides and
  // clears the session on a 401. JWT-shaped tokens that are both dead
  // mean the session ended: clear it instead of hanging.
  if (
    !liveToken &&
    (isDeadJwt(input.accessToken, nowSeconds) || isDeadJwt(input.refreshToken, nowSeconds))
  ) {
    const anyOpaque =
      (input.accessToken && input.accessToken.split('.').length !== 3) ||
      (input.refreshToken && input.refreshToken.split('.').length !== 3);
    if (!anyOpaque) return { status: 'stale', clearStale: true };
  }

  if (!isValidUser(input.user)) return { status: 'stale', clearStale: true };

  return { status: 'ok', user: input.user };
}

/** Race a check against a hard cap so it can never hang the screen. */
export function withSessionTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Session check timed out')), timeoutMs);
  });
  return Promise.race([work, cap]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
