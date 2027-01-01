import { describe, expect, it } from 'vitest';

import { formatIsoDate } from './formatters';
import {
  allDoneState,
  contactDirectory,
  invoiceOwedTotals,
  localDateString,
  mapInvoiceStatus,
  shouldApproveOnEnter,
  trialBalanceCells,
} from './qa-gate';

describe('3 Enter approve guard + false All done', () => {
  const base = {
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    targetTag: 'DIV',
    focusInReviewCard: true,
    targetIsContentEditable: false,
    modalOpen: false,
    pending: false,
    selectedId: 'e1',
    categoryCode: '4010',
    direction: 'INFLOW' as const,
  };
  it('Enter inside review card approves money-in as Sales', () => {
    expect(shouldApproveOnEnter(base)).toBe(true);
  });
  it('Enter on a button/link/input/select never double-approves', () => {
    for (const targetTag of ['BUTTON', 'A', 'INPUT', 'TEXTAREA', 'SELECT']) {
      expect(shouldApproveOnEnter({ ...base, targetTag })).toBe(false);
    }
    expect(shouldApproveOnEnter({ ...base, targetIsContentEditable: true })).toBe(false);
  });
  it('no approve when modal open, pending, repeat, or modifier', () => {
    expect(shouldApproveOnEnter({ ...base, modalOpen: true })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, pending: true })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, repeat: true })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, ctrlKey: true })).toBe(false);
  });
  it('stale expense category on money-in row does not approve', () => {
    expect(shouldApproveOnEnter({ ...base, categoryCode: '5020' })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, direction: 'OUTFLOW', categoryCode: '4010' })).toBe(
      false,
    );
    expect(shouldApproveOnEnter({ ...base, categoryCode: '' })).toBe(false);
    expect(shouldApproveOnEnter({ ...base, categoryCode: '3020' })).toBe(true);
  });

  it('server error / search empty / overall left is never All done', () => {
    expect(allDoneState({ loadError: true, search: '', overallCount: 0, filteredCount: 0 })).toBe(
      'error',
    );
    expect(
      allDoneState({ loadError: false, search: 'DUITNOW', overallCount: 13779, filteredCount: 0 }),
    ).toBe('search-empty');
    expect(allDoneState({ loadError: false, search: '', overallCount: 5, filteredCount: 0 })).toBe(
      'more-left',
    );
    expect(allDoneState({ loadError: false, search: '', overallCount: 0, filteredCount: 0 })).toBe(
      'all-done',
    );
  });
});

describe('6 trial balance cells read server field names', () => {
  it('debitBalanceCents / creditBalanceCents show, not dashes', () => {
    expect(trialBalanceCells({ debitBalanceCents: '12009295', creditBalanceCents: '0' })).toEqual({
      debit: 120092.95,
      credit: 0,
    });
    expect(trialBalanceCells({ debitCents: 500, creditCents: 700 })).toEqual({
      debit: 5,
      credit: 7,
    });
  });
});

