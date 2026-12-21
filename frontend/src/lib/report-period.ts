export interface ReportPeriod {
  id: string;
  periodName: string;
  startDate?: string;
  endDate?: string;
  status?: string;
}

/** Latest month first, so the month with the newest money is one tap away. */
export function sortPeriodsLatestFirst(periods: ReportPeriod[]): ReportPeriod[] {
  return [...periods].sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''));
}

const nonZero = (value: string | number | undefined): boolean => Number(value || 0) !== 0;

/**
 * True only when recorded money exists. The server returns every revenue /
 * expense account even at zero, so counting rows would call an empty
 * month "has data" and hide the plain empty message.
 */
export function reportHasMoney(report: {
  revenues?: Array<{ amountCents: string | number }>;
  expenses?: Array<{ amountCents: string | number }>;
  assets?: Array<{ amountCents: string | number }>;
  liabilities?: Array<{ amountCents: string | number }>;
  equity?: Array<{ amountCents: string | number }>;
  rows?: Array<{ debitCents: string | number; creditCents: string | number }>;
}): boolean {
  const lines = [
    ...(report.revenues ?? []),
    ...(report.expenses ?? []),
    ...(report.assets ?? []),
    ...(report.liabilities ?? []),
    ...(report.equity ?? []),
  ];
  if (lines.some((line) => nonZero(line.amountCents))) return true;
  return (report.rows ?? []).some((row) => nonZero(row.debitCents) || nonZero(row.creditCents));
}

/** Plain empty-state words that name the empty month. */
export function emptyReportMessage(selectedPeriodName?: string): {
  title: string;
  body: string;
} {
  if (selectedPeriodName) {
    return {
      title: `No money recorded in ${selectedPeriodName} yet`,
      body: 'This month is empty. Your recorded money may be in another month — tap below to see the latest month with money.',
    };
  }
  return {
    title: 'No money recorded yet',
    body: 'Upload a bank statement and approve the rows that need your OK. Your profit will show here.',
  };
}
