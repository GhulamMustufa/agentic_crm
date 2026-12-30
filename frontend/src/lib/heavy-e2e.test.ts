import { describe, expect, it } from 'vitest';
import {
  BATCH_QUEUE_STORAGE_KEY,
  clearLocalUploadQueue,
  directionAwareSuggestion,
  transactionStatusLabel,
} from './heavy-e2e';

describe('clear-all also clears local Files being read', () => {
  it('removes the stale batch queue key', () => {
    const store = new Map([[BATCH_QUEUE_STORAGE_KEY, '[{"fileName":"old.pdf"}]']]);
    clearLocalUploadQueue({
      removeItem: (k: string) => void store.delete(k),
    });
    expect(store.has(BATCH_QUEUE_STORAGE_KEY)).toBe(false);
  });
});

describe('category suggestion matches money direction', () => {
  it('money-in never defaults to an expense category', () => {
    const s = directionAwareSuggestion(true, 'new payee customer payment');
    expect(s.code).toBe('4010');
    expect(s.category).toContain('Sales Revenue');
  });
  it('money-in software keyword is not software expense', () => {
    expect(directionAwareSuggestion(true, 'google software refund').code).not.toBe('6010');
  });
  it('money-out keeps expense suggestion', () => {
    expect(directionAwareSuggestion(false, 'google software').code).toBe('6010');
    expect(directionAwareSuggestion(false, 'new payee').code).toBe('5020');
  });
});

describe('status label while awaiting OK', () => {
  it('PROPOSED/AI_MATCHED says waiting, not sorted', () => {
    expect(transactionStatusLabel('AI_MATCHED')).toBe('Ready for your OK');
    expect(transactionStatusLabel('PENDING_REVIEW')).toBe('Needs your OK');
    expect(transactionStatusLabel('RECONCILED')).toBe('Done');
  });
});
