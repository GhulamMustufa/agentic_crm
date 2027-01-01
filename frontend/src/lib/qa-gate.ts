/**
 * Strict QA gate helpers (31 Dec 2026). Pure functions, unit-tested.
 * Easy words: each helper fixes one way the screen could lie.
 */

import { categoriesForDirection } from './categories';

/** Money-in / money-out codes come from the one category list, so a
 * new code (6060-6090, 4020-4040, 1200) can never slip the guard. */
const INFLOW_CODES = new Set(categoriesForDirection('INFLOW').map((c) => c.code));
const OUTFLOW_CODES = new Set(categoriesForDirection('OUTFLOW').map((c) => c.code));

/**
 * Enter = Approve, but only when it is safe (Phase 2 tightened):
 * focus must be inside the review card (documented shortcut), no
 * modal, nothing already sending, picked category matches direction.
 * Bare Enter on the page body never approves. Enter in search/input/
 * select/textarea never approves. Enter on a button/link does that
 * control's job only (approve button focused = its own click).
 */
export function shouldApproveOnEnter(input: {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  targetTag?: string;
  targetRole?: string | null;
  /** Target is inside a button/link/role control (closest() check). */
  targetInteractive?: boolean;
  targetIsContentEditable?: boolean;
  /** Focus is inside the review card (closest('[data-review-card]')). */
  focusInReviewCard?: boolean;
  modalOpen?: boolean;
  pending?: boolean;
  /** List on screen is placeholder/stale (new search still loading). */
  staleData?: boolean;
  selectedId?: string | null;
  categoryCode?: string;
  /** Row id the picked category was synced for; must be selectedId. */
  categoryForId?: string | null;
  direction?: 'INFLOW' | 'OUTFLOW';
}): boolean {
  if (input.key !== 'Enter') return false;
  if (input.shiftKey || input.ctrlKey || input.metaKey || input.altKey || input.repeat) {
    return false;
  }
  const tag = (input.targetTag || '').toUpperCase();
  if (['BUTTON', 'A', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'LABEL'].includes(tag)) {
    return false;
  }
  const role = (input.targetRole || '').toLowerCase();
  if (
    [
      'button',
      'link',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'tab',
      'switch',
      'checkbox',
      'radio',
      'option',
      'combobox',
      'textbox',
      'searchbox',
      'slider',
      'spinbutton',
    ].includes(role)
  ) {
    return false;
  }
  if (input.targetInteractive || input.targetIsContentEditable) return false;
  if (!input.focusInReviewCard) return false;
  if (input.modalOpen || input.pending || input.staleData || !input.selectedId) return false;
  // Category picked for a previous card must never approve this one.
  if (input.categoryForId !== undefined && input.categoryForId !== input.selectedId) {
    return false;
  }
  if (!input.direction) return false;
  const code = (input.categoryCode || '').trim();
  if (!code || code === '3010' || code === '3999') return false;
  if (input.direction === 'INFLOW' && !INFLOW_CODES.has(code)) return false;
  if (input.direction === 'OUTFLOW' && !OUTFLOW_CODES.has(code)) return false;
  return true;
}

/**
 * What an empty review list really means. "All done" only when the
 * server says nothing is left overall and no search is hiding rows.
 * A load error is an error, never "all done".
 */
export function allDoneState(input: {
  loadError?: boolean;
  search?: string;
  overallCount?: number | null;
  filteredCount: number;
  /** A background job is still running: rows may still arrive. */
  jobsRunning?: boolean;
}): 'error' | 'search-empty' | 'more-left' | 'all-done' | 'has-rows' | 'unknown' {
  if (input.filteredCount > 0) return 'has-rows';
  if (input.loadError) return 'error';
  if (input.jobsRunning) return 'unknown';
  if ((input.search || '').trim()) return 'search-empty';
  // Unknown overall count is not zero: never claim "All done".
  if (input.overallCount === undefined || input.overallCount === null) return 'unknown';
  if (input.overallCount > 0) return 'more-left';
  return 'all-done';
}

/** Trial balance row cells: server sends debitBalanceCents names. */
export function trialBalanceCells(row: {
  debitCents?: string | number;
  creditCents?: string | number;
  debitBalanceCents?: string | number;
  creditBalanceCents?: string | number;
}): { debit: number; credit: number } {
  return {
    debit: Number(row.debitBalanceCents ?? row.debitCents ?? 0) / 100,
    credit: Number(row.creditBalanceCents ?? row.creditCents ?? 0) / 100,
  };
}

export interface OwedInvoice {
  type: string;
  status: string;
  totalAmount: number;
  amountDue: number;
  currency: string;
}

/**
 * Money still owed: amount still due (not full total), only rows
 * saved to books and not fully paid, only the books currency.
 * Paid/draft/cancelled rows never count as owed.
 */