describe('7 invoice owed, status, date timezone', () => {
  const inv = (
    type: string,
    status: string,
    totalAmount: number,
    amountDue: number,
    currency = 'MYR',
  ) => ({ type, status, totalAmount, amountDue, currency }) as never;

  it('owed uses amount still due, only posted/part-paid/overdue, per currency', () => {
    const totals = invoiceOwedTotals(
      [
        inv('ACCOUNTS_RECEIVABLE', 'POSTED', 1000, 400),
        inv('ACCOUNTS_RECEIVABLE', 'PAID', 500, 0),
        inv('ACCOUNTS_RECEIVABLE', 'DRAFT', 700, 700),
        inv('ACCOUNTS_RECEIVABLE', 'VOID', 900, 900),
        inv('ACCOUNTS_PAYABLE', 'PARTIALLY_PAID', 800, 300),
        inv('ACCOUNTS_PAYABLE', 'OVERDUE', 200, 200, 'USD'),
      ],
      'MYR',
    );
    expect(totals.receivable).toBe(400);
    expect(totals.payable).toBe(300);
  });

  it('part-paid stays part-paid; overdue only when due date passed', () => {
    expect(mapInvoiceStatus('PARTIALLY_PAID', '2026-12-31', '2026-12-01')).toBe('PARTIALLY_PAID');
    expect(mapInvoiceStatus('POSTED', '2026-11-30', '2026-12-01')).toBe('OVERDUE');
    expect(mapInvoiceStatus('POSTED', '2026-12-01', '2026-12-01')).toBe('POSTED');
    expect(mapInvoiceStatus('PAID', '2026-11-01', '2026-12-01')).toBe('PAID');
  });

  it('date-only shows same day in every timezone; today is local', () => {
    expect(formatIsoDate('2026-12-31')).toContain('31');
    expect(formatIsoDate('2026-12-31')).toContain('2026');
    // 2026-12-31 00:30 in Kuala Lumpur = 2026-12-30 16:30 UTC.
    const d = new Date('2026-12-30T16:30:00Z');
    expect(localDateString(d, 'Asia/Kuala_Lumpur')).toBe('2026-12-31');
    expect(localDateString(d, 'America/New_York')).toBe('2026-12-30');
  });
});

describe('8 contacts directory', () => {
  it('one row per contact with invoice count, owed, search + type filter', () => {
    const contacts = [
      { id: 'c1', legalName: 'Ali Trading', type: 'CUSTOMER' },
      { id: 'c2', legalName: 'Beta Supplies', type: 'VENDOR' },
      { id: 'c3', legalName: 'Quiet Co', type: 'BOTH' },
    ] as never[];
    const invoices = [
      {
        counterpartyId: 'c1',
        counterpartyName: 'Ali Trading',
        type: 'ACCOUNTS_RECEIVABLE',
        status: 'POSTED',
        totalAmount: 1000,
        amountDue: 400,
        currency: 'MYR',
      },
      {
        counterpartyId: 'c1',
        counterpartyName: 'Ali Trading',
        type: 'ACCOUNTS_RECEIVABLE',
        status: 'PAID',
        totalAmount: 500,
        amountDue: 0,
        currency: 'MYR',
      },
      {
        counterpartyId: 'c2',
        counterpartyName: 'Beta Supplies',
        type: 'ACCOUNTS_PAYABLE',
        status: 'OVERDUE',
        totalAmount: 800,
        amountDue: 800,
        currency: 'MYR',
      },
    ] as never[];
    const all = contactDirectory(contacts, invoices, '', 'ALL');
    expect(all.map((r) => r.legalName)).toEqual(['Ali Trading', 'Beta Supplies', 'Quiet Co']);
    expect(all[0]).toMatchObject({ invoiceCount: 2, owedToYou: 400, youOwe: 0 });
    expect(all[1]).toMatchObject({ invoiceCount: 1, owedToYou: 0, youOwe: 800 });
    expect(all[2]).toMatchObject({ invoiceCount: 0, owedToYou: 0, youOwe: 0 });
    expect(contactDirectory(contacts, invoices, 'ali', 'ALL')).toHaveLength(1);
    expect(contactDirectory(contacts, invoices, '', 'VENDOR').map((r) => r.id)).toEqual([
      'c2',
      'c3',
    ]);
  });
});

