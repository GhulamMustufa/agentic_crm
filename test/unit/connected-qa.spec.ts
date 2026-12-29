import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import {
  getFreePlanUsage,
  isSampleStatement,
} from '../../src/modules/banking/services/free-plan-limit';
import { createInvoiceSchema } from '../../src/modules/invoices/dto/invoice.dto';

const read = (p: string) => readFileSync(p, 'utf8');

describe('connected QA P1', () => {
  it('sample uploads never count quota', () => {
    expect(isSampleStatement('sample-good.csv')).toBe(true);
    expect(isSampleStatement('sample-messy.csv')).toBe(true);
    expect(isSampleStatement('maybank-dec.csv')).toBe(false);
    const now = new Date();
    const usage = getFreePlanUsage(
      [
        {
          tenantId: 't',
          fileName: 'statement.csv',
          fileSha256: 'x',
          status: 'PARSED',
          createdAt: now,
          metadata: { isSample: true },
        } as never,
      ],
      't',
      now,
    );
    expect(usage.used).toBe(0);
  });

  it('bank fee debits fee expense, credits cash; receipt debits cash credits AR', async () => {
    const svc = new AiAccountantService({} as never);
    const accounts = [
      { id: 'cash', accountCode: '1010', classification: 'ASSET' },
      { id: 'ar', accountCode: '1200', classification: 'ASSET' },
      { id: 'ap', accountCode: '2010', classification: 'LIABILITY' },
      { id: 'cogs', accountCode: '5010', classification: 'EXPENSE' },
      { id: 'ga', accountCode: '6010', classification: 'EXPENSE' },
      { id: 'fee', accountCode: '6030', classification: 'EXPENSE' },
      { id: 'rev', accountCode: '4010', classification: 'REVENUE' },
    ] as never[];
    const knowledge = {
      bankAccount: { id: 'b', ledgerAccountId: 'cash', accountName: 'Main' },
      otherBankAccounts: [],
      counterparties: [],
      openInvoices: [
        {
          id: 'inv1',
          invoiceNumber: 'INV-001',
          invoiceType: 'INVOICE',
          amountDueCents: 150000n,
          counterpartyId: 'cp1',
        },
      ],
      accounts,
    } as never;
    const fee = await svc.evaluateTransaction(
      't',
      { rawDescription: 'SAMPLE Bank fee', amountCents: -500n } as never,
      knowledge,
    );
    expect(fee.suggestedDebitAccountId).toBe('fee');
    expect(fee.suggestedCreditAccountId).toBe('cash');
    const receipt = await svc.evaluateTransaction(
      't',
      { rawDescription: 'SAMPLE Client payment invoice 001', amountCents: 150000n } as never,
      knowledge,
    );
    expect(receipt.suggestedDebitAccountId).toBe('cash');
    expect(receipt.suggestedCreditAccountId).toBe('ar');
    expect(receipt.suggestedInvoiceId).toBe('inv1');
  });

  it('invoice currency has no USD default (workspace currency decides)', () => {
    const parsed = createInvoiceSchema.parse({
      counterpartyId: '00000000-0000-4000-8000-000000000001',
      invoiceType: 'INVOICE',
      invoiceNumber: 'INV-1',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      lines: [
        {
          accountId: '00000000-0000-4000-8000-000000000002',
          description: 'Work',
          unitCostCents: 100,
        },
      ],
    });
    expect(parsed.currency).toBeUndefined();
  });

  it('UI: mark paid, supplier bill, undo approval, server search, fresh dashboard', () => {
    const invoices = read('frontend/src/app/(dashboard)/invoices/page.tsx');
    expect(invoices).toMatch(/Mark paid/);
    expect(invoices).toMatch(/Create supplier bill/);
    expect(invoices).not.toMatch(/currency: 'USD',/);
    const tx = read('frontend/src/app/(dashboard)/transactions/page.tsx');
    expect(tx).toMatch(/Undo approval/);
    const hooks = read('frontend/src/hooks/use-dashboard-queries.ts');
    expect(hooks).toMatch(/search/);
    const banking = read('src/modules/banking/services/bank-processing.service.ts');
    expect(banking).toMatch(/Choose which bank account/);
    expect(banking).toMatch(/Sample Bank Account/);
  });
});
