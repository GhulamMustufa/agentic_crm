/**
 * One friendly error translator for the whole app (Phase 1B).
 *
 * Every error answers 3 things, short:
 * 1. What happened, easy words. Title max 8 words.
 * 2. Is my data safe? Body says it plain, max 20 words.
 * 3. What do I tap next? One button, only when it can help.
 *
 * Raw server words, codes and URLs never reach the screen.
 * Technical detail hides behind "Copy details" for support.
 * Same error twice in 10 seconds shows once (duplicate toasts).
 */

export interface FriendlyError {
  title: string;
  body: string;
  /** One next tap. Null when no tap can help. */
  actionLabel: string | null;
  /** True only when trying the same thing again can work. */
  retryable: boolean;
  /** Hidden support code, e.g. ERR-NETWORK. Never shown big. */
  code: string;
}

interface ErrorParts {
  status: number | null;
  message: string;
}

function errorParts(err: unknown): ErrorParts {
  if (typeof err === 'string') {
    return { status: null, message: err };
  }
  if (err instanceof Error) {
    const status = (err as { status?: unknown }).status;
    const data = (err as { data?: { message?: unknown } }).data;
    return {
      status: typeof status === 'number' ? status : null,
      message: typeof data?.message === 'string' && data.message ? data.message : err.message || '',
    };
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as {
      status?: unknown;
      message?: unknown;
      data?: { message?: unknown };
    };
    return {
      status: typeof record.status === 'number' ? record.status : null,
      message:
        typeof record.data?.message === 'string'
          ? record.data.message
          : typeof record.message === 'string'
            ? record.message
            : '',
    };
  }
  return { status: null, message: '' };
}

const SAFE = 'Your data is safe. Nothing changed.';

