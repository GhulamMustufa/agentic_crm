import * as fs from 'fs';
import * as path from 'path';

import { describe, it, expect, vi } from 'vitest';

import { CsvStatementParser } from '../../src/modules/banking/parsers/csv-statement.parser';
import { BankProcessingService } from '../../src/modules/banking/services/bank-processing.service';

const MESSY = [
  'date,description,amount',
  '01/12/2026,SAMPLE sale,-200',
  '02/12/2026,SAMPLE refund,200',
  '03/12/2026,,0',
  '03/12/2026,SAMPLE duplicate row,-50',
  '03/12/2026,SAMPLE duplicate row,-50',
  '99/99/2026,SAMPLE bad date row,abc',
].join('\n');

describe('P1 QA: messy CSV keeps good rows, lists every bad row', () => {
  it('keeps good rows and lists bad rows 4 and 7 (duplicate flagged later in review) with easy reasons', async () => {
    const result = await new CsvStatementParser().parse(MESSY);
    expect(result.transactions).toHaveLength(4);
    expect(result.totalDebitsCents).toBe(30000n);
    expect(result.totalCreditsCents).toBe(20000n);
    expect(result.skippedRows?.map((r) => r.row)).toEqual([4, 7]);
    const reasons = (result.skippedRows ?? []).map((r) => r.reason).join(' | ');
    expect(reasons).toMatch(/missing|empty/i);
    expect(reasons).toMatch(/date|amount/i);
    // Surfaced to the user through statement metadata.
    expect(result.metadata?.skippedRows).toEqual(result.skippedRows);
    expect(result.metadata?.keptRowCount).toBe(4);
  });

  it('all-bad file fails listing every bad row, not just the first', async () => {
    const allBad = ['date,description,amount', '99/99/2026,X,abc', '01/12/2026,,0'].join('\n');
    await expect(new CsvStatementParser().parse(allBad)).rejects.toThrow(/Row 2[\s\S]*Row 3/);
  });

  it('bad calendar date 31/02 is a bad row, good row still kept', async () => {
    const csv = ['date,description,amount', '31/02/2026,X,-10', '01/12/2026,Y,-10'].join('\n');
    const result = await new CsvStatementParser().parse(csv);
    expect(result.transactions).toHaveLength(1);
    expect(result.skippedRows?.map((r) => r.row)).toEqual([2]);
  });
});

function makeService(repo: Record<string, unknown>) {
  const audit = { recordEvent: vi.fn().mockResolvedValue(undefined) };
  const svc = Object.create(BankProcessingService.prototype) as BankProcessingService;
  Object.assign(svc as unknown as Record<string, unknown>, {
    bankingRepo: repo,
    auditService: audit,
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return svc;
}

describe('P1 QA: safe delete statement / empty account', () => {
  it('deletes unapproved statement in own workspace, returns counts', async () => {
    const repo = {
      findBankStatementById: vi.fn().mockResolvedValue({ id: 's1', fileName: 'sample-good.csv' }),
      deleteBankStatementCascade: vi
        .fn()
        .mockResolvedValue({ deleted: true, transactionCount: 6, approvedCount: 0 }),
    };
    const svc = makeService(repo);
    const out = await svc.deleteStatement('tenant-a', 'user-1', 's1');
    expect(out.deleted).toBe(true);
    expect(out.transactionCount).toBe(6);
    expect(repo.deleteBankStatementCascade).toHaveBeenCalledWith('tenant-a', 's1');
  });

  it('blocks delete when rows already approved / in books', async () => {
    const repo = {
      findBankStatementById: vi.fn().mockResolvedValue({ id: 's1', fileName: 'real.csv' }),
      deleteBankStatementCascade: vi
        .fn()
        .mockResolvedValue({ deleted: false, transactionCount: 6, approvedCount: 2 }),
    };
    const svc = makeService(repo);
    await expect(svc.deleteStatement('tenant-a', 'user-1', 's1')).rejects.toThrow(
      /already.*books|approved/i,
    );
  });

  it('other workspace statement is not found, nothing deleted', async () => {
    const repo = {
      findBankStatementById: vi.fn().mockResolvedValue(null),
      deleteBankStatementCascade: vi.fn(),
    };
    const svc = makeService(repo);
    await expect(svc.deleteStatement('tenant-b', 'user-1', 's1')).rejects.toThrow(/not found/i);
    expect(repo.deleteBankStatementCascade).not.toHaveBeenCalled();
  });

  it('deletes empty bank account, blocks account with statements', async () => {
    const repo = {
      findBankAccountById: vi
        .fn()
        .mockResolvedValue({ id: 'a1', accountName: 'Main Bank Account' }),
      deleteEmptyBankAccount: vi
        .fn()
        .mockResolvedValueOnce({ deleted: true, statementCount: 0, transactionCount: 0 })
        .mockResolvedValueOnce({ deleted: false, statementCount: 1, transactionCount: 6 }),
    };
    const svc = makeService(repo);
    await expect(svc.deleteBankAccount('tenant-a', 'user-1', 'a1')).resolves.toMatchObject({
      deleted: true,
    });
    await expect(svc.deleteBankAccount('tenant-a', 'user-1', 'a1')).rejects.toThrow(
      /delete.*statement first|still has/i,
    );
  });
});

describe('P1 QA: header, 404, register (source checks)', () => {
  const root = path.join(__dirname, '..', '..');
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

  it('signed-in mobile header: short dashboard label, 44px menu, one-line brand', () => {
    const nav = read('frontend/src/app/_components/landing/landing-nav.tsx');
    expect(nav).toMatch(/whitespace-nowrap/);
    expect(nav).toMatch(/min-h-11 min-w-11/);
    // Full words stay for desktop / screen readers, short label on small screens.
    expect(nav).toMatch(/hidden sm:inline[^"]*">Go to Dashboard/);
    expect(nav).toMatch(/sm:hidden[^"]*">Dashboard/);
  });

  it('404 page exists with brand, home and demo links', () => {
    const page = read('frontend/src/app/not-found.tsx');
    expect(page).toMatch(/Back to home/);
    expect(page).toMatch(/\/demo/);
    expect(page).toMatch(/BrandLogo|Agentic Business OS/);
  });

  it('register form uses our clear errors, not browser bubble only', () => {
    const page = read('frontend/src/app/(auth)/register/page.tsx');
    expect(page).toMatch(/noValidate/);
  });

  it('banking page: delete buttons, SAMPLE label, skipped rows, no stale review count', () => {
    const page = read('frontend/src/app/(dashboard)/banking/page.tsx');
    expect(page).toMatch(/Delete statement/);
    expect(page).toMatch(/SAMPLE/);
    expect(page).toMatch(/skippedRows/);
    // Completed queue cards must not keep a stale "Review now (N)" after dismiss:
    // count is hidden once the card is restored from storage on a later visit.
    expect(page).toMatch(/restoredFromStorage/);
  });
});
