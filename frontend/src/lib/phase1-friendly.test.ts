import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  translateError,
  shouldShowError,
  resetErrorDedupe,
  supportDetails,
} from './friendly-error';
import { categoriesForDirection, categoryLabel } from './categories';
import { NAV_STEPS, EASY_WORDS } from './easy-words';
import { searchCountLabel } from './review-search';
import { WAKE_MESSAGE } from './wake-retry';

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe('Phase 1B friendly errors: one translator, short, safe, next tap', () => {
  const cases: Array<[string, unknown]> = [
    ['raw 500', { status: 500, message: 'Internal server error at https://x.y/z P2002' }],
    ['network', { status: 0, message: 'Failed to fetch' }],
    ['wake', { status: 503, message: 'Service Unavailable' }],
    ['session', { status: 401, message: 'UNAUTHORIZED' }],
    ['empty file', new Error('Invalid request: file is empty')],
    ['wrong type', new Error('Unsupported file type .exe')],
    ['too big', new Error('File too large: exceeds 25 MB limit')],
    ['duplicate file', { status: 409, message: 'This statement was already uploaded' }],
    ['undo nothing', { status: 422, message: 'This row has no approval to undo.' }],
    ['pick category', new Error('Please pick a category for this group first.')],
    ['cannot delete', new Error('Cannot delete: 3 rows use this customer')],
    ['unknown junk', new Error('TypeError: undefined is not a function (stack...)')],
  ];
  it.each(cases)('%s: title <=8 words, body <=20, data-safe, no raw leak', (_name, err) => {
    const t = translateError(err);
    expect(words(t.title)).toBeLessThanOrEqual(8);
    expect(words(t.body)).toBeLessThanOrEqual(20);
    expect(t.body.toLowerCase()).toMatch(/safe|nothing|no rows|still|not changed|kept/);
    const shown = `${t.title} ${t.body}`;
    expect(shown).not.toMatch(/https?:|P2002|TypeError|undefined|stack|500|503|401|422/);
    expect(t.actionLabel).toBeTruthy();
  });

  it('bad file gets Choose file, never useless Retry', () => {
    const t = translateError(new Error('Invalid request: file is empty'));
    expect(t.actionLabel).toMatch(/choose/i);
    expect(t.retryable).toBe(false);
  });

  it('network/wake is retryable with Try again', () => {
    expect(translateError({ status: 0, message: 'Failed to fetch' }).retryable).toBe(true);
    expect(translateError({ status: 503, message: '' }).title).toMatch(/starting/i);
  });

  it('same error deduped for 10 seconds (duplicate Undo toasts)', () => {
    resetErrorDedupe();
    const err = { status: 422, message: 'This row has no approval to undo.' };
    expect(shouldShowError(err, 1_000)).toBe(true);
    expect(shouldShowError(err, 2_000)).toBe(false);
    expect(shouldShowError(err, 11_001)).toBe(true);
  });

  it('support details hide private data, keep code + time', () => {
    const d = supportDetails(
      { status: 500, message: 'boom for ALI BIN ABU RM200 acc 1234567890' },
      new Date('2026-12-31T00:00:00Z'),
    );
    expect(d).toMatch(/ERR-/);
    expect(d).not.toContain('ALI BIN ABU');
    expect(d).not.toContain('1234567890');
  });

  it('wake message is friendly and says data is safe', () => {
    expect(WAKE_MESSAGE.toLowerCase()).toContain('safe');
  });
});

describe('Phase 1 easy words + 4-step menu', () => {
  it('nav follows Upload -> Check -> Approve -> Reports', () => {
    const labels = NAV_STEPS.map((s) => s.label);
    expect(labels.slice(0, 4)).toEqual(['1 · Upload', '2 · Check', '3 · Approve', '4 · Reports']);
  });
  it('rename list present, accountant word small', () => {
    expect(EASY_WORDS.ledger).toContain('All money rows');
    expect(EASY_WORDS.clusters).toContain('Same-name groups');
    expect(EASY_WORDS.reconciliation).toContain('Match with bank');
    expect(EASY_WORDS.trialBalance).toContain('Books balance check');
    expect(EASY_WORDS.category).toContain('What it was for');
    expect(EASY_WORDS.debit).toContain('Money out');
    expect(EASY_WORDS.credit).toContain('Money in');
  });
  it('no bare category codes alone', () => {
    expect(categoryLabel({ code: '4010', name: 'Sales money' })).toBe('Sales money (4010)');
    expect(categoryLabel({ code: '1010', name: 'Bank money' })).toContain('Bank money');
  });
});

describe('Category dropdown: full sensible list both directions', () => {
  it('money in has more than 3 choices, no bank code 1010', () => {
    const inflow = categoriesForDirection('INFLOW');
    expect(inflow.length).toBeGreaterThanOrEqual(5);
    expect(inflow.map((c) => c.code)).not.toContain('1010');
    expect(inflow.every((c) => c.name.length > 3)).toBe(true);
  });
  it('money out has full expense list, no Sales 4010', () => {
    const outflow = categoriesForDirection('OUTFLOW');
    expect(outflow.length).toBeGreaterThanOrEqual(9);
    expect(outflow.map((c) => c.code)).not.toContain('4010');
  });
});

describe('Review search count label', () => {
  it('searching never shows stale overall count as matching', () => {
    expect(
      searchCountLabel({ search: 'DUITNOW', matching: 13779, overall: 13779, searching: true }),
    ).toMatch(/searching/i);
    expect(
      searchCountLabel({ search: 'DUITNOW', matching: 9341, overall: 13779, searching: false }),
    ).toContain('9,341');
    expect(
      searchCountLabel({ search: '', matching: 13779, overall: 13779, searching: false }),
    ).toContain('13,779');
  });
});

describe('No raw server words in screens (source scan)', () => {
  it('dashboard/auth screens never toast raw err.message', () => {
    const root = path.resolve(__dirname, '../app');
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.tsx')) {
          const src = fs.readFileSync(p, 'utf8');
          if (/toast\.error\([^)]*(err|error)[^)]*\.message/.test(src)) bad.push(p);
          if (/toast\.error\(message\)/.test(src)) bad.push(p);
        }
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });
});
