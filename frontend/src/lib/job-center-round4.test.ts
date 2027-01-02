import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { jobKey } from './job-center';

/** Reviewer round 4 BLOCK (words) + cheap LOWs: written first, run red, then fixed. */

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

const HONEST =
  /delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again/i;
// The dishonest promise: an assign/review tap that does not exist.
const DISHONEST =
  /then review|assign[^.'"]*first|add (the|a bank) account first|assign it to a bank account/i;

describe('BLOCK honest needs-account words: review card + exceptions api', () => {
  it('review card says delete copy / choose account / upload again, links to history', () => {
    const src = read('frontend/src/app/(dashboard)/exceptions/_components/review-card.tsx');
    expect(src).toMatch(HONEST);
    expect(src).toMatch(/href="\/banking#bank-files"/);
    expect(src).not.toMatch(DISHONEST);
  });

  it('exceptions api says delete copy / choose account / upload again', () => {
    const src = read('frontend/src/lib/api/exceptions.ts');
    expect(src).toMatch(HONEST);
    expect(src).not.toMatch(DISHONEST);
    expect(src).not.toMatch(/which bank account does this statement belong to/i);
  });

  it('server exception reason feeding the api is honest too', () => {
    const src = read('src/modules/banking/services/bank-processing.service.ts');
    expect(src).not.toMatch(/review and assign manually/i);
    expect(src).toMatch(/reason: NEEDS_BANK_ACCOUNT_MESSAGE/);
  });
});

describe('LOW history hint not hidden by bankDetected', () => {
  it('needs-account hint branch comes before the bankDetected-only branch', () => {
    const src = read('frontend/src/app/(dashboard)/banking/page.tsx');
    const hint = src.indexOf('No bank account yet');
    const detectedOnly = src.indexOf(') : stmt.bankDetected ? (');
    expect(hint).toBeGreaterThan(-1);
    expect(detectedOnly).toBeGreaterThan(-1);
    // A Needs Review copy with a detected bank name must still show
    // the delete/choose/upload hint, not just the bank name.
    expect(hint).toBeLessThan(detectedOnly);
  });
});

describe('LOW toast/prev/busy keyed by kind:id', () => {
  it('jobKey separates same id across kinds', () => {
    expect(jobKey({ kind: 'statement', id: 'x' })).toBe('statement:x');
    expect(jobKey({ kind: 'clear', id: 'x' })).toBe('clear:x');
    expect(jobKey({ kind: 'statement', id: 'x' })).not.toBe(jobKey({ kind: 'clear', id: 'x' }));
  });

  it('bell toast, prev map and busy all use jobKey', () => {
    const src = read('frontend/src/components/shared/job-center.tsx');
    expect(src).toMatch(/prevRef\.current\.get\(jobKey\(job\)\)/);
    expect(src).toMatch(/\[jobKey\(j\), j\.status\]/);
    expect(src).toMatch(/busyRef\.current\.has\(jobKey\(job\)\)/);
    expect(src).toMatch(/busyKey === jobKey\(job\)/);
    expect(src).not.toMatch(/id: `job-\$\{job\.id\}`/);
    expect(src.match(/id: `job-\$\{jobKey\(job\)\}`/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('banking statement toasts use the same kind:id toast id as the bell', () => {
    const src = read('frontend/src/app/(dashboard)/banking/page.tsx');
    expect(src).not.toMatch(/id: `job-\$\{jobId\}`/);
    expect(src.match(/id: `job-statement:\$\{jobId\}`/g)?.length).toBeGreaterThanOrEqual(7);
  });
});
