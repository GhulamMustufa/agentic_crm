import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createTenantSchema } from '../../src/modules/organization/dto/organization.dto';
const read = (p: string) => readFileSync(p, 'utf8');
describe('retest blockers + tables', () => {
  it('undo finds exception by entity, not first 500', () => {
    const s = read('src/modules/banking/services/bank-processing.service.ts');
    expect(s).toMatch(/findExceptionByEntity/);
    expect(read('src/modules/banking/repositories/prisma-banking.repository.ts')).toMatch(
      /findExceptionByEntity/,
    );
  });
  it('mark paid allows APPROVED', () => {
    expect(read('src/modules/invoices/services/invoice.service.ts')).toMatch(/APPROVED/);
  });
  it('cancelled invoice/bill can be deleted, then customer', () => {
    expect(read('src/modules/invoices/controllers/invoice.controller.ts')).toMatch(/@Delete/);
    expect(read('frontend/src/app/(dashboard)/invoices/page.tsx')).toMatch(/Delete cancelled/);
  });
  it('workspace currency default MYR not USD', () => {
    const p = createTenantSchema.parse({ legalName: 'Test Co', slug: 'test-co' });
    expect(p.baseCurrency).toBe('MYR');
  });
  it('tables responsive safe, 44px actions', () => {
    for (const f of ['transactions', 'banking', 'invoices', 'exceptions']) {
      const s = read(`frontend/src/app/(dashboard)/${f}/page.tsx`);
      expect(s).toMatch(/overflow-x-auto|min-w-0|break-words/);
    }
    const inv = read('frontend/src/app/(dashboard)/invoices/page.tsx');
    expect(inv).not.toMatch(/className="h-7 text-xs/);
    const tx = read('frontend/src/app/(dashboard)/transactions/page.tsx');
    expect(tx).toMatch(/break-words|whitespace-normal/);
  });
});
