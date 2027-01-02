import { describe, expect, it, vi } from 'vitest';
import {
  checkStoredSession,
  SESSION_CHECK_TIMEOUT_MS,
  SESSION_ERROR_BODY,
  SESSION_ERROR_TITLE,
  withSessionTimeout,
} from './session-check';

function jwt(expSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ sub: 'user-1', exp: expSeconds })}.signature`;
}

const NOW = 1_800_000_000;
const user = { id: 'user-1', email: 'founder@example.com', fullName: 'Founder' };

describe('session check never hangs (gold: Verifying session stuck)', () => {
  it('timeout is short enough that the screen never blocks for minutes', () => {
    expect(SESSION_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    expect(SESSION_CHECK_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('friendly error words: short, data-safe, one next step', () => {
    expect(SESSION_ERROR_TITLE).toBe('We could not check your sign-in');
    expect(SESSION_ERROR_BODY).toContain('Your data is safe');
    expect(SESSION_ERROR_BODY.split(' ').length).toBeLessThanOrEqual(20);
  });

  it('valid session passes', () => {
    expect(
      checkStoredSession(
        { accessToken: jwt(NOW + 3600), refreshToken: jwt(NOW + 86400), user },
        NOW,
      ),
    ).toEqual({ status: 'ok', user });
  });

  it('expired access with valid refresh still passes (API can renew)', () => {
    expect(
      checkStoredSession({ accessToken: jwt(NOW - 60), refreshToken: jwt(NOW + 86400), user }, NOW)
        .status,
    ).toBe('ok');
  });

  it('no session at all is missing but still clears cookie/leftovers (loop guard)', () => {
    expect(checkStoredSession({ accessToken: null, refreshToken: null, user: null }, NOW)).toEqual({
      status: 'missing',
      clearStale: true,
    });
  });

  it('leftover user without tokens is stale and must be cleared', () => {
    expect(checkStoredSession({ accessToken: null, refreshToken: null, user }, NOW)).toEqual({
      status: 'stale',
      clearStale: true,
    });
  });

  it('expired access and refresh is stale and must be cleared', () => {
    expect(
      checkStoredSession({ accessToken: jwt(NOW - 60), refreshToken: jwt(NOW - 30), user }, NOW),
    ).toEqual({ status: 'stale', clearStale: true });
  });

  it('corrupt or missing user with tokens is stale and must be cleared', () => {
    for (const badUser of [null, {}, { id: 'user-1' }, { ...user, email: '' }, 'nope']) {
      expect(
        checkStoredSession(
          { accessToken: jwt(NOW + 3600), refreshToken: null, user: badUser },
          NOW,
        ),
      ).toEqual({ status: 'stale', clearStale: true });
    }
  });

  it('malformed JWT-shaped token is stale; opaque token is left for the API', () => {
    expect(
      checkStoredSession({ accessToken: 'aaa.bbb.ccc', refreshToken: null, user }, NOW),
    ).toEqual({ status: 'stale', clearStale: true });
    expect(
      checkStoredSession({ accessToken: 'opaque-token', refreshToken: null, user }, NOW).status,
    ).toBe('ok');
  });

  it('a check that never finishes rejects at the timeout instead of hanging', async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise<never>(() => {});
      const raced = withSessionTimeout(never, 8000);
      const assertion = expect(raced).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(8000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a fast check resolves normally and a failing check rejects', async () => {
    await expect(withSessionTimeout(Promise.resolve('ok'), 8000)).resolves.toBe('ok');
    await expect(
      withSessionTimeout(Promise.reject(new Error('storage blocked')), 8000),
    ).rejects.toThrow('storage blocked');
  });
});
