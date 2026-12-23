/**
 * Turn any error into easy words a user can act on.
 *
 * Raw server or technical text never reaches the screen. Known problems
 * (wrong password, email already used, no connection) get a plain line
 * that says what to do next. A short plain server message is kept as is.
 * Everything else falls back to one safe line.
 */

export type PlainErrorContext = 'login' | 'register' | 'general';

export const GENERIC_PLAIN_ERROR = 'Something went wrong. Tap Try again. Your data is safe.';

const TECHNICAL_MARKERS = [
  'NEXT_PUBLIC',
  'prisma',
  'P2002',
  'ECONN',
  'TypeError',
  'ReferenceError',
  'undefined',
  'http://',
  'https://',
  'stack',
  'not configured',
  'internal server',
];

function errorParts(err: unknown): { status: number | null; message: string } {
  if (err instanceof Error) {
    const status = (err as { status?: unknown }).status;
    return {
      status: typeof status === 'number' ? status : null,
      message: err.message || '',
    };
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as { status?: unknown; message?: unknown };
    return {
      status: typeof record.status === 'number' ? record.status : null,
      message: typeof record.message === 'string' ? record.message : '',
    };
  }
  return { status: null, message: '' };
}

export function plainErrorMessage(err: unknown, context: PlainErrorContext = 'general'): string {
  const { status, message } = errorParts(err);
  const lower = message.toLowerCase();

  if (context === 'login' && (status === 401 || lower.includes('invalid credentials'))) {
    return 'Email or password is wrong. Check both and try again.';
  }

  if (
    context === 'register' &&
    (status === 409 || lower.includes('already exists') || lower.includes('already used'))
  ) {
    return 'This email already has an account. Sign in instead.';
  }

  if (
    status === 0 ||
    lower.includes('could not reach the server') ||
    lower.includes('failed to fetch') ||
    lower.includes('network')
  ) {
    return 'Could not reach the server. Check your internet and try again in a minute.';
  }

  if (lower.includes('starting up')) {
    return 'Server is starting up. Please try again in a minute.';
  }

  if (status !== null && status >= 500) {
    return GENERIC_PLAIN_ERROR;
  }

  const isPlain =
    message.length > 0 &&
    message.length <= 160 &&
    !TECHNICAL_MARKERS.some((marker) => lower.includes(marker.toLowerCase()));

  return isPlain ? message : GENERIC_PLAIN_ERROR;
}
