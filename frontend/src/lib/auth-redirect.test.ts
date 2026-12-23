import { describe, expect, it } from 'vitest';
import { authGateDecision, isAccessTokenValid } from './auth-redirect';

function jwt(expSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ sub: 'user-1', exp: expSeconds })}.signature`;
}

const NOW = 1_800_000_000;

describe('auth gate decision for login/register', () => {
  it('sends a valid access token to the dashboard', () => {
    expect(
      authGateDecision({ accessToken: jwt(NOW + 3600), refreshToken: null, nowSeconds: NOW }),
    ).toEqual({ action: 'dashboard' });
    expect(isAccessTokenValid(jwt(NOW + 3600), NOW)).toBe(true);
  });

  it('sends an expired access token with a valid refresh token to the dashboard', () => {
    expect(
      authGateDecision({
        accessToken: jwt(NOW - 60),
        refreshToken: jwt(NOW + 86400),
        nowSeconds: NOW,
      }),
    ).toEqual({ action: 'dashboard' });
  });

  it('sends a refresh-only session to the dashboard', () => {
    expect(
      authGateDecision({ accessToken: null, refreshToken: jwt(NOW + 86400), nowSeconds: NOW }),
    ).toEqual({ action: 'dashboard' });
  });

  it('treats expired access and refresh tokens as an ended session', () => {
    expect(
      authGateDecision({
        accessToken: jwt(NOW - 60),
        refreshToken: jwt(NOW - 30),
        nowSeconds: NOW,
      }),
    ).toEqual({ action: 'expired' });
    expect(isAccessTokenValid(jwt(NOW - 60), NOW)).toBe(false);
  });

  it('treats a malformed token as an ended session, never as logged in', () => {
    expect(
      authGateDecision({ accessToken: 'not-a-jwt', refreshToken: null, nowSeconds: NOW }),
    ).toEqual({ action: 'expired' });
  });

  it('shows the form when there is no session at all', () => {
    expect(authGateDecision({ accessToken: null, refreshToken: null, nowSeconds: NOW })).toEqual({
      action: 'show-form',
    });
  });
});
