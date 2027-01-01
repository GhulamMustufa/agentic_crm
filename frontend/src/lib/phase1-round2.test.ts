import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

import { toast } from 'sonner';
import { translateError, resetErrorDedupe, skippedRowReasonText } from './friendly-error';
import { showFriendlyError } from './friendly-toast';
import { plainErrorMessage } from './plain-error';
import { plainUploadError } from './upload-progress';
import { shouldApproveOnEnter } from './qa-gate';
import { categoriesForDirection } from './categories';
import { groupCategoryOptionsForDirection } from './group-approval';
import { bulkActionsFor, selectionSummary } from './smart-bulk';
import { isNavItemActive } from './easy-words';
import { groupApproveBlocked } from './group-list';

const srcRoot = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(srcRoot, rel), 'utf8');
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

describe('R2-2/9 one translator: raw server words never pass', () => {
  it('plain raw sentence maps to safe generic, not raw title/body', () => {
    const t = translateError(new Error('Ledger posting exploded for tenant abc'));
    expect(`${t.title} ${t.body}`).not.toContain('Ledger posting exploded');
    expect(t.body.toLowerCase()).toMatch(/safe|nothing/);
  });
  it('validation detail (UUID etc) never raw title', () => {
    for (const msg of [
      'Bulk approve validation failed (groups.0.exceptionIds.0: Invalid uuid)',
      'accountId: Invalid uuid',
      'Validation failed (counterpartyId: Expected string, received null)',
    ]) {
      const t = translateError({ status: 400, message: msg });
      expect(`${t.title} ${t.body}`).not.toMatch(
        /uuid|accountId|counterpartyId|validation failed/i,
      );
      expect(t.actionLabel).not.toBe('Try again');
    }
  });
  it('too-big file -> File is too big / Choose file, no retry', () => {
    for (const msg of [
      'File too large: exceeds 25 MB limit',
      'Some files were skipped: limit is 25 MB (10 MB for photos).',
      'Payload Too Large',
      'PDF has 2500 pages, exceeds limit',
    ]) {
      const t = translateError(new Error(msg));
      expect(t.title).toBe('File is too big');
      expect(t.actionLabel).toBe('Choose file');
      expect(t.retryable).toBe(false);
    }
    expect(translateError({ status: 413, message: 'x' }).title).toBe('File is too big');
  });
  it('wrong type -> Choose file, no useless retry, PDF/CSV words', () => {
    for (const msg of ['Unsupported file type .exe', 'We cannot read this kind of file.']) {
      const t = translateError(new Error(msg));
      expect(t.actionLabel).toBe('Choose file');
      expect(t.retryable).toBe(false);
      expect(`${t.title} ${t.body}`).toMatch(/PDF/);
      expect(`${t.title} ${t.body}`).toMatch(/CSV/);
    }
  });
  it('known-safe password length still helps, in easy words', () => {
    const t = translateError(new Error('Password must be at least 8 characters'));
    expect(`${t.title} ${t.body}`).toMatch(/8/);
    expect(
      plainErrorMessage(new Error('Password must be at least 8 characters'), 'register'),
    ).toMatch(/8/);
  });
  it('plain-error + plainUploadError delegate to the one translator (no raw branch)', () => {
    expect(plainErrorMessage(new Error('Weird raw server sentence here'), 'login')).not.toContain(
      'Weird raw',
    );
    expect(plainUploadError('Weird raw server sentence here')).not.toContain('Weird raw');
    expect(plainUploadError('free statements limit reached for tenant xyz')).not.toContain('xyz');
    expect(plainUploadError('failed abcdef0123456789abcdef0123456789abcdef01 row')).not.toContain(
      'abcdef',
    );
  });
  it('skipped-row reason is easy words only', () => {
    expect(skippedRowReasonText("date '32/13/2026' is not a real date we can read")).toMatch(
      /date/i,
    );
    expect(skippedRowReasonText('amount is not a number we can read')).toMatch(/amount/i);
    expect(skippedRowReasonText('TypeError undefined at prisma P2002')).toBe(
      'row could not be read',
    );
  });
});

