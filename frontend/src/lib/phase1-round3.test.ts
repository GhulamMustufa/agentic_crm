import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

import { toast } from 'sonner';
import { resetErrorDedupe } from './friendly-error';
import { showFriendlyError } from './friendly-toast';
import { groupApproveBlocked } from './group-list';
import { searchCountLabel } from './review-search';

const srcRoot = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(srcRoot, rel), 'utf8');

type ToastAction = { label: string; onClick: () => void };
function lastAction(): ToastAction {
  const calls = vi.mocked(toast.error).mock.calls;
  const opts = calls[calls.length - 1]?.[1] as { action?: ToastAction };
  if (!opts?.action) throw new Error('toast has no action button');
  return opts.action;
}

describe('R3-1 toast label does what it says (caller retry only for Try again)', () => {
  const reload = vi.fn();
  beforeEach(() => {
    resetErrorDedupe();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    reload.mockClear();
    (globalThis as { window?: unknown }).window = {
      location: { href: 'http://localhost/exceptions', reload },
    };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });
  const href = () =>
    (globalThis as { window: { location: { href: string } } }).window.location.href;

  it.each([
    ['OK dismisses, caller retry never runs', { status: 403, message: 'forbidden' }, 'OK'],
    ['Sign in goes to login', { status: 401, message: 'UNAUTHORIZED' }, 'Sign in'],
    ['Choose file opens the picker route', new Error('Unsupported file type .exe'), 'Choose file'],
    ['Open it opens bank files', new Error('This statement was already uploaded'), 'Open it'],
    ['Refresh reloads', { status: 404, message: 'not found' }, 'Refresh'],
    ['See review list goes to groups', new Error('nothing to undo'), 'See review list'],
    ['Pick one goes to groups', new Error('category first'), 'Pick one'],
    ['See rows goes to review list', new Error('cannot delete: 3 rows use this'), 'See rows'],
    ['Pick account goes to banking', new Error('bank account not found'), 'Pick account'],
  ])('%s', (_name, err, label) => {
    const onAction = vi.fn();
    showFriendlyError(err as never, { onAction });
    const action = lastAction();
    expect(action.label).toBe(label);
    action.onClick();
    expect(onAction).not.toHaveBeenCalled();
    if (label === 'OK') expect(toast.dismiss).toHaveBeenCalledWith('app-error');
    if (label === 'Sign in') expect(href()).toBe('/login');
    if (label === 'Choose file') expect(href()).toBe('/banking?choose=1');
    if (label === 'Open it') expect(href()).toBe('/banking#bank-files');
    if (label === 'Refresh') expect(reload).toHaveBeenCalledTimes(1);
    if (label === 'See review list' || label === 'Pick one')
      expect(href()).toBe('/exceptions#approve-groups');
    if (label === 'See rows') expect(href()).toBe('/exceptions');
    if (label === 'Pick account') expect(href()).toBe('/banking');
  });

  it('Try again (retryable) runs the caller retry, no navigation', () => {
    const onAction = vi.fn();
    showFriendlyError(new Error('failed to fetch'), { onAction });
    const action = lastAction();
    expect(action.label).toBe('Try again');
    action.onClick();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(href()).toBe('http://localhost/exceptions');
    expect(reload).not.toHaveBeenCalled();
  });

  it('dedupe: caller Try again replaces default toast; caller retry for OK does not', () => {
    showFriendlyError(new Error('failed to fetch'));
    const onAction = vi.fn();
    expect(showFriendlyError(new Error('failed to fetch'), { onAction })).toBe(true);
    lastAction().onClick();
    expect(onAction).toHaveBeenCalledTimes(1);

    resetErrorDedupe();
    showFriendlyError({ status: 403, message: 'forbidden' });
    expect(showFriendlyError({ status: 403, message: 'forbidden' }, { onAction: vi.fn() })).toBe(
      false,
    );
  });
});

