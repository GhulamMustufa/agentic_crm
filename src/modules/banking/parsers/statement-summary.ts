/**
 * Footer summary lines are not transactions (31 Dec 2026 QA gate).
 * Banks print totals/balances after the last row, e.g.
 * "JUMLAH KELUAR / TOTAL DEBIT 114,626.60" or
 * "BAKI AKHIR / ENDING BALANCE 1,100.00". Those lines must never
 * become a row, and must never be glued onto the last real row's
 * description (search then matches the wrong row).
 *
 * Anchored rule (round 2): the summary label must be the label of
 * the line - at the start (after an optional date), optionally
 * bilingual "LABEL / LABEL" - and only an amount / count may follow
 * it. A real row that merely contains the words, like
 * "SHOP TOTAL DEBIT 100.00", "TOTAL DEBIT CARD PAYMENT" or
 * "ENDING BALANCE FEE", is kept.
 */
const SUMMARY_LABEL =
  '(?:total\\s+(?:amount\\s+)?(?:debits?|credits?|withdrawals?|deposits?|debited|credited|out|in)|(?:debits?|credits?)\\s+total|grand\\s+totals?|jumlah\\s+(?:keluar|masuk|debit|kredit|keseluruhan)|(?:ending|closing|beginning|opening|ledger|available)\\s+balances?|baki\\s+(?:akhir|awal|legar|penutup|pembukaan)|balances?\\s+(?:c\\/f|b\\/f|carried\\s+forward|brought\\s+forward|forward)|(?:carried|brought)\\s+forward\\s+balances?)';

const LABEL_AT_START = new RegExp(`^${SUMMARY_LABEL}\\b`, 'i');

// After the label only money/count punctuation may follow:
// "TOTAL DEBITS: RM 1,000.00", "CLOSING BALANCE (RM) 1,100.00",
// "TOTAL DEBIT 3 TRANSACTIONS 100.00", "TOTAL DEBIT 100.00- 900.00".
const AMOUNT_TAIL =
  /^(?:\s*(?:[:|=()\-\u2013\u2014]|\b(?:rm|myr|usd|eur|gbp|sgd)\b|\$|\u20ac|\u00a3|[\d,]+(?:\.\d+)?[+-]?|\b(?:dr|cr|transactions?|items?|entries|records?)\b))*\s*$/i;

const DATE_PREFIX =
  /^(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2,4})\s+/i;

function isSummarySegment(segment: string): boolean {
  const text = segment.trim().replace(DATE_PREFIX, '');
  if (!text) {
    return false;
  }
  if (/^(?:summary|ringkasan)$/i.test(text)) {
    return true;
  }
  const match = text.match(LABEL_AT_START);
  if (!match) {
    return false;
  }
  return AMOUNT_TAIL.test(text.slice(match[0].length));
}

const AMOUNT_TOKEN =
  /^\s*(?:[:|=()\-\u2013\u2014]|\b(?:rm|myr|usd|eur|gbp|sgd)\b|\$|\u20ac|\u00a3|[\d,]+(?:\.\d+)?[+-]?|\b(?:dr|cr|transactions?|items?|entries|records?)\b)/i;

/**
 * A run of summary labels + amounts, nothing else. Banks print the
 * whole footer on one line: "TOTAL DEBIT 114,626.60 TOTAL CREDIT
 * 120,092.95 ENDING BALANCE 19,329.35" (PR46 retest). The old
 * one-label check missed that, so the line was glued onto the last
 * real row. Bilingual pairs ("JUMLAH KELUAR / TOTAL DEBIT ...")
 * count as one label. At least one amount must be present, so
 * "TOTAL DEBIT CARD PAYMENT" is never a summary.
 */
function isSummaryRun(text: string): boolean {
  let rest = text.trim().replace(DATE_PREFIX, '');
  let labels = 0;
  let amounts = 0;
  while (rest) {
    const label = rest.match(LABEL_AT_START);
    if (!label) {
      return false;
    }
    labels++;
    rest = rest.slice(label[0].length).trimStart();
    // Bilingual second label after a slash, before the amount.
    if (rest.startsWith('/')) {
      const second = rest.slice(1).trimStart().match(LABEL_AT_START);
      if (second) {
        rest = rest.slice(1).trimStart().slice(second[0].length).trimStart();
      }
    }
    // Consume amount/count tokens until the next label or the end.
    for (;;) {
      if (!rest || LABEL_AT_START.test(rest)) {
        break;
      }
      const token = rest.match(AMOUNT_TOKEN);
      if (!token || !token[0].trim()) {
        return false;
      }
      if (/\d/.test(token[0])) {
        amounts++;
      }
      rest = rest.slice(token[0].length).trimStart();
    }
  }
  return labels > 0 && amounts > 0;
}

export function isStatementSummaryLine(line: string): boolean {
  const text = (line || '').trim();
  if (!text) {
    return false;
  }
  if (isSummarySegment(text) || isSummaryRun(text)) {
    return true;
  }
  // Bilingual footer: every side of the slash must itself be a
  // summary label (or the word Summary/Ringkasan). A real row like
  // "PAYMENT TO ALI / TOTAL DEBIT 100.00" is kept.
  if (text.includes('/')) {
    const segments = text.split('/');
    return segments.length > 1 && segments.every((s) => isSummarySegment(s));
  }
  return false;
}

const LABEL_ANYWHERE = new RegExp(`\\b${SUMMARY_LABEL}\\b`, 'gi');

/**
 * Cut footer totals glued onto a real row's memo:
 * "DUITNOW TO ALI TOTAL DEBIT 114,626.60 TOTAL CREDIT ..." keeps
 * only "DUITNOW TO ALI". The row itself is kept; only the summary
 * suffix goes. A memo that merely mentions totals with no amount
 * ("TOTAL DEBIT CARD PAYMENT") is returned whole.
 */
export function stripStatementSummarySuffix(description: string): string {
  const text = (description || '').trim();
  if (!text) {
    return text;
  }
  if (isStatementSummaryLine(text)) {
    return '';
  }
  LABEL_ANYWHERE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABEL_ANYWHERE.exec(text)) !== null) {
    if (match.index === 0) {
      continue;
    }
    const suffix = text.slice(match.index);
    if (isSummaryRun(suffix)) {
      return text
        .slice(0, match.index)
        .replace(/[\s|*\u2013\u2014-]+$/, '')
        .trim();
    }
  }
  return text;
}

/** Drop AI-returned summary rows before totals are counted. */
export function dropSummaryTransactions<T extends { description: string }>(rows: T[]): T[] {
  return rows
    .filter((r) => !isStatementSummaryLine(r.description))
    .map((r) => ({ ...r, description: stripStatementSummarySuffix(r.description) }));
}
