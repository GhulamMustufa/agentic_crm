import { Injectable } from '@nestjs/common';
import * as pdfParseModule from 'pdf-parse';

import { BankAdapterRegistry } from './adapters/bank-adapter.registry';
import { AiStatementParser } from './ai-statement.parser';
import { DocumentInspectorService } from './layout/document-inspector.service';
import { LayoutExtractorService } from './layout/layout-extractor.service';
import { ValidationError } from '../../../core/errors/app-error';
import { MAX_PDF_PAGES, PDF_PAGE_BATCH_SIZE } from '../../../core/storage/statement-upload';

import type {
  IStatementParser,
  ParsedStatementResult,
  ParsedTransactionLine,
  ParseStatementOptions,
} from './statement-parser.interface';

export async function extractTextFromPdfBuffer(rawBuffer: Buffer): Promise<string> {
  try {
    const mod = pdfParseModule as unknown as Record<string, unknown>;
    if (mod && typeof mod.PDFParse === 'function') {
      const PDFParse = mod.PDFParse as new (data: Uint8Array) => {
        getText: () => Promise<unknown>;
      };
      const instance = new PDFParse(new Uint8Array(rawBuffer));
      const res = await instance.getText();
      if (typeof res === 'string') {
        return res;
      }
      if (res && typeof (res as { text?: string }).text === 'string') {
        return (res as { text: string }).text;
      }
    }
    if (typeof mod === 'function') {
      const res = await (mod as (buf: Buffer) => Promise<{ text?: string }>)(rawBuffer);
      if (res && typeof res.text === 'string') {
        return res.text;
      }
    }
  } catch (err) {
    console.warn('PDF text extraction error:', err);
  }
  return rawBuffer.toString('utf-8');
}

export class MalformedPdfError extends ValidationError {
  constructor(reason: string) {
    super(`Malformed PDF statement: ${reason}`);
    this.name = 'MalformedPdfError';
  }
}

@Injectable()
export class PdfStatementParser implements IStatementParser {
  private readonly inspectorService: DocumentInspectorService;
  private readonly layoutExtractor: LayoutExtractorService;
  private readonly adapterRegistry: BankAdapterRegistry;

  constructor(
    private readonly aiParser: AiStatementParser,
    inspectorService?: DocumentInspectorService,
    layoutExtractor?: LayoutExtractorService,
    adapterRegistry?: BankAdapterRegistry,
  ) {
    this.inspectorService = inspectorService ?? new DocumentInspectorService();
    this.layoutExtractor = layoutExtractor ?? new LayoutExtractorService(this.inspectorService);
    this.adapterRegistry = adapterRegistry ?? new BankAdapterRegistry();
  }

