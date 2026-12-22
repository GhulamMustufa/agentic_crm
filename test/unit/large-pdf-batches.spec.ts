import { describe, expect, it } from 'vitest';

import {
  MAX_PDF_PAGES,
  MAX_STATEMENT_BYTES,
  PDF_PAGE_BATCH_SIZE,
  validateStatementSize,
} from '../../src/core/storage/statement-upload';
import { plainStatementError } from '../../src/modules/banking/controllers/banking.controller';
import { DocumentInspectorService } from '../../src/modules/banking/parsers/layout/document-inspector.service';
import { PdfStatementParser } from '../../src/modules/banking/parsers/pdf-statement.parser';
import { InMemoryBankingRepository } from '../../src/modules/banking/repositories/in-memory-banking.repository';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';

import type { AiStatementParser } from '../../src/modules/banking/parsers/ai-statement.parser';

/** Synthetic minimal PDF (no private files): one text block per page. */
function makePdf(pages: string[][]): Buffer {
  const objs: string[] = [];
  const pageIds: number[] = [];
  pages.forEach((lines, i) => {
    const content =
      'BT /F1 10 Tf 40 800 Td ' +
      lines.map((l) => `(${l.replace(/[()\\]/g, '')}) Tj 0 -14 Td`).join(' ') +
      ' ET';
    const cid = 4 + i * 2;
    const pid = 5 + i * 2;
    pageIds.push(pid);
    objs[cid - 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
    objs[pid - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents ${cid} 0 R ` +
      `/Resources << /Font << /F1 3 0 R >> >> >>`;
  });
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objs[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets[i] = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out +=
    `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n `).join('\n') +
    `\ntrailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

const fmt = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Maybank-format synthetic statement: 2 debit rows of RM10.00 per page. */
function maybankPdf(pageCount: number): { pdf: Buffer; rows: number; closingCents: number } {
  const opening = 100_000_00;
  let balance = opening;
  const pages: string[][] = [];
  for (let p = 1; p <= pageCount; p++) {
    const lines: string[] = [];
    if (p === 1) {
      lines.push(
        'Maybank Islamic Berhad',
        'STATEMENT DATE : 30/06/26',
        'NOMBOR AKAUN : 562106965671',
        'ENTRY DATE VALUE DATE TRANSACTION DESCRIPTION TRANSACTION AMOUNT STATEMENT BALANCE',
        `BEGINNING BALANCE ${fmt(opening)}`,
      );
    }
    for (let r = 0; r < 2; r++) {
      balance -= 1000;
      lines.push(`01/06 TRANSFER FR A/C 10.00- ${fmt(balance)}`);
    }
    if (p === pageCount) {
      lines.push(`ENDING BALANCE ${fmt(balance)}`);
    }
    pages.push(lines);
  }
  return { pdf: makePdf(pages), rows: pageCount * 2, closingCents: balance };
}

describe('large PDF limits', () => {
  it('allows 2000 pages / 25 MB, batches of 25 pages', () => {
    expect(MAX_PDF_PAGES).toBe(2000);
    expect(MAX_STATEMENT_BYTES).toBe(25 * 1024 * 1024);
    expect(PDF_PAGE_BATCH_SIZE).toBe(25);
    expect(() => validateStatementSize(20 * 1024 * 1024, 'application/pdf')).not.toThrow();
    expect(() => validateStatementSize(MAX_STATEMENT_BYTES + 1, 'application/pdf')).toThrow(
      /over 25 MB/,
    );
  });

  it('inspector accepts a 1275-page PDF without holding all page text', async () => {
    const { pdf } = maybankPdf(1275);
    const result = await new DocumentInspectorService().inspect(pdf);
    expect(result.isValidPdf).toBe(true);
    expect(result.pageCount).toBe(1275);
    expect(result.detectedBank).toBe('MAYBANK_ISLAMIC');
    expect(result.rawPages?.length ?? 0).toBeLessThanOrEqual(3);
  }, 60_000);

  it('rejects over 2000 pages with a plain too-large message', async () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Kids [] /Count 2001 >>\nendobj\n%%EOF',
    );
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    await expect(parser.parse(pdf)).rejects.toThrow(/too many pages.*2000|2001 pages/i);
  });
});

describe('large PDF batched parsing', () => {
  it('parses 60 pages in 25-page batches with progress, flush and exact totals', async () => {
    const { pdf, rows, closingCents } = maybankPdf(60);
    const progress: Array<{ pagesDone: number; totalPages: number; rowsSoFar: number }> = [];
    const flushed: number[] = [];
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    const result = await parser.parse(pdf, {
      onProgress: (p) => {
        progress.push(p);
      },
      onBatch: (batchRows) => {
        flushed.push(batchRows.length);
      },
    });
    expect(result.pageCount).toBe(60);
    expect(result.transactions).toHaveLength(rows);
    expect(result.transactions[0]?.sourceSequence).toBe(1);
    expect(result.transactions[rows - 1]?.sourceSequence).toBe(rows);
    expect(result.transactions[rows - 1]?.pageNumber).toBe(60);
    expect(result.openingBalanceCents).toBe(100_000_00n);
    expect(result.closingBalanceCents).toBe(BigInt(closingCents));
    expect(result.totalDebitsCents).toBe(BigInt(rows * 1000));
    expect(result.totalCreditsCents).toBe(0n);
    expect(progress.map((p) => p.pagesDone)).toEqual([25, 50, 60]);
    expect(progress.every((p) => p.totalPages === 60)).toBe(true);
    expect(progress[2]?.rowsSoFar).toBe(rows);
    expect(flushed).toEqual([50, 50, 20]);
    expect(result.metadata?.pageBatches).toBe(3);
  }, 60_000);

  it('parses a synthetic 1275-page statement end to end', async () => {
    const { pdf, rows, closingCents } = maybankPdf(1275);
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    const started = Date.now();
    const result = await parser.parse(pdf);
    console.log(`1275-page synthetic parse: ${Date.now() - started}ms, ${rows} rows`);
    expect(result.transactions).toHaveLength(rows);
    expect(result.closingBalanceCents).toBe(BigInt(closingCents));
    expect(result.metadata?.pageBatches).toBe(51);
  }, 120_000);

  it('small PDF still parses in one batch', async () => {
    const { pdf, rows } = maybankPdf(2);
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    const result = await parser.parse(pdf);
    expect(result.transactions).toHaveLength(rows);
    expect(result.pageCount).toBe(2);
  });
});

describe('plain distinct PDF errors', () => {
  it('locked PDF gets a password message', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF');
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    await expect(parser.parse(pdf)).rejects.toThrow(/password/i);
  });

  it('scanned (no-text) large PDF gets a scanned message, not AI fallback', async () => {
    const pdf = makePdf(Array.from({ length: 30 }, () => []));
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    await expect(parser.parse(pdf)).rejects.toThrow(/scanned|photo|no readable text/i);
  });

  it('corrupt PDF gets a damaged message', async () => {
    const parser = new PdfStatementParser({} as unknown as AiStatementParser);
    await expect(parser.parse(Buffer.from('%PDF-1.4 garbage without end'))).rejects.toThrow(
      /damaged|incomplete/i,
    );
  });

  it('plainStatementError keeps the four cases distinct with new limits', () => {
    expect(plainStatementError('PDF is password-protected')).toMatch(/password/i);
    expect(plainStatementError('Scanned PDF: no readable text')).toMatch(/scanned/i);
    expect(plainStatementError('This PDF has 2001 pages (limit 2000)')).toMatch(/2000/);
    expect(plainStatementError('This file is over 25 MB. Please split')).toMatch(/25 MB/);
    expect(plainStatementError('Malformed PDF statement: missing EOF')).toMatch(/damaged/i);
    expect(plainStatementError('totals do not match the statement balance')).toMatch(
      /do not match/i,
    );
  });
});

describe('balance proof gate on bulk approve', () => {
  it('blocks batch resolve when statement totals do not prove', async () => {
    const repo = new InMemoryBankingRepository();
    const tenantId = 'tenant-proof';
    const statement = await repo.createBankStatement({
      tenantId,
      bankAccountId: 'acc-1',
      fileName: 'synthetic.pdf',
      fileSha256: 'a'.repeat(64),
      mimeType: 'application/pdf',
      statementStartDate: '2026-06-01',
      statementEndDate: '2026-06-30',
      openingBalanceCents: 100000n,
      closingBalanceCents: 50000n, // proof: 100000 - 1000 != 50000
      totalDebitsCents: 1000n,
      totalCreditsCents: 0n,
      status: 'PARSED',
    });
    const [tx] = await repo.createBankTransactions([
      {
        tenantId,
        bankStatementId: statement.id,
        bankAccountId: 'acc-1',
        transactionDate: '2026-06-01',
        amountCents: -1000n,
        rawDescription: 'SYNTHETIC ROW',
        transactionHash: 'b'.repeat(64),
      },
    ]);
    const proposal = await repo.createProposal({
      tenantId,
      bankTransactionId: tx!.id,
      proposalType: 'EXPENSE_CLASSIFICATION',
      debitAccountId: 'debit-1',
      creditAccountId: 'credit-1',
      amountCents: 1000n,
      confidenceScore: 0.9,
      evidence: [],
      rationale: 'synthetic',
      autoPostEligible: false,
    });
    const exc = await repo.createExceptionItem({
      tenantId,
      entityType: 'PROPOSAL',
      entityId: proposal.id,
      exceptionType: 'EXTRACTION_UNCERTAIN',
      severity: 'MEDIUM',
      reason: 'synthetic (Confidence: 95%)',
      proposedResolution: {
        amountCents: '1000',
        signedAmountCents: '-1000',
        currency: 'MYR',
        suggestedDebitAccountId: 'debit-1',
        suggestedCreditAccountId: 'credit-1',
      },
    });
    const service = new BankProcessingService(
      repo,
      {} as never,
      {} as never,
      {
        listAccounts: async () => [
          { id: 'debit-1', accountCode: '6030', name: 'Rent Expense' },
          { id: 'credit-1', accountCode: '1010', name: 'Main Bank Account' },
        ],
      } as never,
      { recordEvent: async () => undefined } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.batchResolveExceptions(tenantId, 'user-1', {
        exceptionIds: [exc.id],
        status: 'RESOLVED',
      }),
    ).rejects.toThrow(/do not match|bulk approve is blocked/i);
  });
});
