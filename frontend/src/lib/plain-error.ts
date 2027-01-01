/**
 * Inline form error words. ONE translator only (round 2): this file
 * just asks friendly-error.ts and joins title + body. Raw server
 * text never reaches the screen through here.
 */
import { translateError } from './friendly-error';

export type PlainErrorContext = 'login' | 'register' | 'general';

export const GENERIC_PLAIN_ERROR = 'Something went wrong. Tap Try again. Your data is safe.';

export function plainErrorMessage(err: unknown, context: PlainErrorContext = 'general'): string {
  const fallback =
    context === 'login'
      ? 'Could not sign in'
      : context === 'register'
        ? 'Could not create account'
        : 'Something went wrong';
  const t = translateError(err, fallback);
  // Network words stay familiar on the login form.
  if (t.code === 'ERR-NETWORK') {
    return 'Could not reach the server. Check your internet and try again in a minute.';
  }
  if (t.code === 'ERR-WAKE') {
    return 'Server is starting up. Please try again in a minute. Your data is safe.';
  }
  if (t.code === 'ERR-UNKNOWN') return GENERIC_PLAIN_ERROR;
  return `${t.title}. ${t.body}`;
}
