export interface ParsedTransactionLine {
  date: string; // YYYY-MM-DD
  amountCents: bigint; // Signed: Negative for debits/withdrawals, positive for credits/deposits
  description: string;
  referenceNumber?: string;
  pageNumber?: number;
  sourceSequence?: number;
  sourceRowIndex?: number;
  valueDate?: string;
  direction?: 'DEBIT' | 'CREDIT';
  signedAmountCents?: bigint;
  runningBalanceCents?: bigint;
  rawPrimaryText?: string;
  rawContinuationText?: string;
  rawReferenceText?: string;
  bankReference?: string;
  counterpartyAccount?: string;
  extractionMethod?: string;
  extractionConfidence?: number;
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  sourceEvidence?: Record<string, unknown>;
}

export interface SkippedStatementRow {
  row: number;
  reason: string;
}

export interface ParsedStatementResult {
  /** Bad rows skipped while good rows were kept (CSV). Easy-words reasons. */
  skippedRows?: SkippedStatementRow[];
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  openingBalanceCents: bigint;
  closingBalanceCents: bigint;
  totalDebitsCents: bigint;
  totalCreditsCents: bigint;
  transactions: ParsedTransactionLine[];
  bankName?: string;
  accountType?: 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD';
  accountNumberLast4?: string;
  pageCount?: number;
  extractionMode?: string;
  bankDetected?: string;
  formatDetected?: string;
  parserVersion?: string;
  metadata?: Record<string, unknown>;
}

export interface PdfParseProgress {
  pagesDone: number;
  totalPages: number;
  rowsSoFar: number;
}

export interface ParseStatementOptions {
  dateFormat?: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'AUTO';
  bankInstitution?: string;
  currency?: string;
  /** Called after each 25-page batch (large PDF progress for job status). */
  onProgress?: (progress: PdfParseProgress) => Promise<void> | void;
  /** Rows flushed per batch; page text of the batch is dropped afterwards. */
  onBatch?: (rows: ParsedTransactionLine[], progress: PdfParseProgress) => Promise<void> | void;
}

export interface IStatementParser {
  parse(content: string | Buffer, options?: ParseStatementOptions): Promise<ParsedStatementResult>;
}