export function translateError(
  err: unknown,
  fallbackTitle = 'Something went wrong',
  options?: { upload?: boolean },
): FriendlyError {
  const { status, message } = errorParts(err);
  const m = message.toLowerCase();

  const make = (
    title: string,
    body: string,
    actionLabel: string | null,
    retryable: boolean,
    code: string,
  ): FriendlyError => ({ title, body, actionLabel, retryable, code });

  // Server waking / connection: calm, auto-retry already ran for reads.
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    m.includes('starting up') ||
    m.includes('server is starting')
  ) {
    return make(
      'Starting up, wait a moment',
      'Your data is safe. We keep trying for you.',
      'Try again',
      true,
      'ERR-WAKE',
    );
  }
  if (
    status === 0 ||
    m.includes('failed to fetch') ||
    m.includes('could not reach') ||
    m.includes('network') ||
    m.includes('connection lost')
  ) {
    return make(
      'Connection lost',
      'Your work is safe here. Check internet, then try again.',
      'Try again',
      true,
      'ERR-NETWORK',
    );
  }
  if (
    (status === 401 && !m.includes('invalid credentials')) ||
    m.includes('unauthorized') ||
    m.includes('session expired') ||
    m.includes('session has expired')
  ) {
    return make(
      'Signed out for safety',
      'Your data is safe. Sign in again to continue.',
      'Sign in',
      false,
      'ERR-SESSION',
    );
  }
  if (m.includes('invalid credentials') || m.includes('wrong password')) {
    return make(
      'Email or password is wrong',
      'Nothing changed. Check both, then try again.',
      'Try again',
      true,
      'ERR-LOGIN',
    );
  }
  if (
    m.includes('already has an account') ||
    m.includes('already have an account') ||
    (m.includes('already exists') && m.includes('email'))
  ) {
    return make(
      'This email has an account',
      'Nothing changed. Sign in instead of joining again.',
      'Sign in',
      false,
      'ERR-EMAIL-USED',
    );
  }
  // Actionable duplicates first (reviewer round 2): these stay
  // Failed with a next step, never calm already-uploaded Done.
  if (m.includes('needs a bank account')) {
    // No assign tap exists (round 3): honest delete/choose/upload
    // path, and retrying the same job cannot help.
    return make(
      'This file needs a bank account',
      'No rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.',
      'Open it',
      false,
      'ERR-NEEDS-ACCOUNT',
    );
  }
  if (m.includes('already in but did not finish')) {
    return make(
      'This file did not finish before',
      'Check Statement History first — delete that copy if you want to upload it again. No rows were doubled.',
      'Open it',
      false,
      'ERR-UNFINISHED-STATEMENT',
    );
  }
  if (
    m.includes('date collision') ||
    m.includes('period collision') ||
    m.includes('covering period') ||
    /statement for .* was already uploaded for this account/.test(m)
  ) {
    return make(
      'A statement for these dates is already in',
      'Check Statement History first — the other copy may still need finishing. No rows were doubled.',
      'Open it',
      false,
      'ERR-PERIOD-COLLISION',
    );
  }
  // File problems: retrying the same file cannot help. Exact
  // duplicate only — the same file is already fully in.
  if (
    /this statement was already uploaded(?!\s+and\b)\.?( check statement history( below)?( — no need to upload it again)?\.)?(\s|$)/.test(
      m,
    )
  ) {
    return make(
      'You added this file before',
      'No rows were doubled. Open the first copy.',
      'Open it',
      false,
      'ERR-DUPLICATE-FILE',
    );
  }
  if (
    (m.includes('empty') && (m.includes('file') || m.includes('invalid request'))) ||
    m.includes('no rows') ||
    m.includes('no transactions') ||
    m.includes('no good rows')
  ) {
    return make(
      'This file is empty',
      'Nothing was added. Choose a PDF or CSV with rows.',
      'Choose file',
      false,
      'ERR-FILE-EMPTY',
    );
  }
  if (
    m.includes('unsupported') ||
    m.includes('file type') ||
    m.includes('invalid file') ||
    m.includes('cannot read this kind') ||
    m.includes('cannot read this type') ||
    (options?.upload && (m.includes('invalid request') || m.includes('bad request')))
  ) {
    return make(
      'We cannot read this type',
      'Nothing was added. Use PDF, CSV, or a photo.',
      'Choose file',
      false,
      'ERR-FILE-TYPE',
    );
  }
  if (
    status === 413 ||
    m.includes('too large') ||
    m.includes('too big') ||
    m.includes('exceeds') ||
    m.includes('limit is 25 mb') ||
    m.includes('over 25 mb') ||
    m.includes('over 15 mb') ||
    m.includes('over 10 mb') ||
    m.includes('file size') ||
    m.includes('too many rows') ||
    m.includes('too many pages') ||
    m.includes('2,000 pages') ||
    (m.includes('pages') && m.includes('limit')) ||
    /has [\d,]+ pages/.test(m)
  ) {
    return make(
      'File is too big',
      'Nothing was added. Max 25 MB, 2,000 pages. CSV is smaller.',
      'Choose file',
      false,
      'ERR-FILE-BIG',
    );
  }
  if (m.includes('free statement')) {
    return make(
      'Free limit reached',
      'Nothing was added. Your data is safe. Ask the owner.',
      'OK',
      false,
      'ERR-FREE-LIMIT',
    );
  }
  if (
    m.includes('needs a password') ||
    m.includes('password to open') ||
    m.includes('password required') ||
    m.includes('encrypt') ||
    m.includes('locked pdf')
  ) {
    return make(
      'This PDF needs a password',
      'Nothing was added. Remove it, or use CSV.',
      'Choose file',
      false,
      'ERR-FILE-PASSWORD',
    );
  }
  if (
    m.includes('scanned') ||
    m.includes('no extractable text') ||
    m.includes('no readable text') ||
    m.includes('image-only') ||
    m.includes('image only')
  ) {
    return make(
      'This PDF looks scanned',
      'Nothing was added. Try a CSV from your bank.',
      'Choose file',
      false,
      'ERR-FILE-SCANNED',
    );
  }
  if (
    m.includes('damaged') ||
    m.includes('corrupt') ||
    m.includes('invalid pdf') ||
    m.includes('cannot be opened')
  ) {
    return make(
      'This file looks damaged',
      'Nothing was added. Download it again, or use CSV.',
      'Choose file',
      false,
      'ERR-FILE-DAMAGED',
    );
  }
  if (
    (m.includes('totals') && m.includes('do not')) ||
    (m.includes('balance') &&
      (m.includes('mismatch') || m.includes('does not match') || m.includes('not match')))
  ) {
    return make(
      'Totals do not add up',
      'Nothing was approved. Check the file, or use CSV.',
      'Choose file',
      false,
      'ERR-FILE-TOTALS',
    );
  }
  if (m.includes('no approval to undo') || m.includes('nothing to undo')) {
    return make(
      'Nothing to undo here',
      'This row is still waiting. Nothing changed.',
      'See review list',
      false,
      'ERR-UNDO-NONE',
    );
  }
  if (m.includes('already recorded') || m.includes('already resolved')) {
    return make(
      'Already recorded',
      'Your books are safe. Use Undo to change it.',
      'OK',
      false,
      'ERR-ALREADY-DONE',
    );
  }
  if (
    m.includes('pick a category') ||
    m.includes('category first') ||
    m.includes('category pick') ||
    m.includes('what it was for')
  ) {
    return make(
      'Pick what it was for',
      'Nothing was recorded. Choose one, then approve.',
      'Pick one',
      false,
      'ERR-PICK-CATEGORY',
    );
  }
  if (m.includes('cannot delete') || m.includes('can not delete')) {
    const count = message.match(/(\d+)\s+rows?/i)?.[1];
    return make(
      'Cannot delete yet',
      count ? `${count} rows use this. Nothing changed.` : 'Some rows use this. Nothing changed.',
      'See rows',
      false,
      'ERR-DELETE-LINKED',
    );
  }
  if (
    m.includes('bank account') &&
    (m.includes('pick') || m.includes('not found') || m.includes('first'))
  ) {
    return make(
      'Pick a bank account first',
      'Nothing changed. Choose one, then try again.',
      'Pick account',
      false,
      'ERR-PICK-ACCOUNT',
    );
  }
  if (status === 403) {
    return make(
      'You cannot do this',
      'Your data is safe. Ask the company owner.',
      'OK',
      false,
      'ERR-NO-PERMISSION',
    );
  }
  if (status === 404) {
    return make(
      'We cannot find this',
      'It may already be gone. Nothing changed.',
      'Refresh',
      true,
      'ERR-NOT-FOUND',
    );
  }
  if (status !== null && status >= 500) {
    return make(
      'Something went wrong here',
      `${SAFE} Please try again in a minute.`,
      'Try again',
      true,
      'ERR-SERVER',
    );
  }
  if (
    m.includes('upload interrupted') ||
    m.includes('no longer available') ||
    m.includes('select the file again') ||
    m.includes('re-select the file')
  ) {
    return make(
      'Upload was interrupted',
      'Nothing was added. Choose the file again.',
      'Choose file',
      false,
      'ERR-UPLOAD-INTERRUPTED',
    );
  }
  if (m.includes('before uploading this file again') || m.includes('status unavailable')) {
    return make(
      'Check your bank files first',
      'It may already be there. Nothing was doubled.',
      'Open it',
      false,
      'ERR-CHECK-FIRST',
    );
  }
  // Known-safe patterns only. A raw server sentence NEVER passes
  // through as title or body (round 2 reviewer blocker): anything
  // not matched above becomes a safe generic with the caller's own
  // fallback title.
  if (m.includes('password') && (m.includes('at least 8') || m.includes('8 characters'))) {
    return make(
      'Password is too short',
      'Nothing changed. Use at least 8 characters.',
      'OK',
      false,
      'ERR-PASSWORD-SHORT',
    );
  }
  if (
    m.includes('valid email') ||
    m.includes('valid recipient email') ||
    (m.includes('email') && m.includes('invalid'))
  ) {
    return make(
      'Email looks wrong',
      'Nothing changed. Check the email, then try again.',
      'OK',
      false,
      'ERR-EMAIL-FORMAT',
    );
  }
  if (m.includes('invoice number')) {
    return make(
      'Add an invoice number',
      'Nothing changed. Type a number, then try again.',
      'OK',
      false,
      'ERR-INVOICE-NUMBER',
    );
  }
  if (
    status === 400 ||
    status === 422 ||
    m.includes('validation failed') ||
    m.includes('invalid uuid') ||
    m.includes('expected string') ||
    m.includes('received null')
  ) {
    return make(
      fallbackTitle === 'Something went wrong' ? 'Check the details' : fallbackTitle,
      'Nothing changed. Check the details, then try again.',
      'OK',
      false,
      'ERR-VALIDATION',
    );
  }
  return make(
    fallbackTitle,
    `${SAFE} Please try again in a minute.`,
    'Try again',
    true,
    'ERR-UNKNOWN',
  );
}

