import { Injectable, Logger } from '@nestjs/common';
import * as pdfParseModule from 'pdf-parse';

import { isStatementSummaryLine } from '../statement-summary';
import { DocumentInspectorService } from './document-inspector.service';

import type {
  DocumentInspectionResult,
  ExtractedPage,
  StructuredDocumentLayout,
} from './layout.types';

@Injectable()
export class LayoutExtractorService {
  private readonly logger = new Logger(LayoutExtractorService.name);

  // Patterns that define boilerplate footer banners and legal disclaimers
  private static readonly BOILERPLATE_PATTERNS: RegExp[] = [
    /Maybank\s*Islamic\s*Berhad\s*\(/i,
    /Malayan\s*Banking\s*Berhad\s*\(/i,
    /15th\s*Floor,\s*Tower\s*A,\s*Dataran\s*Maybank/i,
    /MUKA\/\s*頁\s*\/PAGE\s*:/i,
    /TARIKH\s*PENYATA/i,
    /結單日期/i,
    /STATEMENT\s*DATE/i,
    /NOMBOR\s*AKAUN/i,
    /戶號/i,
    /ACCOUNT\s*NUMBER/i,
    /PROTECTED\s*BY\s*PIDM/i,
    /NOT\s*PROTECTED\s*BY\s*PIDM/i,
    /Applicable\s*for\s*PA-i\s*minor/i,
    /BAKI\s*LEGAR\s*=\s*BAKI\s*AKHIR/i,
    /可應用存餘\s*=/i,
    /LEDGER\s*BALANCE\s*=\s*ENDING\s*BALANCE/i,
    /Perhatian\s*\/\s*Note/i,
    /Semua\s*maklumat\s*dan\s*baki/i,
    /若银行在21天内未获得/i,
    /All\s*items\s*and\s*balances\s*shown\s*will\s*be\s*considered\s*correct/i,
    /Sila\s*beritahu\s*kami\s*sebarang\s*pertukaran\s*alamat/i,
    /請通知本行在何地址更换/i,
    /Please\s*notify\s*us\s*of\s*any\s*change\s*of\s*address/i,
    /Faedah\s*merujuk\s*kepada\s*wang/i,
    /利息”是指您从常规账户/i,
    /Interest\s*refers\s*to\s*the\s*money\s*earned/i,
    /Wang\s*yang\s*keluar\s*berlebihan/i,
    /本欄内誌DR者爲結欠/i,
    /ditandakan\s*dengan\s*DR/i,
    /Overdrawn\s*balances\s*are/i,
    /denoted\s*by\s*DR/i,
    /SME\s*FIRST\s*ACCOUNT/i,
  ];

  // Only true footer/disclaimer lines switch the rest of the page to
  // metadata. Header boilerplate (bank name, account number, statement
  // date) appears before the table and must not swallow transaction rows.
  private static readonly FOOTER_ZONE_PATTERNS: RegExp[] = [
    /Perhatian\s*\/\s*Note/i,
    /All\s*items\s*and\s*balances\s*shown\s*will\s*be\s*considered\s*correct/i,
    /Please\s*notify\s*us\s*of\s*any\s*change\s*of\s*address/i,
    /Interest\s*refers\s*to\s*the\s*money\s*earned/i,
    /Overdrawn\s*balances\s*are/i,
    /LEDGER\s*BALANCE\s*=\s*ENDING\s*BALANCE/i,
    /Semua\s*maklumat\s*dan\s*baki/i,
    /Sila\s*beritahu\s*kami\s*sebarang\s*pertukaran\s*alamat/i,
  ];

  constructor(private readonly inspectorService: DocumentInspectorService) {}

  /**
   * Extracts structured layout for one batch of pages only (page-sequential
   * large-PDF processing: caller drops each batch before fetching the next).
   */
  async extractPageBatch(
    content: Buffer,
    inspection: DocumentInspectionResult,
    pageNumbers: number[],
  ): Promise<StructuredDocumentLayout> {
    const rawPages = await this.fetchRawPages(content, pageNumbers);
    const pages = this.toExtractedPages(rawPages);
    return {
      pageCount: inspection.pageCount,
      totalCharacters: pages.reduce((acc, pg) => acc + pg.rawText.length, 0),
      pages,
      detectedBank: inspection.detectedBank,
      detectedFormat: inspection.detectedFormat,
    };
  }

  /**
   * Extracts structured page-by-page layout with isolated table and metadata zones.
   * Compatibility path for small documents / direct callers; large PDFs go
   * through extractPageBatch so the whole text is never held at once.
   */
  async extractLayout(
    content: Buffer | Uint8Array | string,
    precomputedInspection?: DocumentInspectionResult,
  ): Promise<StructuredDocumentLayout> {
    const rawBuffer = Buffer.isBuffer(content)
      ? content
      : typeof content === 'string'
        ? Buffer.from(content, content.startsWith('%PDF') ? 'utf-8' : 'base64')
        : Buffer.from(content);

    const inspection = precomputedInspection ?? (await this.inspectorService.inspect(rawBuffer));
    const total = Math.max(1, inspection.pageCount || 1);
    const allPages = Array.from({ length: total }, (_, i) => i + 1);
    const layout = await this.extractPageBatch(rawBuffer, inspection, allPages);
    return { ...layout, pageCount: layout.pages.length || total };
  }

  private async fetchRawPages(
    rawBuffer: Buffer,
    pageNumbers: number[],
  ): Promise<Array<{ num: number; text: string }>> {
    try {
      const mod = pdfParseModule as unknown as Record<string, unknown>;
      if (mod && typeof mod.PDFParse === 'function') {
        const PDFParseClass = mod.PDFParse as new (data: Uint8Array) => {
          getText: (params?: {
            partial?: number[];
          }) => Promise<
            { text?: string; pages?: Array<{ num: number; text: string }>; total?: number } | string
          >;
          destroy?: () => Promise<void>;
        };
        const instance = new PDFParseClass(new Uint8Array(rawBuffer));
        const res = await instance.getText({ partial: pageNumbers });
        await instance.destroy?.().catch(() => undefined);
        if (typeof res === 'object' && res !== null && Array.isArray(res.pages)) {
          return res.pages;
        }
        if (typeof res === 'string') {
          return [{ num: pageNumbers[0] ?? 1, text: res }];
        }
        if (res && typeof res === 'object' && typeof res.text === 'string') {
          return [{ num: pageNumbers[0] ?? 1, text: res.text }];
        }
      } else if (typeof mod === 'function') {
        const res = await (mod as (buf: Buffer) => Promise<{ text?: string }>)(rawBuffer);
        return [{ num: 1, text: res.text ?? '' }];
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`PDF parser warning during layout extraction: ${msg}`);
      // Plain-text synthetic PDFs (tests) and other non-stream documents:
      // treat the buffer itself as page 1, only for the first batch.
      if ((pageNumbers[0] ?? 1) === 1) {
        return [{ num: 1, text: rawBuffer.toString('utf-8') }];
      }
      return [];
    }
    return [];
  }

  private toExtractedPages(rawPages: Array<{ num: number; text: string }>): ExtractedPage[] {
    return rawPages.map((pg, idx) => {
      const pageNum = pg.num || idx + 1;
      const rawText = pg.text || '';
      const lines = rawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);

      const tableLines: string[] = [];
      const metadataLines: string[] = [];
      let reachedFooterDisclaimer = false;

      for (const line of lines) {
        // Footer summary totals go to metadata, never table.
        // Balance lines stay: adapters read opening/closing from them
        // and skip them as rows themselves.
        if (isStatementSummaryLine(line) && !/BALANCE|BAKI/i.test(line)) {
          metadataLines.push(line);
          continue;
        }
        if (this.isBoilerplateDisclaimer(line)) {
          if (LayoutExtractorService.FOOTER_ZONE_PATTERNS.some((pattern) => pattern.test(line))) {
            reachedFooterDisclaimer = true;
          }
          metadataLines.push(line);
          continue;
        }
        if (reachedFooterDisclaimer) {
          metadataLines.push(line);
        } else {
          tableLines.push(line);
        }
      }

      return { pageNumber: pageNum, rawText, lines, tableLines, metadataLines };
    });
  }

  private isBoilerplateDisclaimer(line: string): boolean {
    return LayoutExtractorService.BOILERPLATE_PATTERNS.some((pattern) => pattern.test(line));
  }
}
