import { describe, expect, it } from 'vitest';

import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InvoiceService } from '../../src/modules/invoices/services/invoice.service';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

/**
 * Gold tests round 3: void (cancel) must block bank-paid invoices
 * the same way delete already does. A bank row settles an invoice
 * with no payment allocation, so checking allocations alone let
 * void reverse the invoice while the bank entry stayed recorded
 * against it — books no longer matched the bank row.
 */

async function setup(prisma?: unknown) {
  const audit = new AuditService(new InMemoryAuditRepository());
  const ledger = new LedgerService(new InMemoryLedgerRepository(), audit);
  const invoiceRepo = new InMemoryInvoiceRepository();
  const cpRepo = new InMemoryCounterpartyRepository();
  const svc = new InvoiceService(invoiceRepo, cpRepo, ledger, audit, undefined, prisma as never);
  const tenantId = 'tenant-void-r3';
  await ledger.seedStandardChartOfAccounts(tenantId);
  const cp = await cpRepo.create({
    tenantId,
    type: 'CUSTOMER',
    legalName: 'Ali Trading',
    normalizedName: 'ali trading',
    paymentTermsDays: 30,
  } as never);
  const sales = await ledger.findAccountByCode(tenantId, '4010');
  const cash = await ledger.findAccountByCode(tenantId, '1010');
  const inv = await svc.createInvoice(tenantId, {
    counterpartyId: cp.id,
    invoiceType: 'INVOICE',
    invoiceNumber: 'INV-VOID-R3',
    issueDate: '2026-12-01',
    dueDate: '2026-12-31',
    currency: 'MYR',
    lines: [{ accountId: sales!.id, description: 'Work', quantity: 1, unitCostCents: 10000n }],
  } as never);
  await svc.postInvoice(tenantId, 'u1', inv.id);
  return { audit, ledger, invoiceRepo, cpRepo, svc, tenantId, cp, cash: cash!, inv };
}

describe('void invoice: bank-paid blocker (round 3)', () => {
  it('fully bank-paid (no allocation): void blocked, nothing reversed', async () => {
    const { svc, invoiceRepo, ledger, tenantId, inv } = await setup();
    // Bank row settled it directly: due 0 / PAID, no allocation.
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 0n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PAID');

    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/paid by a bank row.*undo.*Review.*nothing was changed/i);

    const after = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(after?.status).toBe('PAID');
    expect(after?.amountDueCents).toBe(0n);
    // Invoice journal NOT reversed: books unchanged.
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(10000n);
    expect(tb.totalCreditCents).toBe(10000n);
  });

  it('partially bank-paid: void blocked, nothing reversed', async () => {
    const { svc, invoiceRepo, ledger, tenantId, inv } = await setup();
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 4000n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PARTIALLY_PAID');

    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/bank row/i);

    const after = await invoiceRepo.findInvoiceById(tenantId, inv.id);
    expect(after?.status).toBe('PARTIALLY_PAID');
    expect(after?.amountDueCents).toBe(4000n);
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(10000n);
  });

  it('manual payment + bank top-up: bank step named first', async () => {
    const { svc, invoiceRepo, tenantId, cp, cash, inv } = await setup();
    await svc.recordPayment(tenantId, 'u1', {
      counterpartyId: cp.id,
      paymentAccountId: cash.id,
      paymentType: 'RECEIPT',
      paymentDate: '2026-12-02',
      amountCents: 4000n,
      paymentMethod: 'CASH',
      allocations: [{ invoiceId: inv.id, allocatedAmountCents: 4000n }],
    } as never);
    // Bank row settled the remaining 6000 with no allocation.
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 0n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PAID');

    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/paid by a bank row.*undo/i);
    expect((await invoiceRepo.findInvoiceById(tenantId, inv.id))?.status).toBe('PAID');
  });

  it('approved bank proposal linked (due not yet moved): void blocked', async () => {
    const prisma = {
      proposal: { findFirst: async () => ({ id: 'proposal-1' }) },
    };
    const { svc, invoiceRepo, tenantId, inv } = await setup(prisma);
    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/bank row/i);
    expect((await invoiceRepo.findInvoiceById(tenantId, inv.id))?.status).toBe('POSTED');
  });

  it('after bank row undone (due restored): void works and reverses', async () => {
    const { svc, invoiceRepo, ledger, tenantId, inv } = await setup();
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 0n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'PAID');
    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/bank row/i);

    // Undo in Review restores the full amount due / POSTED.
    await invoiceRepo.updateInvoiceAmountDue(tenantId, inv.id, 10000n);
    await invoiceRepo.updateInvoiceStatus(tenantId, inv.id, 'POSTED');
    const voided = await svc.voidInvoice(tenantId, 'u1', inv.id, {
      reason: 'Wrong invoice',
    });
    expect(voided.status).toBe('VOID');
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(0n);
    expect(tb.totalCreditCents).toBe(0n);
  });

  it('unpaid posted invoice: void still works (no false block)', async () => {
    const { svc, ledger, tenantId, inv } = await setup();
    const voided = await svc.voidInvoice(tenantId, 'u1', inv.id, {
      reason: 'Duplicate',
    });
    expect(voided.status).toBe('VOID');
    const tb = await ledger.getTrialBalance(tenantId);
    expect(tb.totalDebitCents).toBe(0n);
  });

  it('manual-only payment: void still blocked', async () => {
    const { svc, tenantId, cp, cash, inv } = await setup();
    await svc.recordPayment(tenantId, 'u1', {
      counterpartyId: cp.id,
      paymentAccountId: cash.id,
      paymentType: 'RECEIPT',
      paymentDate: '2026-12-02',
      amountCents: 10000n,
      paymentMethod: 'CASH',
      allocations: [{ invoiceId: inv.id, allocatedAmountCents: 10000n }],
    } as never);
    await expect(
      svc.voidInvoice(tenantId, 'u1', inv.id, { reason: 'Wrong invoice' }),
    ).rejects.toThrow(/payments/i);
  });
});
