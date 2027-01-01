/**
 * "What it was for" choices (Phase 1 easy words).
 * Owner words first, accountant code small in brackets.
 * Server accepts every code here (PICKABLE_CATEGORIES) and
 * re-checks money direction, so a wrong pick cannot post backwards.
 */
export interface CategoryOption {
  code: string;
  name: string;
  type: 'ASSET' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
}

export const STANDARD_CATEGORIES: CategoryOption[] = [
  // Money in
  { code: '4010', name: 'Sales money', type: 'REVENUE' },
  { code: '4020', name: 'Service income', type: 'REVENUE' },
  { code: '4030', name: 'Other income', type: 'REVENUE' },
  { code: '4040', name: 'Refund / money back', type: 'REVENUE' },
  { code: '1200', name: 'Customer paid an invoice', type: 'ASSET' },
  // Money out
  { code: '5010', name: 'Goods & supplies', type: 'EXPENSE' },
  { code: '5020', name: 'Freelancer & contractor pay', type: 'EXPENSE' },
  { code: '6010', name: 'Software & subscriptions', type: 'EXPENSE' },
  { code: '6020', name: 'Office & equipment', type: 'EXPENSE' },
  { code: '6030', name: 'Bank fees', type: 'EXPENSE' },
  { code: '6040', name: 'Professional services', type: 'EXPENSE' },
  { code: '6050', name: 'Travel & meals', type: 'EXPENSE' },
  { code: '6060', name: 'Rent & utilities', type: 'EXPENSE' },
  { code: '6070', name: 'Marketing & advertising', type: 'EXPENSE' },
  { code: '6080', name: 'Delivery & transport', type: 'EXPENSE' },
  { code: '6090', name: 'Staff pay & benefits', type: 'EXPENSE' },
  // Either way
  { code: '3020', name: 'Personal (not business)', type: 'EQUITY' },
];

/** Choices that fit money direction. Never bank code 1010 alone. */
export function categoriesForDirection(direction?: 'INFLOW' | 'OUTFLOW'): CategoryOption[] {
  return STANDARD_CATEGORIES.filter((cat) => {
    if (cat.code === '3020') return true;
    if (direction === 'INFLOW') return cat.type === 'REVENUE' || cat.code === '1200';
    if (direction === 'OUTFLOW') return cat.type === 'EXPENSE';
    return true;
  });
}

/** "Sales money (4010)" — name first, code small, never code alone. */
export function categoryLabel(cat: { code: string; name: string }): string {
  const name = cat.name.replace(/^\d+\s*-\s*/, '').trim();
  return name ? `${name} (${cat.code})` : `What it was for (${cat.code})`;
}
