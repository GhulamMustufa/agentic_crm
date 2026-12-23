/**
 * Decision for the login/register pages when a session may already exist.
 *
 * This only reads the `exp` claim to decide where to send the user. It does
 * not verify the signature and grants nothing: the API still verifies every
 * token, and an invalid token is cleared there with a plain message.
 */
export type AuthGateDecision =
  { action: 'dashboard' } | { action: 'show-form' } | { action: 'expired' };

function tokenExpirySeconds(token: string | null | undefined): number | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

export function isAccessTokenValid(
  token: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const exp = tokenExpirySeconds(token);
  return exp !== null && exp > nowSeconds;
}

export function authGateDecision(input: {
  accessToken: string | null | undefined;
  refreshToken: string | null | undefined;
  nowSeconds?: number;
}): AuthGateDecision {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  // A live access token, or a live refresh token the API client can exchange,
  // means the user is still signed in. Never show login/register then.
  if (isAccessTokenValid(input.accessToken, nowSeconds)) return { action: 'dashboard' };
  if (isAccessTokenValid(input.refreshToken, nowSeconds)) return { action: 'dashboard' };

  // Tokens exist but none is usable: the session ended. Clear it and say so
  // in plain words on the login page instead of silently showing the form.
  if (input.accessToken || input.refreshToken) return { action: 'expired' };

  return { action: 'show-form' };
}