  async parse(
    content: string | Buffer,
    options?: ParseStatementOptions,
  ): Promise<ParsedStatementResult> {
    const rawBuffer = Buffer.isBuffer(content)
      ? content
      : Buffer.from(content, content.startsWith('%PDF') ? 'utf-8' : 'base64');

    const hasPdfHeader = rawBuffer.indexOf('%PDF-') !== -1;
    const hasEof = rawBuffer.indexOf('%%EOF') !== -1 || rawBuffer.indexOf('trailer') !== -1;
    if (!hasPdfHeader || !hasEof) {
      throw new MalformedPdfError(
        'This PDF looks damaged or incomplete. Please download it again from your bank and re-upload.',
      );
    }

    const inspection = await this.inspectorService.inspect(rawBuffer);
    if (inspection.detectedFormat === 'EXCESSIVE_PAGES') {
      throw new MalformedPdfError(
        `This PDF has too many pages (${inspection.pageCount} pages, limit ${MAX_PDF_PAGES}). Please split it by month and upload each part.`,
      );
    }
    if (!inspection.isValidPdf) {
      throw new MalformedPdfError(
        'This PDF looks damaged or incomplete. Please download it again from your bank and re-upload.',
      );
    }
    if (inspection.isEncrypted) {
      // Open-password locked. (Copy-restricted PDFs that still extract text
      // are not flagged encrypted and parse normally.)
      throw new MalformedPdfError(
        'This PDF is password-protected. Please remove the password, or upload a CSV from your bank instead.',
      );
    }
    const totalPages = Math.max(1, inspection.pageCount || 1);
    if (!inspection.isSearchableText && totalPages > PDF_PAGE_BATCH_SIZE) {
      throw new MalformedPdfError(
        'This looks like a scanned PDF with no readable text. Please upload the original PDF or a CSV from your bank instead.',
      );
    }

    // Page-sequential batches: extract 25 pages, parse rows, flush, then
    // drop that batch's text before fetching the next. Rows accumulate for
    // the balance-proof validation; full document text never does.
    const adapter = this.adapterRegistry.getAdapter(inspection);
    const transactions: ParsedTransactionLine[] = [];
    let first: ParsedStatementResult | undefined;
    let last: ParsedStatementResult | undefined;
    let batches = 0;

    for (let start = 1; start <= totalPages; start += PDF_PAGE_BATCH_SIZE) {
      const end = Math.min(start + PDF_PAGE_BATCH_SIZE - 1, totalPages);
      const pageNumbers = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      const layout = await this.layoutExtractor.extractPageBatch(
        rawBuffer,
        inspection,
        pageNumbers,
      );
      const batch = await adapter.parse(layout, inspection);
      batches++;
      first ??= batch;
      last = batch;
      const offset = transactions.length;
      const rows = batch.transactions.map((tx, i) => ({
        ...tx,
        sourceSequence: offset + i + 1,
      }));
      transactions.push(...rows);
      const progress = { pagesDone: end, totalPages, rowsSoFar: transactions.length };
      await options?.onBatch?.(rows, progress);
      await options?.onProgress?.(progress);
      await new Promise((resolve) => setImmediate(resolve));
    }

    let totalDebitsCents = 0n;
    let totalCreditsCents = 0n;
    for (const tx of transactions) {
      if (tx.amountCents < 0n) {
        totalDebitsCents += -tx.amountCents;
      } else {
        totalCreditsCents += tx.amountCents;
      }
    }
    const openingBalanceCents = first?.openingBalanceCents ?? 0n;
    const lastRunning = [...transactions]
      .reverse()
      .find((tx) => tx.runningBalanceCents !== undefined)?.runningBalanceCents;
    const closingBalanceCents =
      last && last.transactions.length > 0 && last.closingBalanceCents !== 0n
        ? last.closingBalanceCents
        : (lastRunning ?? openingBalanceCents + totalCreditsCents - totalDebitsCents);

    const result: ParsedStatementResult = {
      ...(last ?? (first as ParsedStatementResult)),
      startDate: first?.startDate || transactions[0]?.date || '',
      endDate: last?.endDate || transactions[transactions.length - 1]?.date || '',
      openingBalanceCents,
      closingBalanceCents,
      totalDebitsCents,
      totalCreditsCents,
      transactions,
      pageCount: totalPages,
      metadata: {
        ...(first?.metadata ?? {}),
        pageBatches: batches,
        pageBatchSize: PDF_PAGE_BATCH_SIZE,
        totalExtracted: transactions.length,
      },
    };

    if (transactions.length === 0 && !inspection.isSearchableText) {
      throw new MalformedPdfError(
        'This looks like a scanned PDF with no readable text. Please upload the original PDF or a CSV from your bank instead.',
      );
    }

    // Fallback to AI parser if 0 transactions extracted (small docs only:
    // large scanned docs already rejected above, never sent whole to AI).
    if (transactions.length === 0 && this.aiParser && typeof this.aiParser.parse === 'function') {
      const aiResult = await this.aiParser.parse(content);
      return {
        ...aiResult,
        pageCount: totalPages,
        extractionMode: 'AI_VISION',
        bankDetected: inspection.detectedBank,
        formatDetected: inspection.detectedFormat,
        parserVersion: '2.1.0-ai-fallback',
        metadata: {
          ...aiResult.metadata,
          inspectionReasons: inspection.reasons,
          confidence: inspection.confidence,
        },
      };
    }

    return result;
  }
}
