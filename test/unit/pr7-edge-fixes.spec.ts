import { describe, it, expect, beforeEach } from 'vitest';

import { AiGatewayService } from '../../src/core/ai/ai-gateway.service';
import { AppConfigService } from '../../src/core/config/config.service';
import { InMemoryAuditRepository } from '../../src/modules/audit/repositories/in-memory-audit.repository';
import { AuditService } from '../../src/modules/audit/services/audit.service';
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

describe('PR7 edge fixes', () => {
  const tenantId = 'tenant-pr7';
  const userId = 'user-pr7';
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

  async function uploadOne() {
    const upload = await service.processStatementUpload(tenantId, userId, {
      bankAccountId,
      fileName: 'edge.csv',
      mimeType: 'text/csv',
      content: 'Date,Description,Amount\n2026-03-10,Unknown Vendor XYZ,-200.00',
    });
    const exc = upload.exceptions.find((e) => e.entityType === 'PROPOSAL');
    expect(exc).toBeDefined();
    return exc!;
  }

  it('rejects unknown accountCode plainly and records nothing', async () => {
    const exc = await uploadOne();
    await expect(
      service.resolveException(tenantId, userId, exc.id, {
        status: 'RESOLVED',
        accountCode: '9999',
      }),
    ).rejects.toThrow(/category.*not found|not found.*category/i);
    const proposal = await bankingRepo.findProposalById(tenantId, exc.entityId);
    expect(proposal?.status).toBe('PROPOSED');
    expect(proposal?.postedJournalEntryId).toBeUndefined();
    const after = await bankingRepo.findExceptionItemById(tenantId, exc.id);
    expect(after?.status).toBe('OPEN');
  });

  it('double approve: second is explicit already-recorded, no double journal', async () => {
    const exc = await uploadOne();
    // Unknown payee: pick a real category (PR23 blocks unsure suggestion).
    await service.resolveException(tenantId, userId, exc.id, {
      status: 'RESOLVED',
      accountCode: '6010',
    });
    const entries = (await ledgerService.listEntries(tenantId)).length;
    await expect(
      service.resolveException(tenantId, userId, exc.id, { status: 'RESOLVED' }),
    ).rejects.toThrow(/already recorded/i);
    expect((await ledgerService.listEntries(tenantId)).length).toBe(entries);
  });

  it('duplicate row in CSV: statement totals match saved rows', async () => {
    const upload = await service.processStatementUpload(tenantId, userId, {
      bankAccountId,
      fileName: 'dup.csv',
      mimeType: 'text/csv',
      content: [
        'Date,Description,Amount',
        '2026-03-01,Client Payment,1750.00',
        '2026-03-02,Rent,-800.00',
        '2026-03-03,Software,-121.40',
        '2026-03-03,Software,-121.40',
      ].join('\n'),
    });
    expect(upload.transactions).toHaveLength(3);
    expect(upload.statement.totalCreditsCents).toBe(175000n);
    expect(upload.statement.totalDebitsCents).toBe(92140n);
    const saved = await bankingRepo.findBankStatementById(tenantId, upload.statement.id);
    expect(saved?.totalDebitsCents).toBe(92140n);
  });

  it('bad file error message is plain, no technical prefix', async () => {
    await expect(
      service.processStatementUpload(tenantId, userId, {
        bankAccountId,
        fileName: 'header.csv',
        mimeType: 'text/csv',
        content: 'Date,Description,Amount\n',
      }),
    ).rejects.toThrow(/^[^]*$/);
    try {
      await service.processStatementUpload(tenantId, userId, {
        bankAccountId,
        fileName: 'header2.csv',
        mimeType: 'text/csv',
        content: 'Date,Description,Amount\n',
      });
      expect.unreachable();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toMatch(/MISSING_FIELDS|MALFORMED_PDF|Statement processing failed \(/);
      expect(msg.toLowerCase()).toMatch(/empty|no transactions|could not read/);
    }
  });
});