describe('round2 Enter role/stale/overall-unknown, contacts currency/duplicate, part-paid', () => {
  const base = {
    key: 'Enter',
    targetTag: 'DIV',
    focusInReviewCard: true,
    selectedId: 'e1',
    categoryCode: '4010',
    direction: 'INFLOW' as const,
  };
  it('Enter on role=button/link/menuitem/tab/switch never approves', async () => {
    const { shouldApproveOnEnter: fn } = await import('./qa-gate');
    for (const targetRole of [
      'button',
      'link',
      'menuitem',
      'tab',
      'switch',
      'checkbox',
      'option',
    ]) {
      expect(fn({ ...base, targetRole })).toBe(false);
    }
    expect(fn({ ...base, targetInteractive: true })).toBe(false);
    expect(fn({ ...base, targetTag: 'SUMMARY' })).toBe(false);
    expect(fn({ ...base, targetTag: 'LABEL' })).toBe(false);
  });
  it('stale data / category not synced to selected row never approves', async () => {
    const { shouldApproveOnEnter: fn } = await import('./qa-gate');
    expect(fn({ ...base, staleData: true })).toBe(false);
    expect(fn({ ...base, categoryForId: 'old-row' })).toBe(false);
    expect(fn({ ...base, categoryForId: 'e1' })).toBe(true);
    expect(fn({ ...base, direction: undefined })).toBe(false);
  });
  it('overall count unknown is never All done', async () => {
    const { allDoneState: fn } = await import('./qa-gate');
    expect(fn({ loadError: false, search: '', overallCount: undefined, filteredCount: 0 })).toBe(
      'unknown',
    );
    expect(fn({ loadError: false, search: '', overallCount: null, filteredCount: 0 })).toBe(
      'unknown',
    );
  });
  it('contacts: other-currency owed is not summed into books currency', async () => {
    const { contactDirectory: fn } = await import('./qa-gate');
    const rows = fn(
      [{ id: 'c1', legalName: 'Ali', type: 'CUSTOMER' }] as never[],
      [
        {
          counterpartyId: 'c1',
          counterpartyName: 'Ali',
          type: 'ACCOUNTS_RECEIVABLE',
          status: 'POSTED',
          totalAmount: 100,
          amountDue: 100,
          currency: 'MYR',
        },
        {
          counterpartyId: 'c1',
          counterpartyName: 'Ali',
          type: 'ACCOUNTS_RECEIVABLE',
          status: 'POSTED',
          totalAmount: 900,
          amountDue: 900,
          currency: 'USD',
        },
      ] as never[],
      '',
      'ALL',
      'MYR',
    );
    expect(rows[0]).toMatchObject({ owedToYou: 100, hasOtherCurrencyOwed: true });
  });
  it('contacts: duplicate names do not share a name-only invoice', async () => {
    const { contactDirectory: fn } = await import('./qa-gate');
    const rows = fn(
      [
        { id: 'c1', legalName: 'Ali Trading', type: 'CUSTOMER' },
        { id: 'c2', legalName: 'Ali Trading', type: 'CUSTOMER' },
      ] as never[],
      [
        {
          counterpartyName: 'Ali Trading',
          type: 'ACCOUNTS_RECEIVABLE',
          status: 'POSTED',
          totalAmount: 100,
          amountDue: 100,
          currency: 'MYR',
        },
        {
          counterpartyId: 'c2',
          counterpartyName: 'Ali Trading',
          type: 'ACCOUNTS_RECEIVABLE',
          status: 'POSTED',
          totalAmount: 50,
          amountDue: 50,
          currency: 'MYR',
        },
      ] as never[],
      '',
      'ALL',
      'MYR',
    );
    expect(rows.find((r) => r.id === 'c1')).toMatchObject({ invoiceCount: 0, owedToYou: 0 });
    expect(rows.find((r) => r.id === 'c2')).toMatchObject({ invoiceCount: 1, owedToYou: 50 });
  });
  it('part-paid + overdue shows both facts', async () => {
    const { invoiceStatusLabel } = await import('./qa-gate');
    expect(invoiceStatusLabel('OVERDUE', 1000, 400)).toBe('Part paid · Overdue');
    expect(invoiceStatusLabel('PARTIALLY_PAID', 1000, 400)).toBe('Part paid');
    expect(invoiceStatusLabel('POSTED', 1000, 400)).toBe('Part paid');
    expect(invoiceStatusLabel('POSTED', 1000, 1000)).toBe('Not paid');
    expect(invoiceStatusLabel('PAID', 1000, 0)).toBe('Paid');
  });
});