export function invoiceOwedTotals(
  invoices: OwedInvoice[],
  currency: string,
): { receivable: number; payable: number } {
  const open = new Set(['POSTED', 'APPROVED', 'PARTIALLY_PAID', 'OVERDUE']);
  let receivable = 0;
  let payable = 0;
  for (const inv of invoices) {
    if (!open.has(inv.status)) continue;
    if ((inv.currency || currency).toUpperCase() !== currency.toUpperCase()) continue;
    const due = Math.max(0, inv.amountDue || 0);
    if (inv.type === 'ACCOUNTS_RECEIVABLE') receivable += due;
    else if (inv.type === 'ACCOUNTS_PAYABLE') payable += due;
  }
  return { receivable, payable };
}

/** Invoice status from server, with overdue by calendar day. */
export function mapInvoiceStatus(
  rawStatus: string,
  dueDate: string,
  today: string,
): 'DRAFT' | 'POSTED' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'VOID' {
  if (rawStatus === 'PAID') return 'PAID';
  if (rawStatus === 'VOID') return 'VOID';
  if (rawStatus === 'PARTIALLY_PAID') {
    return dueDate && dueDate < today ? 'OVERDUE' : 'PARTIALLY_PAID';
  }
  if (rawStatus === 'POSTED' || rawStatus === 'APPROVED') {
    return dueDate && dueDate < today ? 'OVERDUE' : 'POSTED';
  }
  return 'DRAFT';
}

/** Plain status words; part-paid and overdue can both be true. */
export function invoiceStatusLabel(status: string, totalAmount: number, amountDue: number): string {
  if (status === 'PAID') return 'Paid';
  if (status === 'VOID') return 'Cancelled';
  if (status === 'DRAFT') return 'Draft';
  const partPaid = amountDue > 0 && amountDue < totalAmount;
  if (status === 'OVERDUE') return partPaid ? 'Part paid · Overdue' : 'Overdue';
  if (status === 'PARTIALLY_PAID' || partPaid) return 'Part paid';
  return 'Not paid';
}

/** Today as YYYY-MM-DD in the user's timezone, not UTC. */
export function localDateString(date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Add days to a YYYY-MM-DD date without timezone shift. */
export function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface DirectoryContact {
  id: string;
  legalName: string;
  type: 'VENDOR' | 'CUSTOMER' | 'BOTH';
}

export interface DirectoryRow extends DirectoryContact {
  invoiceCount: number;
  owedToYou: number;
  youOwe: number;
  /** Open money exists in another currency; not summed above. */
  hasOtherCurrencyOwed: boolean;
}

/**
 * Contacts directory rows: count + still-owed money per contact.
 * Owed money counts only the books currency (other currencies are
 * flagged, never added as if they were the same money). An invoice
 * with no counterparty id is matched by name only when that name is
 * unique - duplicate names must never share one invoice.
 */
export function contactDirectory(
  contacts: DirectoryContact[],
  invoices: Array<OwedInvoice & { counterpartyId?: string; counterpartyName: string }>,
  search: string,
  typeFilter: 'ALL' | 'CUSTOMER' | 'VENDOR',
  currency?: string,
): DirectoryRow[] {
  const q = search.trim().toLowerCase();
  const nameCounts = new Map<string, number>();
  for (const c of contacts) {
    const key = c.legalName.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  return contacts
    .filter((c) => typeFilter === 'ALL' || c.type === typeFilter || c.type === 'BOTH')
    .filter((c) => !q || c.legalName.toLowerCase().includes(q))
    .map((c) => {
      const nameKey = c.legalName.trim().toLowerCase();
      const mine = invoices.filter(
        (inv) =>
          inv.counterpartyId === c.id ||
          (!inv.counterpartyId &&
            nameCounts.get(nameKey) === 1 &&
            inv.counterpartyName.trim().toLowerCase() === nameKey),
      );
      const open = new Set(['POSTED', 'APPROVED', 'PARTIALLY_PAID', 'OVERDUE']);
      let owedToYou = 0;
      let youOwe = 0;
      let hasOtherCurrencyOwed = false;
      for (const inv of mine) {
        if (!open.has(inv.status)) continue;
        const due = Math.max(0, inv.amountDue || 0);
        if (due <= 0) continue;
        if (currency && (inv.currency || currency).toUpperCase() !== currency.toUpperCase()) {
          hasOtherCurrencyOwed = true;
          continue;
        }
        if (inv.type === 'ACCOUNTS_RECEIVABLE') owedToYou += due;
        else youOwe += due;
      }
      return { ...c, invoiceCount: mine.length, owedToYou, youOwe, hasOtherCurrencyOwed };
    })
    .sort((a, b) => a.legalName.localeCompare(b.legalName) || a.id.localeCompare(b.id));
}