describe('R2-1 next-tap button renders with a real handler', () => {
  it('caller onAction wired only for Try again; Choose file uses default', () => {
    resetErrorDedupe();
    vi.mocked(toast.error).mockClear();
    const onAction = vi.fn();
    showFriendlyError(new Error('failed to fetch'), { onAction });
    let opts = vi.mocked(toast.error).mock.calls[0]?.[1] as {
      action?: { label: string; onClick: () => void };
    };
    expect(opts.action?.label).toBe('Try again');
    opts.action?.onClick();
    expect(onAction).toHaveBeenCalledTimes(1);
    resetErrorDedupe();
    vi.mocked(toast.error).mockClear();
    showFriendlyError(new Error('Unsupported file type .exe'), { onAction });
    opts = vi.mocked(toast.error).mock.calls[0]?.[1] as {
      action?: { label: string; onClick: () => void };
    };
    expect(opts.action?.label).toBe('Choose file');
    opts.action?.onClick();
    expect(onAction).toHaveBeenCalledTimes(1);
  });
  it('no caller handler: default handler still renders (sign in / choose file)', () => {
    resetErrorDedupe();
    vi.mocked(toast.error).mockClear();
    showFriendlyError({ status: 401, message: 'UNAUTHORIZED' });
    const opts = vi.mocked(toast.error).mock.calls[0]?.[1] as {
      action?: { label: string; onClick: () => void };
    };
    expect(opts.action?.label).toBe('Sign in');
    expect(typeof opts.action?.onClick).toBe('function');
  });
});

describe('R2-3/7 group category direction + easy pick words', () => {
  it('money-in groups offer 4010-4040 + AR 1200 + personal, no expense', () => {
    const codes = groupCategoryOptionsForDirection('INFLOW').map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['4010', '4020', '4030', '4040', '1200', '3020']));
    expect(codes).not.toContain('6010');
    expect(codes).not.toContain('6060');
  });
  it('money-out groups offer expense + personal only', () => {
    const codes = groupCategoryOptionsForDirection('OUTFLOW').map((c) => c.code);
    expect(codes).toEqual(
      expect.arrayContaining(['5010', '5020', '6010', '6060', '6070', '6080', '6090', '3020']),
    );
    for (const bad of ['4010', '4020', '4030', '4040', '1200']) expect(codes).not.toContain(bad);
  });
  it('confirm modal bulk actions carry direction for the picker', () => {
    const inflow = bulkActionsFor(
      selectionSummary([
        { key: 'a', direction: 'INFLOW', count: 2, totalAmount: 1, currency: 'MYR' },
      ]),
    );
    expect(inflow.some((a) => a.code === null && a.pickDirection === 'INFLOW')).toBe(true);
    const outflow = bulkActionsFor(
      selectionSummary([
        { key: 'a', direction: 'OUTFLOW', count: 2, totalAmount: 1, currency: 'MYR' },
      ]),
    );
    expect(outflow.some((a) => a.code === null && a.pickDirection === 'OUTFLOW')).toBe(true);
  });
  it('screens say "what it was for", never "Pick category / Expense category"', () => {
    const banner = read('app/(dashboard)/exceptions/_components/exception-clusters-banner.tsx');
    const pattern = read('app/(dashboard)/exceptions/_components/pattern-bulk-card.tsx');
    for (const s of [banner, pattern]) {
      expect(s).not.toMatch(/Pick category|Pick expense category|Expense category/);
      expect(s).toMatch(/what it was for/i);
    }
    // Direction-aware pickers, not the old 4010-only / not-4010 filters.
    expect(banner).toContain('groupCategoryOptionsForDirection');
    expect(banner).not.toMatch(/option\.code === '4010'/);
    expect(pattern).not.toMatch(/o\.code !== '4010'/);
  });
});

