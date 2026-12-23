/**
 * Plain profit numbers for the top of the Profit report.
 * The server works out the money; this only labels it in easy words.
 * A negative result is a "Loss", shown as a plain positive amount.
 */
export interface ProfitSummary {
  moneyInCents: number;
  moneyOutCents: number;
  resultCents: number;
  /** Amount to show on screen: always positive, the label says Profit or Loss. */
  resultDisplayCents: number;
  resultLabel: 'Profit' | 'Loss';
  isLoss: boolean;
}

const toCents = (value: string | number | null | undefined): number => {
  const cents = Number(value ?? 0);
  return Number.isFinite(cents) ? cents : 0;
};

export function summarizeProfit(input: {
  totalRevenueCents?: string | number | null;
  totalExpenseCents?: string | number | null;
  netIncomeCents?: string | number | null;
}): ProfitSummary {
  const resultCents = toCents(input.netIncomeCents);
  const isLoss = resultCents < 0;
  return {
    moneyInCents: toCents(input.totalRevenueCents),
    moneyOutCents: toCents(input.totalExpenseCents),
    resultCents,
    resultDisplayCents: Math.abs(resultCents),
    resultLabel: isLoss ? 'Loss' : 'Profit',
    isLoss,
  };
}
