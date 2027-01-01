/**
 * Easy words for the whole app (Phase 1).
 * Owner word first, accountant word small beside it.
 * One flow: Upload -> Check -> Approve -> Reports.
 */
export const EASY_WORDS = {
  ledger: 'All money rows (Ledger)',
  clusters: 'Same-name groups',
  reconciliation: 'Match with bank (Reconciliation)',
  trialBalance: 'Books balance check (Trial Balance)',
  category: 'What it was for',
  debit: 'Money out (Debit)',
  credit: 'Money in (Credit)',
  journalEntry: 'One money record',
  chartOfAccounts: 'Money names list (Chart of Accounts)',
  receivable: 'Customers owe you',
  payable: 'Bills you must pay',
  vendor: 'Supplier',
  statementHistory: 'Your bank files',
  workspace: 'Your company',
  readyForOk: 'Ready for your OK',
  needsHelp: 'Needs your help',
} as const;

/** Top menu follows the 4 steps; quiet second menu after. */
export const NAV_STEPS = [
  { label: '1 · Upload', href: '/banking', step: 1 },
  { label: '2 · Check', href: '/exceptions', step: 2 },
  { label: '3 · Approve', href: '/exceptions#approve-groups', step: 3 },
  { label: '4 · Reports', href: '/reports', step: 4 },
  { label: 'Home', href: '/overview', step: 0 },
  { label: 'All money rows', href: '/transactions', step: 0 },
  { label: 'Invoices', href: '/invoices', step: 0 },
  { label: 'Contacts', href: '/contacts', step: 0 },
  { label: 'Settings', href: '/settings', step: 0 },
] as const;

/**
 * One active menu item only: Check (/exceptions) and Approve
 * (/exceptions#approve-groups) share a page, so the hash decides.
 */
export function isNavItemActive(href: string, pathname: string, hash: string): boolean {
  const [path, frag] = href.split('#');
  if (pathname !== path && !(path !== '/' && pathname.startsWith(`${path}/`))) return false;
  if (frag) return hash === `#${frag}`;
  // Plain page item: not active while an in-page step hash is showing.
  return hash !== '#approve-groups' || path !== '/exceptions';
}
