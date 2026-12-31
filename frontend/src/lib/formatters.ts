const LOCALE_BY_CURRENCY: Record<string, string> = {
  MYR: 'ms-MY',
  USD: 'en-US',
  EUR: 'de-DE',
  GBP: 'en-GB',
  SGD: 'en-SG',
  JPY: 'ja-JP',
  CNY: 'zh-CN',
  AUD: 'en-AU',
  CAD: 'en-CA',
  INR: 'en-IN',
  AED: 'en-AE',
  SAR: 'en-SA',
  PKR: 'en-PK',
  CHF: 'de-CH',
  NZD: 'en-NZ',
  HKD: 'zh-HK',
  SEK: 'sv-SE',
  NOK: 'nb-NO',
  DKK: 'da-DK',
  THB: 'th-TH',
  IDR: 'id-ID',
  PHP: 'en-PH',
  VND: 'vi-VN',
  BRL: 'pt-BR',
  MXN: 'es-MX',
  ZAR: 'en-ZA',
  TRY: 'tr-TR',
};

function getDefaultCurrency(): string {
  if (typeof window !== 'undefined') {
    return localStorage.getItem('agentic_os_currency') || 'MYR';
  }
  return 'MYR';
}

export function formatCurrency(amount: number, currency?: string): string {
  const curr = (currency || getDefaultCurrency()).toUpperCase();
  const locale = LOCALE_BY_CURRENCY[curr] || 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: curr,
    }).format(amount);
  } catch {
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: curr,
      }).format(amount);
    } catch {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'MYR',
      }).format(amount);
    }
  }
}

export function formatIsoDate(dateString: string): string {
  // Date-only (2026-12-31) is a calendar day, not a moment in time:
  // parsing it as UTC midnight shows the day before west of UTC.
  const dateOnly = (dateString || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(dateString);
  if (Number.isNaN(date.getTime())) return dateString || '';
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function getCurrencySymbol(currency?: string): string {
  const curr = (currency || getDefaultCurrency()).toUpperCase();
  switch (curr) {
    case 'MYR':
      return 'RM';
    case 'EUR':
      return '€';
    case 'GBP':
      return '£';
    case 'SGD':
      return 'S$';
    case 'CAD':
      return 'C$';
    case 'AUD':
      return 'A$';
    case 'INR':
      return '₹';
    case 'PKR':
      return 'Rs';
    case 'JPY':
    case 'CNY':
      return '¥';
    case 'AED':
      return 'AED';
    case 'USD':
      return 'US$';
    default:
      return curr;
  }
}
