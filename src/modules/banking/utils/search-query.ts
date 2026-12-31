/**
 * Search precision (31 Dec 2026 QA gate, round 2).
 * - Every word must match (AND), each word may match a different
 *   field: "ali duitnow" finds "DUITNOW TO ALI".
 * - Money matches the exact amount only, never reference digits.
 *   Money forms: "RM120", "RM120.50", "120.5", "120.50", "1,200.50",
 *   "120.50MYR", with an optional sign ("-120.50" money out only,
 *   "+120.50" money in only, "120.50-" bank style). A currency in
 *   the search must match the bank account currency.
 * - "%" and "_" are plain letters, never LIKE wildcards, so a
 *   pattern approve searched with "%" can never take every row.
 * - Caps: over 200 chars or over 8 words matches nothing. Dropping
 *   words would broaden the search, which is never safe for bulk
 *   approve, so an over-cap search fails closed.
 * Plain words keep substring matching so "duit" still finds DUITNOW.
 */
export interface SearchToken {
  text: string;
  /** Exact absolute amount in cents, when the word is money. */
  amountCents?: bigint;
  /** Signed amount when the user typed + or -; direction must match. */
  signedCents?: bigint;
  /** ISO currency when the user typed one (RM -> MYR, $ -> USD). */
  currency?: string;
  /** Over-cap search: matches nothing, anywhere. */
  impossible?: boolean;
}

export const SEARCH_MAX_CHARS = 200;
export const SEARCH_MAX_WORDS = 8;

const CURRENCY_CODES: Record<string, string> = {
  rm: 'MYR',
  myr: 'MYR',
  usd: 'USD',
  us$: 'USD',
  $: 'USD',
  eur: 'EUR',
  '€': 'EUR',
  gbp: 'GBP',
  '£': 'GBP',
  sgd: 'SGD',
  s$: 'SGD',
};

function moneyToken(word: string): SearchToken | null {
  const match = word.match(
    /^([+-]?)(rm|myr|usd|us\$|\$|eur|€|gbp|£|sgd|s\$)?([+-]?)([\d,]+(?:\.\d{1,2})?)([+-]?)(rm|myr|usd|eur|gbp|sgd)?$/i,
  );
  if (!match) {
    return null;
  }
  const [, signBefore, prefix, signAfterPrefix, amount, signAfter, suffix] = match;
  if (!amount) {
    return null;
  }
  const currencyWord = (prefix || suffix || '').toLowerCase();
  const hasCurrency = currencyWord.length > 0;
  const hasDecimal = amount.includes('.');
  const hasComma = amount.includes(',');
  // Plain "120" stays a text word (reference / category code search).
  // Money needs a currency, a decimal point, or comma grouping.
  if (!hasCurrency && !hasDecimal && !hasComma) {
    return null;
  }
  if (prefix && suffix) {
    return null;
  }
  const signs = [signBefore, signAfterPrefix, signAfter].filter(Boolean);
  if (signs.length > 1) {
    return null;
  }
  const [wholeRaw, fractionRaw = ''] = amount.replace(/,/g, '').split('.');
  const whole = (wholeRaw || '0').replace(/^0+(?=\d)/, '');
  const fraction = (fractionRaw + '00').slice(0, 2);
  const amountCents = BigInt(whole) * 100n + BigInt(fraction);
  const sign = signs[0];
  return {
    text: word.toLowerCase(),
    amountCents,
    signedCents: sign ? (sign === '-' ? -amountCents : amountCents) : undefined,
    currency: hasCurrency ? CURRENCY_CODES[currencyWord] : undefined,
  };
}

export function parseSearchQuery(search?: string): SearchToken[] {
  const raw = (search || '').trim();
  if (!raw) {
    return [];
  }
  const words = raw.split(/\s+/);
  if (raw.length > SEARCH_MAX_CHARS || words.length > SEARCH_MAX_WORDS) {
    return [{ text: raw.toLowerCase(), impossible: true }];
  }
  return words.map((word) => moneyToken(word) ?? { text: word.toLowerCase() });
}

/** Escape a word for a SQL LIKE / Prisma `contains` (Postgres LIKE). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function matchesSearch(
  search: string | undefined,
  fields: Array<string | undefined | null>,
  signedAmountCents?: bigint,
  currency?: string,
): boolean {
  const tokens = parseSearchQuery(search);
  if (tokens.length === 0) {
    return true;
  }
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return tokens.every((token) => {
    if (token.impossible) {
      return false;
    }
    if (token.amountCents !== undefined) {
      if (signedAmountCents === undefined) {
        return false;
      }
      if (token.currency && (currency || '').toUpperCase() !== token.currency) {
        return false;
      }
      if (token.signedCents !== undefined) {
        return signedAmountCents === token.signedCents;
      }
      const abs = signedAmountCents < 0n ? -signedAmountCents : signedAmountCents;
      return abs === token.amountCents;
    }
    return haystack.includes(token.text);
  });
}

/**
 * Prisma `where` fragment for bank transactions: AND of tokens,
 * each token OR across text fields (or exact amount for money).
 * Text is LIKE-escaped; money respects sign and account currency.
 * Returns undefined when there is no search.
 */
export function transactionSearchWhere(search?: string): Record<string, unknown> | undefined {
  const tokens = parseSearchQuery(search);
  if (tokens.length === 0) {
    return undefined;
  }
  const textFields = ['rawDescription', 'normalizedPayee', 'referenceNumber', 'categorySuggestion'];
  return {
    AND: tokens.map((token) => {
      if (token.impossible) {
        return { id: '__no_match__' };
      }
      if (token.amountCents !== undefined) {
        const amountWhere =
          token.signedCents !== undefined
            ? { signedAmountCents: token.signedCents }
            : {
                OR: [
                  { signedAmountCents: token.amountCents },
                  { signedAmountCents: -token.amountCents },
                ],
              };
        return token.currency
          ? { AND: [amountWhere, { bankAccount: { currency: token.currency } }] }
          : amountWhere;
      }
      return {
        OR: textFields.map((field) => ({
          [field]: { contains: escapeLike(token.text), mode: 'insensitive' as const },
        })),
      };
    }),
  };
}
