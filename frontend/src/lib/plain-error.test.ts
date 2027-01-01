import { describe, expect, it } from 'vitest';
import { plainErrorMessage } from './plain-error';

describe('plainErrorMessage', () => {
  it('login: wrong password gets easy words, not raw server text', () => {
    const err = Object.assign(new Error('Invalid credentials'), { status: 401 });
    expect(plainErrorMessage(err, 'login')).toBe(
      'Email or password is wrong. Nothing changed. Check both, then try again.',
    );
  });

  it('register: email already used tells the user to sign in', () => {
    const err = Object.assign(new Error('User with this email already exists'), {
      status: 409,
    });
    expect(plainErrorMessage(err, 'register')).toBe(
      'This email has an account. Nothing changed. Sign in instead of joining again.',
    );
  });

  it('network failure gets a plain try-again message', () => {
    const err = Object.assign(
      new Error('Could not reach the server. Please try again in a minute.'),
      { status: 0 },
    );
    expect(plainErrorMessage(err, 'login')).toMatch(/could not reach the server/i);
  });

  it('hides raw technical text', () => {
    const err = new Error(
      'App is not configured: the API address (NEXT_PUBLIC_API_URL) is missing.',
    );
    const msg = plainErrorMessage(err, 'general');
    expect(msg).toBe('Something went wrong. Tap Try again. Your data is safe.');
    expect(msg).not.toMatch(/NEXT_PUBLIC/);
  });

  it('known-safe password rule in easy words, raw sentence never kept', () => {
    const err = Object.assign(new Error('Password must be at least 8 characters'), {
      status: 400,
    });
    expect(plainErrorMessage(err, 'register')).toBe(
      'Password is too short. Nothing changed. Use at least 8 characters.',
    );
  });

  it('handles unknown values without crashing', () => {
    for (const bad of [null, undefined, 42, {}, 'boom']) {
      expect(plainErrorMessage(bad, 'general')).toBe(
        'Something went wrong. Tap Try again. Your data is safe.',
      );
    }
  });
});