describe('R3-3 stale shown data blocks approve, cleared search included', () => {
  it('groupApproveBlocked: any fetching/placeholder/loading blocks, empty query too', () => {
    expect(groupApproveBlocked({ isFetching: true, topQuery: '' })).toBe(true);
    expect(groupApproveBlocked({ isFetching: true, topQuery: 'DUITNOW' })).toBe(true);
    expect(groupApproveBlocked({ isFetching: false, isPlaceholderData: true, topQuery: '' })).toBe(
      true,
    );
    expect(groupApproveBlocked({ isFetching: false, isLoading: true, topQuery: '' })).toBe(true);
    expect(
      groupApproveBlocked({
        isFetching: false,
        isPlaceholderData: false,
        isLoading: false,
        topQuery: '',
      }),
    ).toBe(false);
  });

  it('count label while loading cleared search says searching, no stale count', () => {
    const label = searchCountLabel({ search: '', matching: 12, overall: 13779, searching: true });
    expect(label).toMatch(/searching|loading/i);
    expect(label).not.toMatch(/13,779|12/);
    expect(
      searchCountLabel({ search: 'DUITNOW', matching: 12, overall: 13779, searching: true }),
    ).toMatch(/searching/i);
    expect(searchCountLabel({ search: '', matching: 5, overall: 5, searching: false })).toMatch(
      /5 rows/,
    );
  });

  it('list client: one stale flag guards group/batch/modal/Personal/dismiss', () => {
    const list = read('app/(dashboard)/exceptions/_components/exception-list-client.tsx');
    expect(list).toContain('searchPending');
    expect(list).toMatch(/const staleData =[^;]*isPlaceholderData[^;]*isFetching/);
    expect(list).toContain('listStale={staleData}');
    // Every money-moving handler checks stale first.
    for (const handler of [
      'handleBatchApproveHighConfidence',
      'handleOpenBatchApprove',
      'handleOpenBatchDismiss',
      'handleExecuteBatch',
      'handleDismiss',
      'handlePersonal',
      'selectAllHighConfidence',
    ]) {
      const at = list.indexOf(`const ${handler}`);
      expect(at, handler).toBeGreaterThan(-1);
      expect(list.slice(at, at + 400), handler).toMatch(/staleData|blockIfStale/);
    }
    // No direct Personal/approve mutate left in JSX rows.
    expect(list).not.toMatch(/onPersonal=\{\(\) =>\s*resolveMutation\.mutate/);
    expect(list.match(/disabled=\{[^}]*staleData/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    expect(list).toContain('Searching…');
  });

  it('banner + pattern: stale from own query or list blocks, searching label shown', () => {
    const banner = read('app/(dashboard)/exceptions/_components/exception-clusters-banner.tsx');
    expect(banner).toContain('isPlaceholderData');
    expect(banner).toContain('listStale');
    expect(banner).toMatch(/groupApproveBlocked\(\{[^}]*isPlaceholderData/);
    expect(banner).toContain('Searching groups');
    const pattern = read('app/(dashboard)/exceptions/_components/pattern-bulk-card.tsx');
    expect(pattern).toContain('isPlaceholderData');
    expect(pattern).toContain('staleData');
    expect(pattern).toContain('Searching groups');
  });
});

describe('R3-2 approve-groups anchor always rendered + scroll when it appears', () => {
  it('anchor in loading, empty/all-done and loaded returns', () => {
    const list = read('app/(dashboard)/exceptions/_components/exception-list-client.tsx');
    // One anchor element reused by every return path.
    expect(list.match(/id="approve-groups"/g)?.length).toBe(1);
    // definition + loading + empty-loading + 5 empty states + loaded
    expect(list.match(/approveGroupsAnchor/g)?.length).toBe(9);
    expect(list).not.toMatch(/\{approveGroupsAnchor\}\s*\{approveGroupsAnchor\}/);
  });

  it('scrolls to anchor after load and on hash change, not only after 350ms', () => {
    const list = read('app/(dashboard)/exceptions/_components/exception-list-client.tsx');
    expect(list).toContain("window.location.hash !== '#approve-groups'");
    expect(list).toContain('hashchange');
    expect(list).toMatch(/scrollIntoView/);
    const page = read('app/(dashboard)/exceptions/page.tsx');
    expect(page).toContain('searchPending');
  });
});
