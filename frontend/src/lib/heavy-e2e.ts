// Heavy-file E2E fixes (31 December 2026): shared small helpers so the
// banking page, settings clear-all and review cards agree with each other.

export const BATCH_QUEUE_STORAGE_KEY = 'agentic_os_active_batch_queue';

/** Clear-all must also drop the local "Files being read" queue, or stale
 *  upload cards survive after every server row is deleted. */
export function clearLocalUploadQueue(
  storage: Pick<Storage, 'removeItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
): void {
  try {
    storage?.removeItem(BATCH_QUEUE_STORAGE_KEY);
  } catch {
    // Private mode etc. — server clear already succeeded.
  }
}

/** Category suggestion must match money direction: money-in is income,
 *  never an expense bucket like Software/Subcontractor. */
export function directionAwareSuggestion(
  isInflow: boolean,
  lowerReason: string,
): { category: string; code: string; label: string; question: string } {
  if (isInflow) {
    if (lowerReason.includes('duplicate')) {
      return {
        category: '4010 - Sales Revenue',
        code: '4010',
        label: 'Possible Duplicate',
        question: 'Did this customer pay twice?',
      };
    }
    return {
      category: '4010 - Sales Revenue',
      code: '4010',
      label: 'Money In',
      question: 'Who paid you?',
    };
  }
  if (lowerReason.includes('duplicate')) {
    return {
      category: '6030 - Bank & Processing Fees',
      code: '6030',
      label: 'Possible Duplicate',
      question: 'Did you pay twice?',
    };
  }
  if (
    lowerReason.includes('aws') ||
    lowerReason.includes('software') ||
    lowerReason.includes('google') ||
    lowerReason.includes('figma') ||
    lowerReason.includes('category')
  ) {
    return {
      category: '6010 - Software & Subscriptions',
      code: '6010',
      label: 'Subscription',
      question: 'Confirm software subscription',
    };
  }
  if (lowerReason.includes('receipt')) {
    return {
      category: '5010 - Cost of Goods Sold',
      code: '5010',
      label: 'Receipt Needed',
      question: 'Receipt needed for tax audit proof',
    };
  }
  return {
    category: '5020 - Subcontractor & Freelancer Fees',
    code: '5020',
    label: 'New Payee',
    question: 'Who was paid?',
  };
}

/** PROPOSED rows are still waiting for the user's OK — never "Sorted". */
export function transactionStatusLabel(
  status: 'RECONCILED' | 'AI_MATCHED' | 'PENDING_REVIEW' | string,
): string {
  if (status === 'RECONCILED') return 'Done';
  if (status === 'AI_MATCHED') return 'Ready for your OK';
  return 'Needs your OK';
}
