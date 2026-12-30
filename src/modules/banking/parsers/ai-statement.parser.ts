import { Injectable, Inject } from '@nestjs/common';
import { z } from 'zod';

import { extractTextFromPdfBuffer } from './pdf-statement.parser';
import { dropSummaryTransactions } from './statement-summary';
import { AiGatewayService, AI_GATEWAY_TOKEN } from '../../../core/ai/ai-gateway.service';
import { ValidationError } from '../../../core/errors/app-error';

import type { IStatementParser, ParsedStatementResult } from './statement-parser.interface';

const AiStatementTransactionSchema = z.object({
  date: z.string(),
  description: z.string(),
  amount: z.number(),
});

const AiStatementSchema = z.object({
  bankName: z.string().optional(),
  accountType: z.string().optional(),
  accountNumberLast4: z.string().optional(),
  // Optional per chunk: only first/last chunks carry balances/dates.
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  openingBalance: z.number().optional(),
  closingBalance: z.number().optional(),
  transactions: z.array(AiStatementTransactionSchema).optional(),
});

/** Split statement text into line-boundary chunks so no single AI call
 * carries a whole large statement. Exported for tests. */
export function splitStatementTextChunks(text: string, maxChars = 12000): string[] {
  if (text.length <= maxChars) {
    return [text];
  }
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current.length > 0 && current.length + line.length + 1 > maxChars) {
      chunks.push(current);
      current = '';
    }
    // A single very long line is hard-split rather than sent whole.
    let rest = line;
    while (rest.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    current = current ? `${current}\n${rest}` : rest;
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

type AiStatementData = z.infer<typeof AiStatementSchema>;

@Injectable()
export class AiStatementParser implements IStatementParser {
  constructor(@Inject(AI_GATEWAY_TOKEN) private readonly aiGateway: AiGatewayService) {}

  async parse(content: string | Buffer): Promise<ParsedStatementResult> {
    const rawBuffer = Buffer.isBuffer(content)
      ? content
      : Buffer.from(content, content.startsWith('%PDF') ? 'utf-8' : 'base64');

    let textContent = '';
    if (rawBuffer.toString('binary').includes('%PDF-')) {
      textContent = await extractTextFromPdfBuffer(rawBuffer);
    } else {
      textContent = rawBuffer.toString('utf-8');
    }

    // Chunked extraction: one AI call per ~12k chars, each with an
    // enforced timeout, instead of one whole-statement payload.
    const chunks = splitStatementTextChunks(textContent);
    const merged: AiStatementData = { transactions: [] };
    for (let i = 0; i < chunks.length; i++) {
      const result = await this.aiGateway.extractStructuredWithFallback<AiStatementData>({
        systemPrompt: `You are an expert forensic accountant. Extract ALL transaction entries, opening balance, and closing balance from this bank statement text.

CRITICAL EXTRACTION RULES:
1. 'openingBalance': Extract the BEGINNING BALANCE / BAKI AWAL / BAKI PEMBUKAAN shown at the top of the statement (page 1).
2. 'closingBalance': Extract the ENDING BALANCE / BAKI AKHIR / BAKI PENUTUP shown at the end of the statement (last page).
3. 'transactions': Extract EVERY transaction line across ALL pages from start to end without omitting any line.
4. Date parsing: If entry dates are in 'DD/MM' or 'DD/MM/YY' format (e.g. '01/06'), combine with the statement year (e.g. '2026') to output 'YYYY-MM-DD' (e.g. '2026-06-01').
5. Amount signs:
   - Suffix '-' or 'DR' (e.g. 1,500.00- or 1500.00DR) means DEBIT (withdrawal/outflow). Represent as a negative number (e.g. -1500.00).
   - Suffix '+' or 'CR' or plain numbers (e.g. 1,500.00+ or 1500.00) means CREDIT (deposit/inflow). Represent as a positive number (e.g. 1500.00).
6. Multi-line narratives: Combine sub-lines and reference IDs into a single clean 'description' string for each transaction.
7. Ensure Opening Balance + sum(transactions.amount) == Closing Balance.
8. Footer summary lines (TOTAL DEBIT, TOTAL CREDIT, ENDING BALANCE, JUMLAH KELUAR/MASUK, BAKI AKHIR) are NOT transactions: never return them as rows.

You must return ONLY a JSON object matching this schema:
{
  "bankName": "string (optional)",
  "accountType": "CHECKING | SAVINGS | CREDIT_CARD (optional)",
  "accountNumberLast4": "string (optional)",
  "startDate": "YYYY-MM-DD",
  "endDate": "YYYY-MM-DD",
  "openingBalance": number,
  "closingBalance": number,
  "transactions": [
    {
      "date": "YYYY-MM-DD",
      "description": "string",
      "amount": number
    }
  ]
}
NOTE: This is part ${i + 1} of ${chunks.length} of the statement. Extract only transactions in this part. Include openingBalance/startDate only if shown in this part, closingBalance/endDate only if shown in this part.`,
        documentTextOrImageBase64: chunks[i]!,
        schema: AiStatementSchema,
        timeoutMs: 60000,
      });
      const part = result.data;
      merged.bankName = merged.bankName || part.bankName;
      merged.accountType = merged.accountType || part.accountType;
      merged.accountNumberLast4 = merged.accountNumberLast4 || part.accountNumberLast4;
      if (merged.openingBalance === undefined && part.openingBalance !== undefined) {
        merged.openingBalance = part.openingBalance;
      }
      if (part.closingBalance !== undefined) {
        merged.closingBalance = part.closingBalance;
      }
      if (part.startDate && (!merged.startDate || part.startDate < merged.startDate)) {
        merged.startDate = part.startDate;
      }
      if (part.endDate && (!merged.endDate || part.endDate > merged.endDate)) {
        merged.endDate = part.endDate;
      }
      (merged.transactions ??= []).push(...(part.transactions ?? []));
    }
    const data = merged;

    let totalDebitsCents = 0n;
    let totalCreditsCents = 0n;

    // Use cents for exact math
    const openingBalanceCents = BigInt(Math.round((data.openingBalance ?? 0) * 100));
    const closingBalanceCents = BigInt(Math.round((data.closingBalance ?? 0) * 100));
    let calculatedBalanceCents = openingBalanceCents;

    const parsedTransactions = dropSummaryTransactions(data.transactions ?? []).map(
      (tx: { date: string; description: string; amount: number }) => {
        const amountCents = BigInt(Math.round(tx.amount * 100));

        if (amountCents < 0n) {
          // Debit
          // Math.abs on BigInt can be done by negating it
          totalDebitsCents += -amountCents;
        } else {
          // Credit
          totalCreditsCents += amountCents;
        }
        calculatedBalanceCents += amountCents;

        return {
          date: tx.date,
          description: tx.description,
          amountCents,
        };
      },
    );

    if (
      data.openingBalance !== undefined &&
      data.closingBalance !== undefined &&
      calculatedBalanceCents !== closingBalanceCents
    ) {
      throw new ValidationError(
        `AI Mathematical validation failed: Opening Balance (${openingBalanceCents}) + Net (${totalCreditsCents - totalDebitsCents}) != Closing Balance (${closingBalanceCents})`,
      );
    }

    const txDates = parsedTransactions.map((tx) => tx.date).sort();
    return {
      startDate: data.startDate || txDates[0] || new Date().toISOString().slice(0, 10),
      endDate: data.endDate || txDates[txDates.length - 1] || new Date().toISOString().slice(0, 10),
      openingBalanceCents,
      closingBalanceCents,
      totalDebitsCents,
      totalCreditsCents,
      transactions: parsedTransactions,
      bankName: data.bankName,
      accountType: data.accountType as 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD' | undefined,
      accountNumberLast4: data.accountNumberLast4,
    };
  }
}
