import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('table / row design on mobile', () => {
  it('preview titlebar text is not truncated and money has one US$', () => {
    const src = read('../app/_components/landing/landing-preview.tsx');
    expect(src).not.toContain('USUS$');
    expect(src).not.toMatch(/truncate">\s*Sample picture/);
  });

  it('grouped-rows banner stacks on mobile instead of squeezing text', () => {
    const src = read('../app/_components/landing/landing-preview.tsx');
    expect(src).toContain(
      'flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between',
    );
  });

  it('demo row note uses full width, amount sits in the top row', () => {
    const src = read('../app/demo/demo-client.tsx');
    // amount must not be a full-height flex sibling squeezing the text column
    expect(src).toContain('data-demo-amount');
    expect(src.indexOf('data-demo-amount')).toBeLessThan(src.indexOf('transaction.note'));
  });

  it('pricing and auth links are at least 44px tap targets', () => {
    const pricing = read('../app/_components/landing/landing-pricing.tsx');
    expect(pricing).toContain('min-h-11');
    const register = read('../app/(auth)/register/page.tsx');
    expect(register).toMatch(
      /min-h-11[^"]*"[^>]*>\s*Terms of Service|Terms of Service[\s\S]{0,80}min-h-11|min-h-11[\s\S]{0,200}Terms of Service/,
    );
  });
});