describe('R2-8 Enter guard: every new code, both directions', () => {
  const base = {
    key: 'Enter',
    selectedId: 'row-1',
    categoryForId: 'row-1',
    focusInReviewCard: true,
  };
  const inflowCodes = categoriesForDirection('INFLOW').map((c) => c.code);
  const outflowCodes = categoriesForDirection('OUTFLOW').map((c) => c.code);
  it.each(inflowCodes)(
    'money-in code %s: Enter ok inflow, blocked outflow (except personal)',
    (code) => {
      expect(shouldApproveOnEnter({ ...base, direction: 'INFLOW', categoryCode: code })).toBe(true);
      expect(shouldApproveOnEnter({ ...base, direction: 'OUTFLOW', categoryCode: code })).toBe(
        code === '3020',
      );
    },
  );
  it.each(outflowCodes)(
    'money-out code %s: Enter ok outflow, blocked inflow (except personal)',
    (code) => {
      expect(shouldApproveOnEnter({ ...base, direction: 'OUTFLOW', categoryCode: code })).toBe(
        true,
      );
      expect(shouldApproveOnEnter({ ...base, direction: 'INFLOW', categoryCode: code })).toBe(
        code === '3020',
      );
    },
  );
});

describe('R2-5/6 anchor, single active nav, searching groups block', () => {
  it('approve-groups anchor exists in the review list', () => {
    const list = read('app/(dashboard)/exceptions/_components/exception-list-client.tsx');
    expect(list).toContain('id="approve-groups"');
  });
  it('Check vs Approve: only one active at a time', () => {
    expect(isNavItemActive('/exceptions', '/exceptions', '')).toBe(true);
    expect(isNavItemActive('/exceptions#approve-groups', '/exceptions', '')).toBe(false);
    expect(isNavItemActive('/exceptions', '/exceptions', '#approve-groups')).toBe(false);
    expect(isNavItemActive('/exceptions#approve-groups', '/exceptions', '#approve-groups')).toBe(
      true,
    );
    expect(isNavItemActive('/banking', '/exceptions', '#approve-groups')).toBe(false);
  });
  it('group approve blocked while search is fetching, with label in banner', () => {
    expect(groupApproveBlocked({ isFetching: true, topQuery: 'DUITNOW' })).toBe(true);
    expect(groupApproveBlocked({ isFetching: false, topQuery: 'DUITNOW' })).toBe(false);
    expect(groupApproveBlocked({ isFetching: true, topQuery: '' })).toBe(true);
    const banner = read('app/(dashboard)/exceptions/_components/exception-clusters-banner.tsx');
    expect(banner).toContain('Searching groups');
    expect(banner).toContain('groupApproveBlocked');
  });
});

describe('R2-2 source scan: no raw server words anywhere in screens/lib', () => {
  it('no toast.success(res.message), no raw .message/.reason into UI, one translator', () => {
    const bad: string[] = [];
    for (const file of walk(srcRoot)) {
      const rel = path.relative(srcRoot, file);
      const s = fs.readFileSync(file, 'utf8');
      if (/toast\.(success|error|info)\([^)]*\.message/.test(s))
        bad.push(`${rel}: toast raw message`);
      if (/toast\.success\(`[^`]*\$\{[^}]*\.message/.test(s))
        bad.push(`${rel}: toast.success res.message`);
      if (/setError\(res\.message/.test(s)) bad.push(`${rel}: setError res.message`);
      if (/r\.reason/.test(s) && !/skippedRowReasonText\(r\.reason\)/.test(s))
        bad.push(`${rel}: raw r.reason`);
      if (/errObj\?\.data\?\.message|errorObj\.message|\.data\?\.message \|\|/.test(s))
        bad.push(`${rel}: inline raw message`);
      // Only friendly-error.ts may turn a raw message into shown words.
      if (
        rel !== 'lib/friendly-error.ts' &&
        /return message;|return isPlain \? message|return cleaned/.test(s)
      )
        bad.push(`${rel}: raw return branch`);
    }
    expect(bad).toEqual([]);
  });
  it('pattern-bulk error shows in one place only (no inline + toast double)', () => {
    const pattern = read('app/(dashboard)/exceptions/_components/pattern-bulk-card.tsx');
    expect(pattern.match(/\{error && \(/g)?.length ?? 0).toBe(1);
    expect(pattern).not.toContain('res.message');
  });
});
