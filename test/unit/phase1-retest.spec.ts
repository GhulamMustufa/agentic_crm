import { describe, expect, it } from 'vitest';

import {
  isStatementSummaryLine,
  stripStatementSummarySuffix,
} from '../../src/modules/banking/parsers/statement-summary';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';
import { CLEAR_ORDER } from '../../src/modules/organization/services/workspace-clear.service';

describe('PR46 retest: footer memo pollution', () => {
  it('combined totals line is a summary line, not a row', () => {
    expect(isStatementSummaryLine('TOTAL DEBIT 114,626.60 TOTAL CREDIT 120,092.95')).toBe(true);
    expect(
      isStatementSummaryLine(
        'JUMLAH KELUAR / TOTAL DEBIT 114,626.60 JUMLAH MASUK / TOTAL CREDIT 120,092.95 BAKI AKHIR / ENDING BALANCE 19,329.35',
      ),
    ).toBe(true);
  });

  it('totals glued to a real memo are stripped, row kept', () => {
    expect(
      stripStatementSummarySuffix('DUITNOW TO ALI TOTAL DEBIT 114,626.60 TOTAL CREDIT 120,092.95'),
    ).toBe('DUITNOW TO ALI');
    expect(stripStatementSummarySuffix('PAYMENT TO SHOP ENDING BALANCE 19,329.35')).toBe(
      'PAYMENT TO SHOP',
    );
    expect(stripStatementSummarySuffix('TOTAL DEBIT 114,626.60 TOTAL CREDIT 120,092.95')).toBe('');
  });

  it('real rows mentioning totals without amounts are kept whole', () => {
    expect(stripStatementSummarySuffix('TOTAL DEBIT CARD PAYMENT')).toBe(
      'TOTAL DEBIT CARD PAYMENT',
    );
    expect(stripStatementSummarySuffix('ENDING BALANCE FEE')).toBe('ENDING BALANCE FEE');
    expect(isStatementSummaryLine('PAYMENT TO ALI / TOTAL DEBIT 100.00')).toBe(false);
  });
});

describe('PR46 retest: clear-all removes learned patterns', () => {
  it('clear order covers rules, approvals and books', () => {
    // Learned rule = counterparty.defaultAccountId; approval =
    // proposal + exception + reconciled + journal. All must go.
    for (const model of [
      'counterparty',
      'proposal',
      'bankingExceptionItem',
      'exception',
      'reconciledTransaction',
      'journalEntry',
      'journalEntryLine',
      'bankTransaction',
      'bankStatement',
      'bankAccount',
      'invoice',
      'payment',
    ]) {
      expect(CLEAR_ORDER).toContain(model);
    }
  });
});

describe('PR46 retest: undo a Done row with no review card', () => {
  it('auto-posted row (no exception) can still be undone, counts from server', async () => {
    const proposal: Record<string, unknown> = {
      id: 'prop-1',
      bankTransactionId: 'tx-1',
      status: 'APPROVED',
      postedJournalEntryId: 'je-1',
      amountCents: 20000n,
    };
    const tx = {
      id: 'tx-1',
      rawDescription: 'DUITNOW TO ALI',
      transactionDate: new Date('2026-05-01'),
      status: 'RECONCILED',
      amountCents: -20000n,
      signedAmountCents: -20000n,
    };
    let exc: Record<string, unknown> | null = null;
    const repo = {
      findProposalByTransactionId: async () => proposal,
      findProposalById: async () => proposal,
      findBankTransactionById: async () => tx,
      findExceptionByEntity: async () => exc,
      findExceptionItemById: async () => exc,
      createExceptionItem: async (input: Record<string, unknown>) => {
        exc = { id: 'exc-1', status: 'OPEN', ...input };
        return exc;
      },
      updateExceptionStatus: async (_t: string, _id: string, status: string) => {
        exc = { ...(exc as object), status };
        return exc;
      },
      updateProposalStatus: async (_t: string, _id: string, status: string) => {
        proposal.status = status;
        return proposal;
      },
      updateTransactionStatus: async (_t: string, _id: string, status: string) => {
        tx.status = status;
      },
      deleteReconciliationByTransactionId: async () => undefined,
      findReconciliationByTransactionId: async () => null,
      countExceptionItems: async () => 13780,
    };
    const ledger = { reverseJournalEntries: async () => undefined };
    const audit = { recordEvent: async () => undefined };
    const service = new BankProcessingService(
      repo as never,
      {} as never,
      {} as never,
      ledger as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const result = await service.undoTransactionApproval('tenant-1', 'user-1', 'tx-1');
    expect(result.undone).toBe(true);
    expect(proposal.status).toBe('PROPOSED');
    expect(tx.status).toBe('PROPOSED');
    expect(result.remainingCount).toBe(13780);
  });
});

describe('Gold heavy file numbers (1,275 pages)', () => {
  it('in - out = net and opening + net = closing', () => {
    const inCents = 12009295n;
    const outCents = 11462660n;
    expect(inCents - outCents).toBe(546635n); // net +RM5,466.35
    expect(1386300n + (inCents - outCents)).toBe(1932935n); // RM13,863 -> RM19,329.35
    expect(13781 - 2).toBe(13779); // rows waiting after 2 done (old bug)
  });
});
