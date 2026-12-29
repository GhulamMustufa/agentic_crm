export type DemoDecision = 'pending' | 'approved' | 'rejected';

export interface DemoTransaction {
  id: string;
  dateLabel: string;
  name: string;
  note: string;
  amountCents: number;
  category: string;
}

export type DemoState = Record<string, DemoDecision>;

export interface DemoSummary {
  pending: number;
  approved: number;
  rejected: number;
  approvedInCents: number;
  approvedOutCents: number;
  netApprovedCents: number;
  allDecided: boolean;
}

/** Made-up rows for the public guest demo. Never real money or real people. */
export const SAMPLE_TRANSACTIONS: DemoTransaction[] = [
  {
    id: 'sample-client-payment-1',
    dateLabel: '2 Dec',
    name: 'Sample client payment',
    note: 'AI suggests Sales. Looks like money from a customer.',
    amountCents: 125000,
    category: 'Sales',
  },
  {
    id: 'sample-office-rent',
    dateLabel: '3 Dec',
    name: 'Sample office rent',
    note: 'AI suggests Rent. Same amount every month.',
    amountCents: -60000,
    category: 'Rent',
  },
  {
    id: 'sample-software-tool',
    dateLabel: '5 Dec',
    name: 'Sample software tool',
    note: 'AI suggests Software. Small monthly card payment.',
    amountCents: -4900,
    category: 'Software',
  },
  {
    id: 'sample-supplier-payment',
    dateLabel: '8 Dec',
    name: 'Sample supplier payment',
    note: 'AI suggests Supplies. Please check this one.',
    amountCents: -32000,
    category: 'Supplies',
  },
  {
    id: 'sample-client-payment-2',
    dateLabel: '11 Dec',
    name: 'Sample client payment (second)',
    note: 'AI suggests Sales. Looks like money from a customer.',
    amountCents: 80000,
    category: 'Sales',
  },
  {
    id: 'sample-bank-fee',
    dateLabel: '12 Dec',
    name: 'Sample bank fee',
    note: 'AI suggests Bank fees. Small bank charge.',
    amountCents: -1200,
    category: 'Bank fees',
  },
];

export function createDemoState(transactions: DemoTransaction[] = SAMPLE_TRANSACTIONS): DemoState {
  const state: DemoState = {};
  for (const transaction of transactions) {
    state[transaction.id] = 'pending';
  }
  return state;
}

export function decideDemo(state: DemoState, id: string, decision: DemoDecision): DemoState {
  if (!id || !(id in state)) return state;
  return { ...state, [id]: decision };
}

export function summarizeDemo(transactions: DemoTransaction[], state: DemoState): DemoSummary {
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  let approvedInCents = 0;
  let approvedOutCents = 0;

  for (const transaction of transactions) {
    const decision = state[transaction.id] ?? 'pending';
    if (decision === 'approved') {
      approved += 1;
      if (transaction.amountCents > 0) approvedInCents += transaction.amountCents;
      else approvedOutCents += Math.abs(transaction.amountCents);
    } else if (decision === 'rejected') {
      rejected += 1;
    } else {
      pending += 1;
    }
  }

  return {
    pending,
    approved,
    rejected,
    approvedInCents,
    approvedOutCents,
    netApprovedCents: approvedInCents - approvedOutCents,
    allDecided: pending === 0,
  };
}

export function formatDemoAmount(amountCents: number): string {
  const sign = amountCents < 0 ? '-' : '';
  const absolute = Math.abs(amountCents);
  const dollars = Math.floor(absolute / 100).toLocaleString('en-US');
  const cents = String(absolute % 100).padStart(2, '0');
  return `${sign}US$${dollars}.${cents}`;
}

/** Restore demo choices saved in this browser only. Junk is dropped. */
export function parseDemoState(raw: string | null): DemoState {
  const state = createDemoState();
  if (!raw) return state;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const id of Object.keys(state)) {
      const v = parsed[id];
      if (v === 'approved' || v === 'rejected' || v === 'pending') state[id] = v;
    }
  } catch {
    /* keep fresh state */
  }
  return state;
}
