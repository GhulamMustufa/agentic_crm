import { describe, it, expect, beforeEach } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { splitStatementTextChunks } from '../../src/modules/banking/parsers/ai-statement.parser';
import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { AiAccountantService } from '../../src/modules/banking/services/ai-accountant.service';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { InMemoryCounterpartyRepository } from '../../src/modules/counterparties/repositories/in-memory-counterparty.repository';
import { InMemoryInvoiceRepository } from '../../src/modules/invoices/repositories/in-memory-invoice.repository';
import { InMemoryLedgerRepository } from '../../src/modules/ledger/repositories/in-memory-ledger.repository';
import { LedgerService } from '../../src/modules/ledger/services/ledger.service';

import type { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';

describe('PR4 undo + safe retry + chunking', () => {
  const tenantId = 'tenant-pr4';
  const userId = 'user-pr4';
  let service: BankProcessingService;
  let bankingRepo: InMemoryBankingRepository;
  let ledgerService: LedgerService;
  let bankAccountId: string;

  beforeEach(async () => {
    bankingRepo = new InMemoryBankingRepository();
    const auditService = new AuditService(new InMemoryAuditRepository());
    ledgerService = new LedgerService(new InMemoryLedgerRepository(), auditService);
    service = new BankProcessingService(
      bankingRepo,
      new InMemoryCounterpartyRepository(),
      new InMemoryInvoiceRepository(),
      ledgerService,
      auditService,
      new AiAccountantService(new AiGatewayService()),
      new CsvStatementParser(),
      new PdfStatementParser({} as unknown as AiStatementParser),
      undefined,
      undefined,
      undefined,
      new AppConfigService({ NODE_ENV: 'test' }),
    );
    await ledgerService.seedStandardChartOfAccounts(tenantId);
    await ledgerService.createFiscalYearAndPeriods(tenantId, 2026);
    const cash = await ledgerService.findAccountByCode(tenantId, '1010');
    const bank = await service.createBankAccount(tenantId, userId, {
      ledgerAccountId: cash!.id,
      accountName: 'Main Bank Account',
      institutionName: 'Test Bank',
      accountType: 'CHECKING',
      currency: 'MYR',
      accountNumberLast4: '1234',
    });
    bankAccountId = bank.id;
  });

  it('undo reverses the journal, reopens card, and double-undo is a no-op', async () => {
    const upload = await service.processStatementUpload(tenantId, userId, {
      bankAccountId,
      fileName: 'undo.csv',
      mimeType: 'text/csv',
      content: 'Date,Description,Amount\n2026-03-10,Unknown Vendor XYZ,-200.00',
    });
    const exc = upload.exceptions.find((e) => e.entityType === 'PROPOSAL');
    expect(exc).toBeDefined();

    // Unknown payee suggestion is unsure (Retained Earnings): user picks a category (PR23).
    await service.resolveException(tenantId, userId, exc!.id, {
      status: 'RESOLVED',
      accountCode: '6010',
    });
    const proposalAfterApprove = await bankingRepo.findProposalById(tenantId, exc!.entityId);
    expect(proposalAfterApprove?.status).toBe('APPROVED');
    expect(proposalAfterApprove?.postedJournalEntryId).toBeDefined();
    const entriesBefore = (await ledgerService.listEntries(tenantId)).length;

    const undone = await service.undoExceptionResolution(tenantId, userId, exc!.id);
    expect(undone.undone).toBe(true);
    expect(undone.exception.status).toBe('OPEN');
    const proposal = await bankingRepo.findProposalById(tenantId, exc!.entityId);
    expect(proposal?.status).toBe('PROPOSED');
    expect(proposal?.postedJournalEntryId).toBeUndefined();
    const tx = await bankingRepo.findBankTransactionById(tenantId, proposal!.bankTransactionId);
    expect(tx?.status).toBe('PROPOSED');
    // Append-only: reversal added, original kept and marked REVERSED.
    const entries = await ledgerService.listEntries(tenantId);
    expect(entries.length).toBe(entriesBefore + 1);
    expect(entries.some((e) => e.status === 'REVERSED')).toBe(true);

    const again = await service.undoExceptionResolution(tenantId, userId, exc!.id);
    expect(again.undone).toBe(false);
    expect((await ledgerService.listEntries(tenantId)).length).toBe(entries.length);

    // Re-approve after undo works (reconciliation link was cleared).
    await service.resolveException(tenantId, userId, exc!.id, { status: 'RESOLVED' });
    const reapproved = await bankingRepo.findProposalById(tenantId, exc!.entityId);
    expect(reapproved?.status).toBe('APPROVED');
  });

  it('re-processing same file after AI failure resumes instead of duplicate death', async () => {
    const dto = {
      bankAccountId,
      fileName: 'resume.csv',
      mimeType: 'text/csv' as const,
      content:
        'Date,Description,Amount\n2026-03-11,Vendor One,-100.00\n2026-03-12,Vendor Two,-50.00',
    };
    await expect(
      service.processStatementUpload(tenantId, userId, dto, { simulateAiFailure: true }),
    ).rejects.toThrow();

    const resumed = await service.processStatementUpload(tenantId, userId, dto);
    expect(resumed.statement.status).toBe('PARSED');
    expect(resumed.lineCount).toBe(2);
    const txs = await bankingRepo.listTransactionsByStatementId(tenantId, resumed.statement.id);
    expect(txs.length).toBe(2);
    expect(resumed.proposalsCount).toBe(2);

    // Third run: fully processed now -> plain duplicate, no new rows.
    await expect(service.processStatementUpload(tenantId, userId, dto)).rejects.toThrow(
      /already uploaded/,
    );
    expect(
      (await bankingRepo.listTransactionsByStatementId(tenantId, resumed.statement.id)).length,
    ).toBe(2);
  });

  it('splitStatementTextChunks respects size and line boundaries', () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i} ${'x'.repeat(50)}`).join('\n');
    const chunks = splitStatementTextChunks(text, 500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(500);
    }
    expect(chunks.join('\n')).toBe(text);
    expect(splitStatementTextChunks('short', 500)).toEqual(['short']);
  });
});
