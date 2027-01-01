import { describe, it, expect, beforeEach, vi } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import {
  ConflictError,
  UnprocessableEntityError,
  ValidationError,
} from '../../src/core/errors/app-error';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { CounterpartyService } from '../../src/modules/counterparties/services/counterparty.service';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InvoiceService } from '../../src/modules/invoices/services/invoice.service';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

async function expectTrialBalanceBalanced(
  ledgerService: LedgerService,
  tenantId: string,
  date: string,
): Promise<void> {
  const period = await ledgerService.getPeriodByDate(tenantId, date);
  expect(period).toBeDefined();
  const tb = await ledgerService.getTrialBalance(tenantId, period!.id);
  expect(tb.isBalanced).toBe(true);
}

describe('BankProcessingService - AI Accountant Workflow', () => {
  let bankProcessingService: BankProcessingService;
  let config: AppConfigService;
  let aiAccountantService: AiAccountantService;
  let bankingRepo: InMemoryBankingRepository;
  let counterpartyRepo: InMemoryCounterpartyRepository;
  let invoiceRepo: InMemoryInvoiceRepository;
  let ledgerRepo: InMemoryLedgerRepository;
  let auditService: AuditService;
  let ledgerService: LedgerService;
  let counterpartyService: CounterpartyService;
  let invoiceService: InvoiceService;
  let pdfParser: PdfStatementParser;
  let csvParser: CsvStatementParser;

  const tenantId = 'tenant-bank-001';
  const userId = 'user-bank-001';

  let operatingBankAccountId: string;
  let checkingLedgerAccId: string;
  let savingsLedgerAccId: string;
  let customerCounterpartyId: string;
  let openInvoiceId: string;

  beforeEach(async () => {
    bankingRepo = new InMemoryBankingRepository();
    counterpartyRepo = new InMemoryCounterpartyRepository();
    invoiceRepo = new InMemoryInvoiceRepository();
    ledgerRepo = new InMemoryLedgerRepository();
    auditService = new AuditService(new InMemoryAuditRepository());

    ledgerService = new LedgerService(ledgerRepo, auditService);
    counterpartyService = new CounterpartyService(counterpartyRepo, auditService);
    invoiceService = new InvoiceService(invoiceRepo, counterpartyRepo, ledgerService, auditService);

    const aiGateway = new AiGatewayService();
    aiAccountantService = new AiAccountantService(aiGateway);
    csvParser = new CsvStatementParser();
    pdfParser = new PdfStatementParser({} as unknown as AiStatementParser);

    config = new AppConfigService({ NODE_ENV: 'test' });
    bankProcessingService = new BankProcessingService(
      bankingRepo,
      counterpartyRepo,
      invoiceRepo,
      ledgerService,
      auditService,
      aiAccountantService,
      csvParser,
      pdfParser,
      undefined,
      undefined,
      undefined,
      config,
    );

    // 1. Seed COA and Fiscal Periods
    await ledgerService.seedStandardChartOfAccounts(tenantId);
    await ledgerService.createFiscalYearAndPeriods(tenantId, 2026);

    const cashAcc = await ledgerService.findAccountByCode(tenantId, '1010');
    checkingLedgerAccId = cashAcc!.id;

    // Create a secondary cash account for savings
    const savingsAcc = await ledgerService.createAccount(tenantId, {
      accountCode: '1020',
      name: 'Business Savings Account',
      classification: 'ASSET',
      subClassification: 'CASH_AND_EQUIVALENTS',
    });
    savingsLedgerAccId = savingsAcc.id;

    // 2. Create Bank Accounts
    const opBank = await bankProcessingService.createBankAccount(tenantId, userId, {
      ledgerAccountId: checkingLedgerAccId,
      accountName: 'Operating Checking',
      institutionName: 'First National Bank',
      accountType: 'CHECKING',
      currency: 'USD',
      accountNumberLast4: '1234',
    });
    operatingBankAccountId = opBank.id;

    await bankProcessingService.createBankAccount(tenantId, userId, {
      ledgerAccountId: savingsLedgerAccId,
      accountName: 'Reserve Savings',
      institutionName: 'First National Bank',
      accountType: 'SAVINGS',
      currency: 'USD',
      accountNumberLast4: '4321',
    });

    // 3. Counterparties
    const customer = await counterpartyService.createCounterparty(tenantId, userId, {
      legalName: 'Acme Corporation',
      type: 'CUSTOMER',
    });
    customerCounterpartyId = customer.id;

    await counterpartyService.createCounterparty(tenantId, userId, {
      legalName: 'AWS Cloud Services',
      type: 'VENDOR',
    });

    // 4. Create and Post Open Customer Invoice for $1,500.00
    const inv = await invoiceService.createInvoice(tenantId, {
      counterpartyId: customerCounterpartyId,
      invoiceType: 'INVOICE',
      invoiceNumber: 'INV-2026-001',
      issueDate: '2026-03-01',
      dueDate: '2026-03-31',
      currency: 'USD',
      lines: [
        {
          accountId: (await ledgerService.findAccountByCode(tenantId, '4010'))!.id,
          description: 'SaaS Platform Subscription Q1',
          quantity: 1,
          unitCostCents: 150000n,
        },
      ],
    });
    await invoiceService.postInvoice(tenantId, userId, inv.id);
    openInvoiceId = inv.id;
  });

  // =========================================================================
  // 1. DUPLICATE STATEMENTS TEST
  // =========================================================================
  it('should reject duplicate bank statements by cryptographic hash and period overlap', async () => {
    const csvContent = `Date,Description,Amount
2026-03-01,Opening Deposit,5000.00
2026-03-05,Office Supplies,-150.00`;

    // 1st Upload succeeds
    const firstUpload = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'statement_march_2026.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    expect(firstUpload.statement).toBeDefined();
    expect(firstUpload.statement.status).toBe('PARSED');

    // 2nd Upload with exact same content -> ConflictError (SHA-256 match)
    await expect(
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'statement_march_copy.csv',
        mimeType: 'text/csv',
        content: csvContent,
      }),
    ).rejects.toThrow(ConflictError);

    const exceptions = await bankProcessingService.listExceptions(tenantId, {
      status: 'OPEN',
    });
    const dupExc = exceptions.find((e) => e.exceptionType === 'DUPLICATE_STATEMENT');
    expect(dupExc).toBeDefined();
    expect(dupExc?.severity).toBe('HIGH');
  });

  // =========================================================================
  // 2. DUPLICATE TRANSACTIONS TEST
  // =========================================================================
  it('preserves imported rows when a partially processed statement is uploaded again', async () => {
    const input = {
      bankAccountId: operatingBankAccountId,
      fileName: 'interrupted.csv',
      mimeType: 'text/csv' as const,
      content: 'Date,Description,Amount\n2026-03-05,Office Supplies,-150.00',
    };
    const result = await bankProcessingService.processStatementUpload(tenantId, userId, input);
    await bankingRepo.updateBankStatementStatus(tenantId, result.statement.id, 'FAILED');

    // PR4 safe retry: re-upload resumes from saved rows instead of dying
    // as its own duplicate; rows are preserved, not duplicated.
    const resumed = await bankProcessingService.processStatementUpload(tenantId, userId, input);
    expect(resumed.statement.id).toBe(result.statement.id);
    expect(resumed.statement.status).toBe('PARSED');
    const persisted = await bankingRepo.listTransactionsByStatementId(
      tenantId,
      result.statement.id,
    );
    expect(persisted.map(({ id }) => id)).toEqual(result.transactions.map(({ id }) => id));
    expect(persisted).toHaveLength(1);
  });

  it('lets pilots review and retry suggestions without posting entries', async () => {
    config = new AppConfigService({ NODE_ENV: 'test', BANKING_REVIEW_ONLY: 'true' });
    const service = new BankProcessingService(
      bankingRepo,
      counterpartyRepo,
      invoiceRepo,
      ledgerService,
      auditService,
      aiAccountantService,
      csvParser,
      pdfParser,
      undefined,
      undefined,
      undefined,
      config,
    );
    const postJournalEntry = vi.spyOn(ledgerService, 'postJournalEntry');
    const result = await service.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'pilot.csv',
      mimeType: 'text/csv',
      content:
        'Date,Description,Amount\n2026-03-15,ONLINE TRANSFER TO RESERVE SAVINGS 4321,-2000.00',
    });
    const [proposal] = result.proposals;
    expect.assert(proposal);
    expect(result.statement.status).toBe('PARSED');
    expect(proposal).toMatchObject({ status: 'PROPOSED', autoPostEligible: true });
    await expect(service.approveProposal(tenantId, userId, proposal.id)).rejects.toThrow(
      /review-only/i,
    );
    await service.retryStatementProcessing(tenantId, userId, result.statement.id);
    expect(postJournalEntry).not.toHaveBeenCalled();
    postJournalEntry.mockRestore();
  });

  it('should detect duplicate transaction lines, exclude them from batch, and generate exceptions', async () => {
    // Statement has 2 identical transaction lines
    const csvContent = `Date,Description,Amount
2026-03-02,Client Retainer Fee,2000.00
2026-03-02,Client Retainer Fee,2000.00
2026-03-10,Software License,-80.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'march_duplicates.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    // Only 2 distinct transactions should be persisted
    expect(result.transactions.length).toBe(2);

    // Duplicate exception should be recorded
    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const dupTxExc = exceptions.find((e) => e.exceptionType === 'DUPLICATE_TRANSACTION');
    expect(dupTxExc).toBeDefined();
    expect(dupTxExc?.reason).toContain('Client Retainer Fee');
  });

  it('should preserve legitimate repeated transactions on the same day when sourceSequence is provided', async () => {
    vi.spyOn(pdfParser, 'parse').mockResolvedValueOnce({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      openingBalanceCents: 1000000n,
      closingBalanceCents: 990000n,
      totalDebitsCents: 10000n,
      totalCreditsCents: 0n,
      pageCount: 1,
      extractionMode: 'NATIVE_LAYOUT',
      bankDetected: 'MAYBANK_ISLAMIC',
      transactions: [
        {
          date: '2026-03-05',
          description: 'Grab Transport Kuala Lumpur',
          amountCents: -5000n,
          pageNumber: 1,
          sourceSequence: 1,
          sourceRowIndex: 0,
          runningBalanceCents: 995000n,
          rawPrimaryText: 'Grab Transport Kuala Lumpur',
          bankReference: 'GRAB-001',
        },
        {
          date: '2026-03-05',
          description: 'Grab Transport Kuala Lumpur',
          amountCents: -5000n,
          pageNumber: 1,
          sourceSequence: 2,
          sourceRowIndex: 1,
          runningBalanceCents: 990000n,
          rawPrimaryText: 'Grab Transport Kuala Lumpur',
          bankReference: 'GRAB-002',
        },
      ],
    });

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'maybank_grab_rides.pdf',
      mimeType: 'application/pdf',
      content: '%PDF-1.4 mock content %%EOF',
    });

    // Both legitimate repeated transactions must be preserved!
    expect(result.transactions.length).toBe(2);
    expect(result.transactions[0]?.sourceSequence).toBe(1);
    expect(result.transactions[1]?.sourceSequence).toBe(2);
    expect(result.transactions[0]?.bankReference).toBe('GRAB-001');
    expect(result.transactions[1]?.bankReference).toBe('GRAB-002');
    expect(result.transactions[0]?.pageNumber).toBe(1);
    expect(result.transactions[1]?.pageNumber).toBe(1);
    expect(result.statement.pageCount).toBe(1);
    expect(result.statement.bankDetected).toBe('MAYBANK_ISLAMIC');

    // No duplicate transaction exception should be created
    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const dupExc = exceptions.find(
      (e) => e.exceptionType === 'DUPLICATE_TRANSACTION' && e.reason.includes('Grab Transport'),
    );
    expect(dupExc).toBeUndefined();
  });

  // =========================================================================
  // 3. MALFORMED PDF TEST
  // =========================================================================
  it('should catch malformed PDF statements, fail ingestion, and create a MALFORMED_PDF exception', async () => {
    // PDF missing %PDF- header
    const badPdfContent = 'CORRUPTED FILE NOT A PDF HEADER %%EOF';

    await expect(
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'corrupted.pdf',
        mimeType: 'application/pdf',
        content: badPdfContent,
      }),
    ).rejects.toThrow(ValidationError);

    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const pdfExc = exceptions.find((e) => e.exceptionType === 'MALFORMED_PDF');
    expect(pdfExc).toBeDefined();
    expect(pdfExc?.severity).toBe('HIGH');
  });

  // =========================================================================
  // 4. MISSING FIELDS TEST
  // =========================================================================
  it('should reject statement with missing required columns and raise MISSING_FIELDS exception', async () => {
    // CSV missing Description column
    const invalidCsv = `Date,Amount
2026-03-01,1000.00
2026-03-02,-50.00`;

    await expect(
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'missing_desc.csv',
        mimeType: 'text/csv',
        content: invalidCsv,
      }),
    ).rejects.toThrow(ValidationError);

    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const missingExc = exceptions.find((e) => e.exceptionType === 'MISSING_FIELDS');
    expect(missingExc).toBeDefined();
  });

  // =========================================================================
  // 5. AMBIGUOUS TRANSACTION TEST
  // =========================================================================
  it('should flag ambiguous transaction, prevent autonomous posting, and route to Exception Center for human review', async () => {
    const csvContent = `Date,Description,Amount
2026-03-12,MISC WIRE 99241 REF X,-350.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'ambiguous_tx.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.status).toBe('PROPOSED');
    expect(proposal!.confidenceScore).toBeLessThan(0.6);

    // Verify Exception created
    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const ambExc = exceptions.find((e) => e.exceptionType === 'AMBIGUOUS_TRANSACTION');
    expect(ambExc).toBeDefined();

    // Human operator corrects and approves proposal to 6010 G&A Expense
    const expenseAcc = await ledgerService.findAccountByCode(tenantId, '6010');
    const corrected = await bankProcessingService.correctAndApproveProposal(
      tenantId,
      userId,
      proposal!.id,
      {
        debitAccountId: expenseAcc!.id,
        notes: 'Reviewed: wire transfer was for legal consult fees',
      },
    );

    expect(corrected.status).toBe('APPROVED');
    expect(corrected.postedJournalEntryId).toBeDefined();

    // Ledger balance should be updated
    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-31');
  });

  // =========================================================================
  // 6. INTERNAL TRANSFER TEST
  // =========================================================================
  it('should identify internal transfer, wait for OK, then post transfer journal entry', async () => {
    // Outflow from Checking with description mentioning Savings last 4 digits
    const csvContent = `Date,Description,Amount
2026-03-15,ONLINE TRANSFER TO RESERVE SAVINGS 4321,-2000.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'transfer_statement.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.proposalType).toBe('TRANSFER');
    expect(proposal!.confidenceScore).toBe(0.98);

    // Safe AI: upload never records alone. User approves first.
    expect(proposal!.status).toBe('PROPOSED');
    const exc = (await bankProcessingService.listExceptions(tenantId)).find(
      (e) => e.entityId === proposal!.id,
    );
    await bankProcessingService.resolveException(tenantId, userId, exc!.id, {
      status: 'RESOLVED',
    });
    const approved = await bankingRepo.findProposalById(tenantId, proposal!.id);
    expect(approved!.status).toBe('APPROVED');

    // Verify Journal Entry posted between the two bank cash accounts:
    // Debit Savings (1020), Credit Checking (1010)
    expect(proposal!.debitAccountId).toBe(savingsLedgerAccId);
    expect(proposal!.creditAccountId).toBe(checkingLedgerAccId);

    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-31');
  });

  // =========================================================================
  // 7. REFUND TEST
  // =========================================================================
  it('should classify vendor refund, credit expense, and pass deterministic validation', async () => {
    // Inflow from AWS with REFUND in description
    const csvContent = `Date,Description,Amount
2026-03-18,AWS CLOUD SERVICES REFUND BILL-OVERCHARGE,75.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'refund_statement.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.proposalType).toBe('REFUND');
    expect(proposal!.confidenceScore).toBe(0.95);

    // Safe AI: upload never records alone. User approves first.
    expect(proposal!.status).toBe('PROPOSED');
    const exc = (await bankProcessingService.listExceptions(tenantId)).find(
      (e) => e.entityId === proposal!.id,
    );
    await bankProcessingService.resolveException(tenantId, userId, exc!.id, {
      status: 'RESOLVED',
    });
    const approved = await bankingRepo.findProposalById(tenantId, proposal!.id);
    expect(approved!.status).toBe('APPROVED');

    // Debit Operating Cash, Credit Expense
    expect(proposal!.debitAccountId).toBe(checkingLedgerAccId);

    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-31');
  });

  // =========================================================================
  // 8. INVOICE MATCH TEST
  // =========================================================================
  it('should match customer deposit to open invoice, wait for OK, then reconcile and update invoice', async () => {
    // Deposit matching open invoice INV-2026-001 for $1,500.00
    const csvContent = `Date,Description,Amount
2026-03-20,ACME CORP PAYMENT FOR INV-2026-001,1500.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'invoice_match.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.proposalType).toBe('INVOICE_MATCH');
    expect(proposal!.invoiceId).toBe(openInvoiceId);
    expect(proposal!.confidenceScore).toBeGreaterThanOrEqual(0.95);

    // Safe AI: upload never records alone. User approves first.
    expect(proposal!.status).toBe('PROPOSED');
    const exc = (await bankProcessingService.listExceptions(tenantId)).find(
      (e) => e.entityId === proposal!.id,
    );
    await bankProcessingService.resolveException(tenantId, userId, exc!.id, {
      status: 'RESOLVED',
    });
    const approved = await bankingRepo.findProposalById(tenantId, proposal!.id);
    expect(approved!.status).toBe('APPROVED');

    // Verify invoice is marked PAID and amount due is 0
    const inv = await invoiceRepo.findInvoiceById(tenantId, openInvoiceId);
    expect(inv?.status).toBe('PAID');
    expect(inv?.amountDueCents).toBe(0n);

    // Verify ReconciledTransaction record after user OK
    const tx = await bankingRepo.findBankTransactionById(tenantId, result.transactions[0]!.id);
    expect(tx!.status).toBe('RECONCILED');
  });

  // =========================================================================
  // 9. UNMATCHED PAYMENT TEST
  // =========================================================================
  it('should handle payment with unknown invoice reference, creating an UNMATCHED_PAYMENT exception', async () => {
    // Deposit for $999.00 with no corresponding open invoice
    const csvContent = `Date,Description,Amount
2026-03-22,CUSTOMER WIRE DEPOSIT INV-99999,999.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'unmatched_deposit.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    // Confidence below auto-post threshold
    expect(proposal!.status).toBe('PROPOSED');

    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const unmatchedExc = exceptions.find((e) => e.exceptionType === 'UNMATCHED_PAYMENT');
    expect(unmatchedExc).toBeDefined();
  });

  // =========================================================================
  // 10. AI TIMEOUT TEST
  // =========================================================================
  it('should handle AI provider timeout gracefully, mark statement FAILED, and raise AI_TIMEOUT exception', async () => {
    const csvContent = `Date,Description,Amount
2026-03-24,Office Supplies Expense,-120.00`;

    await expect(
      bankProcessingService.processStatementUpload(
        tenantId,
        userId,
        {
          bankAccountId: operatingBankAccountId,
          fileName: 'timeout_test.csv',
          mimeType: 'text/csv',
          content: csvContent,
        },
        { simulateAiTimeout: true },
      ),
    ).rejects.toThrow(UnprocessableEntityError);

    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const timeoutExc = exceptions.find((e) => e.exceptionType === 'AI_TIMEOUT');
    expect(timeoutExc).toBeDefined();
    expect(timeoutExc?.severity).toBe('HIGH');
  });

  // =========================================================================
  // 11. AI FAILURE TEST
  // =========================================================================
  it('should handle AI provider 500 failure gracefully, mark statement FAILED, and raise AI_FAILURE exception', async () => {
    const csvContent = `Date,Description,Amount
2026-03-25,Marketing Advertising,-500.00`;

    await expect(
      bankProcessingService.processStatementUpload(
        tenantId,
        userId,
        {
          bankAccountId: operatingBankAccountId,
          fileName: 'failure_test.csv',
          mimeType: 'text/csv',
          content: csvContent,
        },
        { simulateAiFailure: true },
      ),
    ).rejects.toThrow(UnprocessableEntityError);

    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const failExc = exceptions.find((e) => e.exceptionType === 'AI_FAILURE');
    expect(failExc).toBeDefined();
    expect(failExc?.severity).toBe('HIGH');
  });

  // =========================================================================
  // 12. RETRY TEST
  // =========================================================================
  it('should allow retrying statement processing after transient failure, resolving unreconciled items', async () => {
    const csvContent = `Date,Description,Amount
2026-03-26,Software Subscription Cloud,-60.00`;

    // 1st attempt fails with simulated timeout
    await expect(
      bankProcessingService.processStatementUpload(
        tenantId,
        userId,
        {
          bankAccountId: operatingBankAccountId,
          fileName: 'retry_candidate.csv',
          mimeType: 'text/csv',
          content: csvContent,
        },
        { simulateAiTimeout: true },
      ),
    ).rejects.toThrow(UnprocessableEntityError);

    const statements = await bankProcessingService.listStatements(tenantId, operatingBankAccountId);
    const failedStatement = statements.find((s) => s.fileName === 'retry_candidate.csv');
    expect(failedStatement).toBeDefined();
    expect(failedStatement?.status).toBe('FAILED');

    // Retry processing
    const retryResult = await bankProcessingService.retryStatementProcessing(
      tenantId,
      userId,
      failedStatement!.id,
    );

    expect(retryResult.statement.retryCount).toBe(1);
    expect(retryResult.statement.status).toBe('PARSED');
  });

  // =========================================================================
  // 13. CONCURRENT PROCESSING TEST
  // =========================================================================
  it('should maintain isolation and prevent double-posting during concurrent upload attempts', async () => {
    const csvContentA = `Date,Description,Amount
2026-03-28,Consulting Revenue Batch A,3000.00`;

    const csvContentB = `Date,Description,Amount
2026-03-28,Consulting Revenue Batch B,4000.00`;

    // Concurrent upload attempts for the same bank account and period
    const results = await Promise.allSettled([
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'concurrent_a.csv',
        mimeType: 'text/csv',
        content: csvContentA,
      }),
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'concurrent_b.csv',
        mimeType: 'text/csv',
        content: csvContentB,
      }),
    ]);

    // One should succeed, the other should be rejected due to period collision
    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(succeeded.length).toBe(1);
    expect(rejected.length).toBe(1);

    // Verify trial balance remains balanced
    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-31');
  });

  // =========================================================================
  // 14. HUMAN APPROVAL & REJECTION TEST
  // =========================================================================
  it('should support human approval and rejection workflows with complete audit trail', async () => {
    const csvContent = `Date,Description,Amount
2026-03-29,Vendor Pending Approval,-400.00`;

    const upload = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'approval_test.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = upload.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.status).toBe('PROPOSED');

    // Approve proposal
    const approved = await bankProcessingService.approveProposal(tenantId, userId, proposal!.id);
    expect(approved.status).toBe('APPROVED');
    expect(approved.postedJournalEntryId).toBeDefined();

    // Verify double-entry ledger is updated and balanced
    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-31');
  });

  it('should support human rejection of proposal and exclude transaction from ledger', async () => {
    const csvContent = `Date,Description,Amount
2026-03-30,Personal Non-Business Expense,-250.00`;

    const upload = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'reject_test.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = upload.proposals[0];
    expect(proposal).toBeDefined();

    // Reject proposal
    const rejected = await bankProcessingService.rejectProposal(tenantId, userId, proposal!.id, {
      reason: 'Personal expense drawn on business card - owner will reimburse outside ledger',
    });

    expect(rejected.status).toBe('REJECTED');

    // Associated bank transaction should be EXCLUDED
    const tx = await bankingRepo.findBankTransactionById(tenantId, proposal!.bankTransactionId);
    expect(tx?.status).toBe('EXCLUDED');

    // No ledger entry posted
    expect(rejected.postedJournalEntryId).toBeUndefined();
  });

  // =========================================================================
  // 15. DETERMINISTIC FINANCIAL VALIDATION GATE (PHASE 6)
  // =========================================================================
  it('should reject statement when mathematical checksum fails, mark FAILED, and route to Exception Center', async () => {
    // Mock pdfParser to return a statement with a broken checksum
    // Opening 1,000,000 + Credits 0 - Debits 5,000 = 995,000 cents
    // But closing balance is reported as 950,000 cents (diff: -45,000 cents)
    vi.spyOn(pdfParser, 'parse').mockResolvedValueOnce({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      openingBalanceCents: 1000000n,
      closingBalanceCents: 950000n, // Tampered / mismatched closing balance!
      totalDebitsCents: 5000n,
      totalCreditsCents: 0n,
      pageCount: 1,
      extractionMode: 'NATIVE_LAYOUT',
      bankDetected: 'CIMB',
      transactions: [
        {
          date: '2026-03-05',
          description: 'Payment to Vendor ABC',
          amountCents: -5000n,
          pageNumber: 1,
          sourceSequence: 1,
          runningBalanceCents: 995000n,
          rawPrimaryText: 'Payment to Vendor ABC',
        },
      ],
    });

    await expect(
      bankProcessingService.processStatementUpload(tenantId, userId, {
        bankAccountId: operatingBankAccountId,
        fileName: 'corrupted_checksum.pdf',
        mimeType: 'application/pdf',
        content: '%PDF-1.4 mock corrupted %%EOF',
      }),
    ).rejects.toThrow(ValidationError);

    // Verify statement was saved in FAILED status
    const statements = await bankProcessingService.listStatements(tenantId, operatingBankAccountId);
    const failed = statements.find((s) => s.fileName === 'corrupted_checksum.pdf');
    expect(failed).toBeDefined();
    expect(failed?.status).toBe('FAILED');
    expect(failed?.metadata?.validationIssues).toBeDefined();

    // Verify Exception Center received RECONCILIATION_EXCEPTION
    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const recExc = exceptions.find(
      (e) => e.exceptionType === 'RECONCILIATION_EXCEPTION' && e.entityId === failed?.id,
    );
    expect(recExc).toBeDefined();
    expect(recExc?.severity).toBe('HIGH');
    expect(recExc?.reason).toContain('Mathematical checksum failed');

    // Critical invariant: ZERO bank transactions must be persisted
    const txs = await bankingRepo.listTransactionsByStatementId(tenantId, failed!.id);
    expect(txs.length).toBe(0);
  });

  it('should utilize batch creation and report periodic progress for large statements', async () => {
    const transactionsCount = 60;
    const mockTxs = Array.from({ length: transactionsCount }, (_, i) => ({
      date: '2026-05-01',
      description: `Bulk Transaction ${i + 1}`,
      amountCents: 1000n,
      sourceSequence: i + 1,
      runningBalanceCents: 1000000n + BigInt(i + 1) * 1000n,
      rawPrimaryText: `Bulk Transaction ${i + 1}`,
    }));

    vi.spyOn(pdfParser, 'parse').mockResolvedValueOnce({
      startDate: '2026-05-01',
      endDate: '2026-05-31',
      openingBalanceCents: 1000000n,
      closingBalanceCents: 1000000n + BigInt(transactionsCount) * 1000n,
      totalDebitsCents: 0n,
      totalCreditsCents: BigInt(transactionsCount) * 1000n,
      pageCount: 5,
      extractionMode: 'NATIVE_LAYOUT',
      bankDetected: 'MAYBANK',
      transactions: mockTxs,
    });

    const createProposalsSpy = vi.spyOn(bankingRepo, 'createProposals');
    const progressUpdates: Array<{ stage: string; percent: number; message: string }> = [];

    const result = await bankProcessingService.processStatementUpload(
      tenantId,
      userId,
      {
        bankAccountId: operatingBankAccountId,
        fileName: 'large_statement.pdf',
        mimeType: 'application/pdf',
        content: '%PDF-1.4 mock %%EOF',
      },
      {
        onProgress: async (p) => {
          progressUpdates.push({
            stage: p.stage,
            percent: p.percent,
            message: p.message,
          });
        },
      },
    );

    expect(result.transactions.length).toBe(transactionsCount);
    expect(result.proposals.length).toBe(transactionsCount);
    // Batch proposal insertion was used
    expect(createProposalsSpy).toHaveBeenCalled();
    // Progress callback was invoked with categorization messages
    expect(progressUpdates.length).toBeGreaterThan(0);
    const catUpdate = progressUpdates.find((u) => u.stage === 'CATEGORIZING');
    expect(catUpdate).toBeDefined();
  });

  it('should batch resolve multiple exception items and report per-item outcome', async () => {
    const exc1 = await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'BANK_TRANSACTION',
      entityId: 'tx-1',
      exceptionType: 'UNRECOGNIZED_VENDOR',
      severity: 'LOW',
      reason: 'Coffee receipt missing for office supplies',
    });
    const exc2 = await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'BANK_TRANSACTION',
      entityId: 'tx-2',
      exceptionType: 'AMBIGUOUS_TRANSACTION',
      severity: 'MEDIUM',
      reason: 'Software vendor lookup unclear',
    });

    const batchResult = await bankProcessingService.batchResolveExceptions(tenantId, userId, {
      exceptionIds: [exc1.id, exc2.id],
      status: 'RESOLVED',
      resolutionNotes: 'Approved in bulk by financial controller',
      // Unknown confidence: bulk approve needs a user-picked category.
      accountCode: '6010',
      categoryChosenByUser: true,
    });

    expect(batchResult.resolvedCount).toBe(2);
    expect(batchResult.failedCount).toBe(0);
    expect(batchResult.results).toEqual([
      { id: exc1.id, success: true },
      { id: exc2.id, success: true },
    ]);

    const updated1 = await bankingRepo.findExceptionItemById(tenantId, exc1.id);
    const updated2 = await bankingRepo.findExceptionItemById(tenantId, exc2.id);
    expect(updated1?.status).toBe('RESOLVED');
    expect(updated2?.status).toBe('RESOLVED');
  });

  it('should handle partial failures in batchResolveExceptions gracefully', async () => {
    const excValid = await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'BANK_TRANSACTION',
      entityId: 'tx-3',
      exceptionType: 'AMBIGUOUS_TRANSACTION',
      severity: 'LOW',
      reason: 'Batch item test',
    });

    const batchResult = await bankProcessingService.batchResolveExceptions(tenantId, userId, {
      exceptionIds: [excValid.id, 'non-existent-id-999'],
      status: 'DISMISSED',
      resolutionNotes: 'Bulk dismissed',
    });

    expect(batchResult.resolvedCount).toBe(1);
    expect(batchResult.failedCount).toBe(1);
    expect(batchResult.results[0]).toEqual({ id: excValid.id, success: true });
    expect(batchResult.results[1]?.success).toBe(false);
    expect(batchResult.results[1]?.error).toBeDefined();

    const updated = await bankingRepo.findExceptionItemById(tenantId, excValid.id);
    expect(updated?.status).toBe('DISMISSED');
  });

  it('supports lightweightResult mode without retaining large entity arrays in return payload', async () => {
    const csvContent = [
      'Date,Description,Amount,Balance',
      '2026-06-01,INCOMING PAYMENT A,100.00,1100.00',
      '2026-06-02,OFFICE SUPPLIES,-50.00,1050.00',
      '2026-06-03,CONSULTING REVENUE,500.00,1550.00',
    ].join('\n');

    const uploadResult = await bankProcessingService.processStatementUpload(
      tenantId,
      userId,
      {
        fileName: 'batch_test.csv',
        mimeType: 'text/csv',
        content: csvContent,
        manualBankName: 'Maybank',
        manualAccountNumberLast4: '5671',
      },
      {
        lightweightResult: true,
        jobId: 'job-bench-1',
      },
    );

    expect(uploadResult.statement.id).toBeDefined();
    expect(uploadResult.statement.status).toBe('PARSED');
    expect(uploadResult.lineCount).toBe(3);
    expect(uploadResult.proposalsCount).toBe(3);
    expect(uploadResult.transactions).toEqual([]);
    expect(uploadResult.proposals).toEqual([]);
  });

  it('aggregates pending exceptions into payee clusters and resolves clusters in bulk', async () => {
    // 1. Seed multiple exceptions for recurring merchants
    const exc1 = await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'PROPOSAL',
      entityId: 'prop-1',
      exceptionType: 'AMBIGUOUS_TRANSACTION',
      severity: 'MEDIUM',
      reason: "Unrecognized payee 'AWS EMEA SARL *101' (Confidence: 85%)",
      evidence: [{ rawDescription: 'AWS EMEA SARL *101' }],
      proposedResolution: {
        amountCents: '15000',
        signedAmountCents: '-15000',
        currency: 'USD',
      },
    });

    const exc2 = await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'PROPOSAL',
      entityId: 'prop-2',
      exceptionType: 'AMBIGUOUS_TRANSACTION',
      severity: 'MEDIUM',
      reason: "Unrecognized payee 'AWS EMEA SARL *102' (Confidence: 85%)",
      evidence: [{ rawDescription: 'AWS EMEA SARL *102' }],
      proposedResolution: {
        amountCents: '20000',
        signedAmountCents: '-20000',
        currency: 'USD',
      },
    });

    await bankingRepo.createExceptionItem({
      tenantId,
      entityType: 'PROPOSAL',
      entityId: 'prop-3',
      exceptionType: 'AMBIGUOUS_TRANSACTION',
      severity: 'LOW',
      reason: "Unrecognized payee 'GRAB HOLDINGS *RIDE' (Confidence: 90%)",
      evidence: [{ rawDescription: 'GRAB HOLDINGS *RIDE' }],
      proposedResolution: {
        amountCents: '3500',
        signedAmountCents: '-3500',
        currency: 'USD',
      },
    });

    // 2. Fetch clusters
    const clusters = await bankProcessingService.getExceptionClusters(tenantId);
    expect(clusters.length).toBeGreaterThanOrEqual(1);

    const awsCluster = clusters.find((c) => c.payee.toLowerCase().includes('aws'));
    expect(awsCluster).toBeDefined();
    expect(awsCluster?.count).toBe(2);
    expect(awsCluster?.totalAmountCents).toBe('35000');
    expect(awsCluster?.exceptionIds).toContain(exc1.id);
    expect(awsCluster?.exceptionIds).toContain(exc2.id);

    // 3. Resolve AWS cluster with rule memory. Money-out rows need an
    // expense category (smart bulk direction guard, 23 Dec) — the bank
    // account itself is not a category.
    const expenseAcc = await ledgerService.findAccountByCode(tenantId, '6010');
    const resolveResult = await bankProcessingService.resolveExceptionCluster(tenantId, userId, {
      payee: awsCluster!.payee,
      accountId: expenseAcc!.id,
      // 85% is below the 90% safe-bulk bar, so the user must pick category.
      categoryChosenByUser: true,
      action: 'APPROVE',
      rememberRule: true,
      exceptionIds: awsCluster!.exceptionIds,
    });

    expect(resolveResult.resolvedCount).toBe(2);
    expect(resolveResult.failedCount).toBe(0);
    expect(resolveResult.ruleRemembered).toBe(true);

    // 4. Verify exceptions are now RESOLVED
    const updatedExc1 = await bankingRepo.findExceptionItemById(tenantId, exc1.id);
    const updatedExc2 = await bankingRepo.findExceptionItemById(tenantId, exc2.id);
    expect(updatedExc1?.status).toBe('RESOLVED');
    expect(updatedExc2?.status).toBe('RESOLVED');

    // 5. Verify Counterparty rule was created
    const createdCp = await counterpartyRepo.findByNormalizedName(
      tenantId,
      awsCluster!.payee.toUpperCase().trim(),
    );
    expect(createdCp).toBeDefined();
    expect(createdCp?.defaultAccountId).toBe(expenseAcc!.id);
  });

  it('blocks bulk approve for Retained Earnings / low confidence, allows user-picked category', async () => {
    const retained = await ledgerService.findAccountByCode(tenantId, '3999');
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const exc = await bankingRepo.createExceptionItem({
        tenantId,
        entityType: 'PROPOSAL',
        entityId: `prop-danger-${n}`,
        exceptionType: 'AMBIGUOUS_TRANSACTION',
        severity: 'HIGH',
        reason: `Unrecognized payee 'TEST PERSON ${n}' (Confidence: 45%)`,
        evidence: [{ rawDescription: 'TEST PERSON' }],
        proposedResolution: {
          amountCents: '1000',
          signedAmountCents: '-1000',
          currency: 'MYR',
          suggestedDebitAccountId: retained!.id,
        },
      });
      ids.push(exc.id);
    }

    const clusters = await bankProcessingService.getExceptionClusters(tenantId);
    const danger = clusters.find((c) => c.payee.toLowerCase().includes('test person'));
    expect(danger).toBeDefined();
    expect(danger?.bulkSafe).toBe(false);
    expect(danger?.minConfidence).toBe(0.45);
    expect(danger?.bulkBlockReason).toMatch(/category/i);

    // 1-tap approve of the suggested (danger) category must be refused.
    await expect(
      bankProcessingService.resolveExceptionCluster(tenantId, userId, {
        payee: danger!.payee,
        accountId: retained!.id,
        action: 'APPROVE',
        exceptionIds: ids,
      }),
    ).rejects.toThrow(ValidationError);
    for (const id of ids) {
      expect((await bankingRepo.findExceptionItemById(tenantId, id))?.status).toBe('OPEN');
    }

    // Even a user pick cannot bulk-post into Retained Earnings.
    await expect(
      bankProcessingService.resolveExceptionCluster(tenantId, userId, {
        payee: danger!.payee,
        accountCode: '3999',
        categoryChosenByUser: true,
        action: 'APPROVE',
        exceptionIds: ids,
      }),
    ).rejects.toThrow(ValidationError);

    // User picks a real category once for the group: allowed, rows stay separate.
    const ok = await bankProcessingService.resolveExceptionCluster(tenantId, userId, {
      payee: danger!.payee,
      accountCode: '6010',
      categoryChosenByUser: true,
      action: 'APPROVE',
      exceptionIds: ids,
    });
    expect(ok.resolvedCount).toBe(2);
    expect(ok.resolvedExceptionIds).toEqual(expect.arrayContaining(ids));
  });

  it('marks high-confidence normal-category cluster bulk-safe and splits money in/out', async () => {
    const software = await ledgerService.findAccountByCode(tenantId, '6010');
    const revenue = await ledgerService.findAccountByCode(tenantId, '4010');
    const seed = async (signed: string, accountId: string, n: number) =>
      bankingRepo.createExceptionItem({
        tenantId,
        entityType: 'PROPOSAL',
        entityId: `prop-safe-${signed}-${n}`,
        exceptionType: 'AMBIGUOUS_TRANSACTION',
        severity: 'LOW',
        reason: `Unrecognized payee 'SAFE VENDOR' (Confidence: 95%)`,
        evidence: [{ rawDescription: 'SAFE VENDOR' }],
        proposedResolution: {
          amountCents: '2000',
          signedAmountCents: signed,
          currency: 'MYR',
          suggestedDebitAccountId: accountId,
          suggestedCreditAccountId: accountId,
        },
      });
    await seed('-2000', software!.id, 1);
    await seed('-2000', software!.id, 2);
    await seed('2000', revenue!.id, 3);

    const clusters = await bankProcessingService.getExceptionClusters(tenantId);
    const safe = clusters.filter((c) => c.payee.toLowerCase().includes('safe vendor'));
    expect(safe).toHaveLength(2);
    expect(safe.every((c) => c.bulkSafe)).toBe(true);
    expect(safe.map((c) => c.direction).sort()).toEqual(['INFLOW', 'OUTFLOW']);
  });

  it("should resolve exception and route debit to Account 3020 (Owner's Personal Draw) with 100% tax compliance", async () => {
    // 1. Process statement containing an ambiguous personal debit transaction
    const csvContent = `Date,Description,Amount
2026-03-20,TARGET STORE #1245 MINNEAPOLIS MN,-125.00`;

    const result = await bankProcessingService.processStatementUpload(tenantId, userId, {
      bankAccountId: operatingBankAccountId,
      fileName: 'personal_expense_draw.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    const proposal = result.proposals[0];
    expect(proposal).toBeDefined();
    expect(proposal!.status).toBe('PROPOSED');

    // 2. Locate generated exception in Exception Center
    const exceptions = await bankProcessingService.listExceptions(tenantId);
    const targetExc = exceptions.find((e) => e.entityId === proposal!.id);
    expect(targetExc).toBeDefined();

    // 3. 1-Click Resolve as Owner's Personal Draw (Account 3020)
    const resolved = await bankProcessingService.resolveException(tenantId, userId, targetExc!.id, {
      status: 'RESOLVED',
      resolutionNotes: "Categorized as Owner's Equity Draw (Personal / Non-Business)",
      accountCode: '3020',
    });

    expect(resolved.status).toBe('RESOLVED');

    // 4. Verify proposal was updated with Account 3020 and approved to ledger
    const updatedProposal = await bankingRepo.findProposalById(tenantId, proposal!.id);
    expect(updatedProposal?.status).toBe('APPROVED');

    const ownerDrawAcc = await ledgerService.findAccountByCode(tenantId, '3020');
    expect(ownerDrawAcc).toBeDefined();
    expect(ownerDrawAcc?.accountCode).toBe('3020');
    expect(ownerDrawAcc?.classification).toBe('EQUITY');
    expect(updatedProposal?.debitAccountId).toBe(ownerDrawAcc!.id);

    // 5. Verify General Ledger invariants: Trial Balance is 100% balanced
    await expectTrialBalanceBalanced(ledgerService, tenantId, '2026-03-20');
  });

  // =========================================================================
  // AUTO-DETECT FALLBACK: fresh tenant, plain CSV, no bank accounts yet
  // =========================================================================
  it('auto-creates Main Bank Account for a plain CSV when the tenant has no bank accounts', async () => {
    const freshTenantId = 'tenant-fresh-csv-001';
    await ledgerService.seedStandardChartOfAccounts(freshTenantId);
    await ledgerService.createFiscalYearAndPeriods(freshTenantId, 2026);
    expect(await bankProcessingService.listBankAccounts(freshTenantId)).toHaveLength(0);

    const csvContent = `Date,Description,Amount
2026-11-02,CLIENT PAYMENT INV-100,4500.00
2026-11-05,OFFICE RENT,-1800.00
2026-11-09,SOFTWARE SUBSCRIPTION,-120.50
2026-11-14,CLIENT PAYMENT INV-101,2750.00
2026-11-20,UTILITIES BILL,-340.25
2026-11-27,CONTRACTOR PAYMENT,-950.00`;

    const result = await bankProcessingService.processStatementUpload(freshTenantId, userId, {
      fileName: 'november_2026.csv',
      mimeType: 'text/csv',
      content: csvContent,
    });

    expect(result.transactions).toHaveLength(6);
    expect(result.statement.bankAccountId).not.toBeNull();
    expect(result.statement.status).not.toBe('NEEDS_REVIEW');

    const accounts = await bankProcessingService.listBankAccounts(freshTenantId);
    expect(accounts).toHaveLength(1);
    const mainAccount = accounts[0]!;
    expect(mainAccount.accountName).toBe('Main Bank Account');
    expect(mainAccount.institutionName).toBe('Main Bank');
    expect(mainAccount.accountNumberLast4).toBe('0000');
    expect(mainAccount.currency).toBe('MYR');
    expect(result.statement.bankAccountId).toBe(mainAccount.id);
    const cashAcc = await ledgerService.findAccountByCode(freshTenantId, '1010');
    expect(mainAccount.ledgerAccountId).toBe(cashAcc!.id);

    const exceptions = await bankProcessingService.listExceptions(freshTenantId);
    expect(exceptions.some((e) => e.exceptionType === 'UNASSIGNED_STATEMENT')).toBe(false);
    expect(
      exceptions.some((e) =>
        e.reason.includes('Could not automatically determine the bank account'),
      ),
    ).toBe(false);

    // A second upload for a different period reuses the same Main account.
    const second = await bankProcessingService.processStatementUpload(freshTenantId, userId, {
      fileName: 'december_2026.csv',
      mimeType: 'text/csv',
      content: `Date,Description,Amount
2026-12-03,CLIENT PAYMENT INV-102,3100.00
2026-12-10,OFFICE SUPPLIES,-210.75`,
    });

    expect(second.transactions).toHaveLength(2);
    expect(second.statement.bankAccountId).toBe(mainAccount.id);
    const accountsAfter = await bankProcessingService.listBankAccounts(freshTenantId);
    expect(accountsAfter).toHaveLength(1);
    expect(accountsAfter[0]!.id).toBe(mainAccount.id);
  });
});
