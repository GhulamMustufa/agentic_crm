import { ConflictError } from '../../core/errors/app-error';

/**
 * Exact duplicate only (reviewer rounds 2-3): calm Done /
 * already-uploaded is true ONLY when the same file hash is
 * already truly finished (PARSED/RECONCILED) WITH a bank account
 * assigned. Anything else is actionable and must stay Failed:
 * - NEEDS_REVIEW / unassigned: no rows were added and there is
 *   no assign tap anywhere in the app (checked Statement History
 *   and the review card), so honest words give the path that
 *   exists: delete the Needs Review copy, choose the bank
 *   account on the upload screen, upload it again.
 * - unfinished (EXCEPTION/UPLOADED/NEEDS_REVIEW with account):
 *   the other copy may still need finishing; check it first.
 * - period/date collisions (see below).
 * Typed errors for live code; exact sentences for the persisted
 * BullMQ failedReason, which is all the bell/banking screens see.
 */
export const EXACT_DUPLICATE_STATEMENT_MESSAGE =
  'This statement was already uploaded. Check Statement History — no need to upload it again.';

export const NEEDS_BANK_ACCOUNT_MESSAGE =
  'This statement needs a bank account, and no rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.';

export const UNFINISHED_STATEMENT_MESSAGE =
  'This statement is already in but did not finish. Check Statement History first — delete that copy if you want to upload it again. No rows were doubled.';

export class ExactDuplicateStatementError extends ConflictError {
  readonly duplicateKind = 'exact' as const;

  constructor() {
    super(EXACT_DUPLICATE_STATEMENT_MESSAGE);
    this.name = 'ExactDuplicateStatementError';
  }
}

export class NeedsBankAccountStatementError extends ConflictError {
  readonly duplicateKind = 'needs-account' as const;

  constructor() {
    super(NEEDS_BANK_ACCOUNT_MESSAGE);
    this.name = 'NeedsBankAccountStatementError';
  }
}

export class UnfinishedStatementError extends ConflictError {
  readonly duplicateKind = 'unfinished' as const;

  constructor() {
    super(UNFINISHED_STATEMENT_MESSAGE);
    this.name = 'UnfinishedStatementError';
  }
}

export type ExistingStatementKind = 'exact' | 'needs-account' | 'unfinished' | 'retryable';

/** How a same-hash statement already in the books must surface. */
export function classifyExistingStatement(existing: {
  status: string;
  bankAccountId?: string | null;
}): ExistingStatementKind {
  // FAILED/PROCESSING may resume from saved rows or be replaced.
  if (existing.status === 'FAILED' || existing.status === 'PROCESSING') {
    return 'retryable';
  }
  if (!existing.bankAccountId) {
    return 'needs-account';
  }
  if (existing.status === 'PARSED' || existing.status === 'RECONCILED') {
    return 'exact';
  }
  return 'unfinished';
}

/** The typed error for a same-hash statement, or null if retryable. */
export function existingStatementError(existing: {
  status: string;
  bankAccountId?: string | null;
}): ConflictError | null {
  switch (classifyExistingStatement(existing)) {
    case 'exact':
      return new ExactDuplicateStatementError();
    case 'needs-account':
      return new NeedsBankAccountStatementError();
    case 'unfinished':
      return new UnfinishedStatementError();
    default:
      return null;
  }
}

export function isExactDuplicateStatementError(reason?: string | null): boolean {
  // Exact sentence plus its older short forms. "…and needs a bank
  // account" and "A statement for <dates>…" never match this.
  return /^This statement was already uploaded\.( Check Statement History( below)?( — no need to upload it again)?\.)?$/.test(
    (reason || '').trim(),
  );
}

export function isNeedsBankAccountError(reason?: string | null): boolean {
  return /needs a bank account/i.test(reason || '');
}

export function isUnfinishedStatementError(reason?: string | null): boolean {
  return /already in but did not finish/i.test(reason || '');
}

export function isPeriodCollisionError(reason?: string | null): boolean {
  return /date collision|period collision|covering period.*already exists|statement for .* was already uploaded for this account/i.test(
    reason || '',
  );
}