/** Dedupe: same translated error inside 10s shows once. */
const lastShown = new Map<string, { at: number; hasAction: boolean }>();
export const ERROR_DEDUPE_MS = 10_000;

export function shouldShowError(err: unknown, now = Date.now(), hasAction = false): boolean {
  const t = translateError(err);
  const key = `${t.code}|${t.title}`;
  const prev = lastShown.get(key);
  if (prev !== undefined && now - prev.at < ERROR_DEDUPE_MS) {
    // The api layer may toast first with only a default button.
    // A caller toast with a real retry replaces it (same toast id);
    // otherwise the same error inside 10s shows once.
    if (prev.hasAction || !hasAction) return false;
  }
  lastShown.set(key, { at: now, hasAction });
  return true;
}

export function resetErrorDedupe(): void {
  lastShown.clear();
}

/**
 * Details for support: code + time only. No payee names, amounts,
 * account numbers or raw server text ever leave the screen.
 */
export function supportDetails(err: unknown, at = new Date()): string {
  const t = translateError(err);
  const { status } = errorParts(err);
  return [
    `Code: ${t.code}`,
    `Time: ${at.toISOString()}`,
    status !== null ? `Status: ${status}` : null,
    `Shown: ${t.title}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** One-line easy words for inline error text (same translator). */
export function friendlyText(
  err: unknown,
  fallbackTitle?: string,
  options?: { upload?: boolean },
): string {
  const t = translateError(err, fallbackTitle, options);
  return `${t.title}. ${t.body}`;
}

/**
 * Skipped CSV row reason in easy words. Raw parser text (dates the
 * user typed, ids, technical words) never reaches the screen.
 */
export function skippedRowReasonText(reason: string): string {
  const m = (reason || '').toLowerCase();
  if (m.includes('date') && (m.includes('missing') || m.includes('empty'))) {
    return 'date or name is missing';
  }
  if (m.includes('date')) return 'date could not be read';
  if (m.includes('amount') && (m.includes('zero') || m.includes('missing'))) {
    return 'amount is zero or missing';
  }
  if (m.includes('amount')) return 'amount could not be read';
  if (m.includes('description') || m.includes('name is missing')) return 'name is missing';
  return 'row could not be read';
}
