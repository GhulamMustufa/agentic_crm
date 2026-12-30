import { Inject, Injectable, Optional } from '@nestjs/common';

import { EmailService, type InvoiceEmailLineItem } from '../../../core/email/email.service';
import {
  ValidationError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../../core/errors/app-error';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../audit/services/audit.service';
import {
  COUNTERPARTY_REPOSITORY_TOKEN,
  type ICounterpartyRepository,
} from '../../counterparties/domain/counterparty.repository.interface';
import { LedgerService } from '../../ledger/services/ledger.service';
import {
  INVOICE_REPOSITORY_TOKEN,
  type IInvoiceRepository,
} from '../domain/invoice.repository.interface';
import {
  type CreateInvoiceInput,
  type UpdateInvoiceInput,
  type RecordPaymentInput,
  type VoidInvoiceInput,
  type SendInvoiceInput,
  createInvoiceSchema,
  updateInvoiceSchema,
  recordPaymentSchema,
  voidInvoiceSchema,
  sendInvoiceSchema,
} from '../dto/invoice.dto';

import type { InvoiceEntity, InvoiceType, InvoiceStatus } from '../domain/invoice.entity';
import type { PaymentEntity } from '../domain/payment.entity';

@Injectable()
export class InvoiceService {
  constructor(
    @Inject(INVOICE_REPOSITORY_TOKEN)
    private readonly invoiceRepo: IInvoiceRepository,
    @Inject(COUNTERPARTY_REPOSITORY_TOKEN)
    private readonly counterpartyRepo: ICounterpartyRepository,
    private readonly ledgerService: LedgerService,
    private readonly auditService: AuditService,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async createInvoice(tenantId: string, rawDto: CreateInvoiceInput): Promise<InvoiceEntity> {
    const parseResult = createInvoiceSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Invoice validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // Verify counterparty
    const counterparty = await this.counterpartyRepo.findById(tenantId, dto.counterpartyId);
    if (!counterparty) {
      throw new NotFoundError('Counterparty', dto.counterpartyId);
    }

    // Deterministic monetary computation for line items
    let subtotalCents = 0n;
    const computedLines = dto.lines.map((line, idx) => {
      // Precision: round quantity to 4 decimal places, calculate exact integer cents
      const quantityUnits = BigInt(Math.round(line.quantity * 10000));
      const lineTotal = (quantityUnits * line.unitCostCents) / 10000n;
      subtotalCents += lineTotal;
      return {
        accountId: line.accountId,
        lineNumber: idx + 1,
        description: line.description,
        quantity: line.quantity,
        unitCostCents: line.unitCostCents,
        totalCents: lineTotal,
      };
    });

    const taxCents = dto.taxCents || 0n;
    const totalCents = subtotalCents + taxCents;

    return this.invoiceRepo.createInvoice({
      tenantId,
      counterpartyId: dto.counterpartyId,
      invoiceType: dto.invoiceType,
      invoiceNumber: dto.invoiceNumber,
      issueDate: dto.issueDate,
      dueDate: dto.dueDate,
      currency: (
        dto.currency || (await this.ledgerService.getTenantBaseCurrency(tenantId))
      ).toUpperCase(),
      subtotalCents,
      taxCents,
      totalCents,
      amountDueCents: totalCents,
      lines: computedLines,
    });
  }

  async updateInvoice(
    tenantId: string,
    userId: string,
    invoiceId: string,
    rawDto: UpdateInvoiceInput,
  ): Promise<InvoiceEntity> {
    const existing = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
    if (!existing) {
      throw new NotFoundError('Invoice', invoiceId);
    }

    if (existing.status !== 'DRAFT') {
      throw new UnprocessableEntityError(
        `Cannot edit invoice in status '${existing.status}'. Only DRAFT invoices can be edited. Void the invoice to reverse ledger entries.`,
      );
    }

    const parseResult = updateInvoiceSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Invoice validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // Verify counterparty
    const counterparty = await this.counterpartyRepo.findById(tenantId, dto.counterpartyId);
    if (!counterparty) {
      throw new NotFoundError('Counterparty', dto.counterpartyId);
    }

    // Deterministic monetary computation for line items
    let subtotalCents = 0n;
    const computedLines = dto.lines.map((line, idx) => {
      const quantityUnits = BigInt(Math.round(line.quantity * 10000));
      const lineTotal = (quantityUnits * line.unitCostCents) / 10000n;
      subtotalCents += lineTotal;
      return {
        accountId: line.accountId,
        lineNumber: idx + 1,
        description: line.description,
        quantity: line.quantity,
        unitCostCents: line.unitCostCents,
        totalCents: lineTotal,
      };
    });

    const taxCents = dto.taxCents || 0n;
    const totalCents = subtotalCents + taxCents;

    const updated = await this.invoiceRepo.updateInvoice(tenantId, invoiceId, {
      tenantId,
      counterpartyId: dto.counterpartyId,
      invoiceType: dto.invoiceType,
      invoiceNumber: dto.invoiceNumber,
      issueDate: dto.issueDate,
      dueDate: dto.dueDate,
      currency: (
        dto.currency ||
        existing.currency ||
        (await this.ledgerService.getTenantBaseCurrency(tenantId))
      ).toUpperCase(),
      subtotalCents,
      taxCents,
      totalCents,
      amountDueCents: totalCents,
      lines: computedLines,
    });

    await this.auditService.recordEvent({
      tenantId,
      action: 'INVOICE_UPDATED',
      entityType: 'INVOICE',
      entityId: invoiceId,
      actorType: 'USER',
      actorId: userId,
      newState: {
        totalCents: totalCents.toString(),
        linesCount: computedLines.length,
      },
    });

    return updated;
  }

  async postInvoice(tenantId: string, userId: string, invoiceId: string): Promise<InvoiceEntity> {
    const invoice = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
    if (!invoice) {
      throw new NotFoundError('Invoice', invoiceId);
    }

    if (invoice.status !== 'DRAFT' && invoice.status !== 'APPROVED') {
      throw new UnprocessableEntityError(`Cannot post invoice with status '${invoice.status}'`);
    }

    // Look up required standard accounts
    const arAccount = await this.ledgerService.findAccountByCode(tenantId, '1200');
    const apAccount = await this.ledgerService.findAccountByCode(tenantId, '2010');
    const salesTaxAccount = await this.ledgerService.findAccountByCode(tenantId, '2200');

    if (!arAccount || !apAccount) {
      throw new UnprocessableEntityError(
        'Required control accounts (1200 AR or 2010 AP) not found in Chart of Accounts.',
      );
    }

    let journalEntry;
    if (invoice.invoiceType === 'INVOICE') {
      // Customer Invoice (AR):
      // Debit: Accounts Receivable (1200) for total
      // Credit: Line Revenue Accounts
      // Credit: Sales Tax Payable (2200) if tax > 0
      const lines = [
        {
          accountId: arAccount.id,
          debitCents: invoice.totalCents,
          creditCents: 0n,
          memo: `AR - Invoice ${invoice.invoiceNumber}`,
        },
        ...invoice.lines.map((l) => ({
          accountId: l.accountId,
          debitCents: 0n,
          creditCents: l.totalCents,
          memo: l.description,
        })),
      ];

      if (invoice.taxCents > 0n && salesTaxAccount) {
        lines.push({
          accountId: salesTaxAccount.id,
          debitCents: 0n,
          creditCents: invoice.taxCents,
          memo: `Sales Tax - Invoice ${invoice.invoiceNumber}`,
        });
      }

      journalEntry = await this.ledgerService.postJournalEntry(tenantId, userId, {
        entryDate: invoice.issueDate,
        description: `Customer Invoice ${invoice.invoiceNumber}`,
        sourceType: 'INVOICE',
        sourceId: invoice.id,
        lines,
      });
    } else {
      // Vendor Bill / Expense (AP):
      // Debit: Line Expense Accounts
      // Debit: Sales Tax / Expense if tax > 0
      // Credit: Accounts Payable (2010) for total
      const lines = [
        ...invoice.lines.map((l) => ({
          accountId: l.accountId,
          debitCents: l.totalCents,
          creditCents: 0n,
          memo: l.description,
        })),
      ];

      if (invoice.taxCents > 0n && salesTaxAccount) {
        lines.push({
          accountId: salesTaxAccount.id,
          debitCents: invoice.taxCents,
          creditCents: 0n,
          memo: `Tax - Bill ${invoice.invoiceNumber}`,
        });
      }

      lines.push({
        accountId: apAccount.id,
        debitCents: 0n,
        creditCents: invoice.totalCents,
        memo: `AP - Bill ${invoice.invoiceNumber}`,
      });

      journalEntry = await this.ledgerService.postJournalEntry(tenantId, userId, {
        entryDate: invoice.issueDate,
        description: `Vendor Bill ${invoice.invoiceNumber}`,
        sourceType: 'BILL',
        sourceId: invoice.id,
        lines,
      });
    }

    await this.invoiceRepo.linkJournalEntry(tenantId, invoice.id, journalEntry.id);
    const updated = await this.invoiceRepo.updateInvoiceStatus(tenantId, invoice.id, 'POSTED');

    await this.auditService.recordEvent({
      tenantId,
      action: 'INVOICE_POSTED',
      entityType: 'INVOICE',
      entityId: invoice.id,
      actorType: 'USER',
      actorId: userId,
      newState: {
        status: 'POSTED',
        journalEntryId: journalEntry.id,
        totalCents: invoice.totalCents.toString(),
      },
    });

    return updated;
  }

  /**
   * True when a bank row settled (part of) this invoice. That
   * settlement has no payment allocation, so it shows up only as
   * amount settled beyond the allocated total, or as an approved
   * bank proposal still linked to the invoice. Delete and void
   * share this check so neither can bypass the other.
   */
  private async isBankPaid(
    tenantId: string,
    invoice: InvoiceEntity,
    allocatedCents: bigint,
  ): Promise<boolean> {
    const settledCents = invoice.totalCents - invoice.amountDueCents;
    if (settledCents > allocatedCents) {
      return true;
    }
    if (!this.prisma) {
      return false;
    }
    const proposal = await this.prisma.proposal
      .findFirst({
        where: { tenantId, invoiceId: invoice.id, status: 'APPROVED' },
        select: { id: true },
      })
      .catch(() => null);
    return !!proposal;
  }

  async deleteInvoice(tenantId: string, userId: string, id: string) {
    const inv = await this.invoiceRepo.findInvoiceById(tenantId, id);
    if (!inv) {
      throw new NotFoundError('Invoice', id);
    }
    // Paid/posted invoices can be deleted too, but books must be
    // reversed first so profit/balance return to what they were.
    // History stays: reversal entries are added, nothing is erased
    // from the ledger.
    const allocations = await this.invoiceRepo.listAllocationsForInvoice(tenantId, id);
    const payments = await this.invoiceRepo.listPayments(tenantId, inv.counterpartyId);
    const linkedPayments = payments.filter((pay) =>
      allocations.some((a) => a.paymentId === pay.id),
    );
    for (const pay of linkedPayments) {
      const otherAllocations = (pay.allocations ?? []).filter((a) => a.invoiceId !== id);
      if (otherAllocations.length > 0) {
        throw new UnprocessableEntityError(
          'This payment also pays another invoice, so this invoice cannot be deleted alone. Nothing was changed.',
        );
      }
    }
    const allocatedCents = allocations.reduce((sum, a) => sum + a.allocatedAmountCents, 0n);
    if (await this.isBankPaid(tenantId, inv, allocatedCents)) {
      throw new UnprocessableEntityError(
        'This invoice was paid by a bank row. Undo that bank row in Review first, then delete this invoice. Nothing was changed.',
      );
    }
    // One bulk reversal: entries already REVERSED are skipped, so
    // retrying after a mid-delete failure cannot double-reverse
    // or get stuck.
    const reversals = [
      ...linkedPayments
        .filter((pay) => pay.journalEntryId)
        .map((pay) => ({
          entryId: pay.journalEntryId!,
          reason: `Invoice ${inv.invoiceNumber} deleted: payment reversed`,
          reversalDate: pay.paymentDate,
        })),
      ...(inv.journalEntryId && inv.status !== 'VOID'
        ? [
            {
              entryId: inv.journalEntryId,
              reason: `Invoice ${inv.invoiceNumber} deleted`,
              reversalDate: inv.issueDate,
            },
          ]
        : []),
    ];
    if (reversals.length > 0) {
      await this.ledgerService.reverseJournalEntries(tenantId, userId, reversals);
    }
    const deleted = await this.invoiceRepo.deleteInvoice?.(tenantId, id);
    if (!deleted) {
      throw new UnprocessableEntityError('Could not delete this invoice. Please try again.');
    }
    // Audit is best-effort after the delete: failing here must not
    // report failure for an invoice that is already gone.
    try {
      await this.auditService.recordEvent({
        tenantId,
        action: 'INVOICE_DELETED',
        entityType: 'INVOICE',
        entityId: id,
        actorType: 'USER',
        actorId: userId,
        previousState: { status: inv.status, invoiceNumber: inv.invoiceNumber },
      });
    } catch {
      // Books and delete already done; audit retry is not worth
      // telling the user the delete failed.
    }
    return { deleted: true };
  }
  async recordPayment(
    tenantId: string,
    userId: string,
    rawDto: RecordPaymentInput,
  ): Promise<PaymentEntity> {
    const parseResult = recordPaymentSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Payment validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    // Validate payment account exists
    const paymentAccount = await this.ledgerService.findAccountByCode(tenantId, '1010');
    if (!paymentAccount) {
      throw new UnprocessableEntityError('Default operating cash account (1010) not found');
    }

    const arAccount = await this.ledgerService.findAccountByCode(tenantId, '1200');
    const apAccount = await this.ledgerService.findAccountByCode(tenantId, '2010');

    // 1. Validate allocations against invoices
    let totalAllocated = 0n;
    const validatedInvoices: Array<{ invoice: InvoiceEntity; allocatedCents: bigint }> = [];

    if (dto.allocations && dto.allocations.length > 0) {
      for (const alloc of dto.allocations) {
        const inv = await this.invoiceRepo.findInvoiceById(tenantId, alloc.invoiceId);
        if (!inv) {
          throw new NotFoundError('Invoice', alloc.invoiceId);
        }
        if (
          inv.status !== 'POSTED' &&
          inv.status !== 'PARTIALLY_PAID' &&
          inv.status !== 'APPROVED'
        ) {
          throw new UnprocessableEntityError(
            `Invoice ${inv.invoiceNumber} is in status '${inv.status}' and cannot receive payments.`,
          );
        }
        if (alloc.allocatedAmountCents > inv.amountDueCents) {
          throw new UnprocessableEntityError(
            `Allocation of $${Number(alloc.allocatedAmountCents) / 100} exceeds amount due of $${Number(inv.amountDueCents) / 100} on invoice ${inv.invoiceNumber}`,
          );
        }
        totalAllocated += alloc.allocatedAmountCents;
        validatedInvoices.push({ invoice: inv, allocatedCents: alloc.allocatedAmountCents });
      }

      if (totalAllocated > dto.amountCents) {
        throw new UnprocessableEntityError(
          `Total allocated amount ($${Number(totalAllocated) / 100}) cannot exceed payment amount ($${Number(dto.amountCents) / 100})`,
        );
      }
    }

    // 2. Post Double-Entry Journal Entry
    let journalEntry;
    if (dto.paymentType === 'RECEIPT') {
      // Inbound Customer Payment:
      // Debit: Operating Cash (1010)
      // Credit: Accounts Receivable (1200)
      if (!arAccount) {
        throw new UnprocessableEntityError('AR account (1200) required for receipt');
      }
      journalEntry = await this.ledgerService.postJournalEntry(tenantId, userId, {
        entryDate: dto.paymentDate,
        description: `Customer Payment Receipt - Ref ${dto.referenceNumber || 'N/A'}`,
        sourceType: 'PAYMENT',
        lines: [
          {
            accountId: dto.paymentAccountId,
            debitCents: dto.amountCents,
            creditCents: 0n,
            memo: 'Cash received',
          },
          {
            accountId: arAccount.id,
            debitCents: 0n,
            creditCents: dto.amountCents,
            memo: 'AR settled',
          },
        ],
      });
    } else {
      // Outbound Vendor Disbursement:
      // Debit: Accounts Payable (2010)
      // Credit: Operating Cash (1010)
      if (!apAccount) {
        throw new UnprocessableEntityError('AP account (2010) required for disbursement');
      }
      journalEntry = await this.ledgerService.postJournalEntry(tenantId, userId, {
        entryDate: dto.paymentDate,
        description: `Vendor Payment Disbursement - Ref ${dto.referenceNumber || 'N/A'}`,
        sourceType: 'PAYMENT',
        lines: [
          {
            accountId: apAccount.id,
            debitCents: dto.amountCents,
            creditCents: 0n,
            memo: 'AP settled',
          },
          {
            accountId: dto.paymentAccountId,
            debitCents: 0n,
            creditCents: dto.amountCents,
            memo: 'Cash disbursed',
          },
        ],
      });
    }

    // 3. Persist Payment and Allocations
    const payment = await this.invoiceRepo.createPayment({
      tenantId,
      counterpartyId: dto.counterpartyId,
      paymentAccountId: dto.paymentAccountId,
      paymentType: dto.paymentType,
      paymentDate: dto.paymentDate,
      amountCents: dto.amountCents,
      paymentMethod: dto.paymentMethod,
      referenceNumber: dto.referenceNumber,
      allocations: dto.allocations,
    });

    await this.invoiceRepo.linkPaymentJournalEntry(tenantId, payment.id, journalEntry.id);
    payment.journalEntryId = journalEntry.id;

    // 4. Update Invoices amounts due & status
    for (const item of validatedInvoices) {
      const newAmountDue = item.invoice.amountDueCents - item.allocatedCents;
      await this.invoiceRepo.updateInvoiceAmountDue(tenantId, item.invoice.id, newAmountDue);
      const newStatus = newAmountDue === 0n ? 'PAID' : 'PARTIALLY_PAID';
      await this.invoiceRepo.updateInvoiceStatus(tenantId, item.invoice.id, newStatus);
    }

    // 5. Record Audit Event
    await this.auditService.recordEvent({
      tenantId,
      action: 'PAYMENT_RECORDED',
      entityType: 'PAYMENT',
      entityId: payment.id,
      actorType: 'USER',
      actorId: userId,
      newState: {
        paymentType: payment.paymentType,
        amountCents: payment.amountCents.toString(),
        allocationsCount: payment.allocations.length,
      },
    });

    return payment;
  }

  async voidInvoice(
    tenantId: string,
    userId: string,
    invoiceId: string,
    rawDto: VoidInvoiceInput,
  ): Promise<InvoiceEntity> {
    const parseResult = voidInvoiceSchema.safeParse(rawDto);
    if (!parseResult.success) {
      throw new ValidationError(
        'Void validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const invoice = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
    if (!invoice) {
      throw new NotFoundError('Invoice', invoiceId);
    }

    if (invoice.status === 'VOID') {
      throw new UnprocessableEntityError('Invoice is already void');
    }

    const allocations = await this.invoiceRepo.listAllocationsForInvoice(tenantId, invoiceId);
    // Bank check first: a bank row settles with no allocation, so
    // allocations alone miss it, and in a mixed manual + bank case
    // undoing the bank row is the first step the user must take.
    // Voiding now would reverse the invoice but leave the bank
    // entry recorded against a cancelled invoice.
    const allocatedCents = allocations.reduce((sum, a) => sum + a.allocatedAmountCents, 0n);
    if (await this.isBankPaid(tenantId, invoice, allocatedCents)) {
      throw new UnprocessableEntityError(
        'This invoice was paid by a bank row. Undo that bank row in Review first, then cancel this invoice. Nothing was changed.',
      );
    }
    if (allocations.length > 0) {
      throw new UnprocessableEntityError(
        'Cannot void invoice with existing payments. Reverse allocations first.',
      );
    }

    // If posted, reverse the ledger journal entry
    if (invoice.journalEntryId) {
      // Bulk reversal skips already-REVERSED entries: void retry
      // after a mid-void failure cannot get stuck or double-reverse.
      await this.ledgerService.reverseJournalEntries(tenantId, userId, [
        {
          entryId: invoice.journalEntryId,
          reason: `Invoice ${invoice.invoiceNumber} voided: ${dto.reason}`,
          reversalDate: invoice.issueDate,
        },
      ]);
    }

    const updated = await this.invoiceRepo.updateInvoiceStatus(tenantId, invoice.id, 'VOID');

    await this.auditService.recordEvent({
      tenantId,
      action: 'INVOICE_VOIDED',
      entityType: 'INVOICE',
      entityId: invoice.id,
      actorType: 'USER',
      actorId: userId,
      previousState: { status: invoice.status },
      newState: { status: 'VOID', reason: dto.reason },
    });

    return updated;
  }

  async sendInvoice(
    tenantId: string,
    userId: string,
    invoiceId: string,
    rawDto?: SendInvoiceInput,
  ): Promise<{
    sentTo: string;
    invoiceNumber: string;
    totalAmountCents: string;
    sentAt: string;
  }> {
    const parseResult = sendInvoiceSchema.safeParse(rawDto || {});
    if (!parseResult.success) {
      throw new ValidationError(
        'Send invoice validation failed',
        parseResult.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      );
    }
    const dto = parseResult.data;

    const invoice = await this.invoiceRepo.findInvoiceById(tenantId, invoiceId);
    if (!invoice) {
      throw new NotFoundError('Invoice', invoiceId);
    }

    const counterparty = await this.counterpartyRepo.findById(tenantId, invoice.counterpartyId);
    const customerName =
      counterparty?.legalName || invoice.counterparty?.legalName || 'Valued Customer';

    const recipientEmail = dto.recipientEmail;
    if (!recipientEmail) {
      throw new ValidationError('A recipient email address is required to dispatch this invoice', [
        { field: 'recipientEmail', message: 'Recipient email address must be provided' },
      ]);
    }

    let orgName = 'Agentic Business OS';
    if (this.prisma) {
      try {
        const tenant = await this.prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { legalName: true },
        });
        if (tenant?.legalName) {
          orgName = tenant.legalName;
        }
      } catch {
        // Fallback to default
      }
    }

    const lineItems: InvoiceEmailLineItem[] = invoice.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPriceCents: l.unitCostCents,
      totalCents: l.totalCents,
    }));

    if (this.emailService) {
      await this.emailService.sendInvoiceEmail({
        to: recipientEmail,
        customerName,
        orgName,
        invoiceNumber: invoice.invoiceNumber,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        currency: invoice.currency,
        subtotalCents: invoice.subtotalCents,
        taxCents: invoice.taxCents,
        totalAmountCents: invoice.totalCents,
        lineItems,
        paymentInstructions: dto.paymentInstructions,
      });
    }

    const sentAt = new Date().toISOString();

    await this.auditService.recordEvent({
      tenantId,
      action: 'INVOICE_SENT',
      entityType: 'INVOICE',
      entityId: invoice.id,
      actorType: 'USER',
      actorId: userId,
      newState: {
        invoiceNumber: invoice.invoiceNumber,
        sentTo: recipientEmail,
        totalCents: invoice.totalCents.toString(),
        sentAt,
      },
    });

    return {
      sentTo: recipientEmail,
      invoiceNumber: invoice.invoiceNumber,
      totalAmountCents: invoice.totalCents.toString(),
      sentAt,
    };
  }

  async getInvoiceById(tenantId: string, id: string): Promise<InvoiceEntity | null> {
    return this.invoiceRepo.findInvoiceById(tenantId, id);
  }

  async listInvoices(
    tenantId: string,
    options?: { counterpartyId?: string; type?: InvoiceType; status?: InvoiceStatus },
  ): Promise<InvoiceEntity[]> {
    return this.invoiceRepo.listInvoices(tenantId, options);
  }

  async listPayments(tenantId: string, counterpartyId?: string): Promise<PaymentEntity[]> {
    return this.invoiceRepo.listPayments(tenantId, counterpartyId);
  }
}
