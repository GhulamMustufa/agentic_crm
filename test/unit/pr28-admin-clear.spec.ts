import { describe, expect, it, vi } from 'vitest';

import { AdminService } from '../../src/modules/admin/services/admin.service';

const MODELS = [
  'paymentAllocation',
  'payment',
  'invoiceLine',
  'invoice',
  'reconciledTransaction',
  'proposal',
  'bankingExceptionItem',
  'bankTransaction',
  'bankStatement',
  'bankAccount',
  'journalEntryLine',
  'journalEntry',
  'accountMonthlyBalance',
  'transaction',
  'exception',
  'counterparty',
  'payrollItem',
  'payrollRun',
  'compensationConfig',
  'employee',
  'inventoryAlert',
  'stockMovement',
  'stockBatch',
  'product',
  'auditEvent',
];
function make() {
  const tx: Record<string, { deleteMany: ReturnType<typeof vi.fn> }> = {};
  for (const m of MODELS) {
    tx[m] = { deleteMany: vi.fn(async () => ({ count: 3 })) };
  }
  const count = () => vi.fn(async () => 7);
  const prisma = {
    tenant: { findUnique: vi.fn() },
    bankStatement: {
      findMany: vi.fn(async () => [
        { metadata: { storedObjectKey: 'tenants/t1/a.pdf' } },
        { metadata: { storedObjectKey: 'tenants/other/b.pdf' } },
      ]),
      count: count(),
    },
    bankTransaction: { count: count() },
    bankingExceptionItem: { count: count() },
    invoice: { count: count() },
    journalEntry: { count: count() },
    $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const audit = { log: vi.fn(async () => ({})) };
  const storage = { deleteObject: vi.fn(async () => undefined) };
  const config = { get: () => 'boss@company.com' };
  const s = new AdminService(prisma as never, config as never, audit as never, storage as never);
  return { s, prisma, tx, audit, storage };
}
const admin = { userId: 'a1', email: 'boss@company.com' };
const realTenant = {
  id: 't1',
  legalName: 'GM Labs',
  slug: 'gm-labs',
  memberships: [{ user: { email: 'boss@company.com' } }],
};

describe('admin clear test data', () => {
  it('preview: non-admin 403, admin gets counts + isTest flag', async () => {
    const { s, prisma } = make();
    prisma.tenant.findUnique.mockResolvedValue(realTenant);
    await expect(s.clearPreview({ userId: 'x', email: 'no@x.com' }, 't1')).rejects.toMatchObject({
      statusCode: 403,
    });
    const p = await s.clearPreview(admin, 't1');
    expect(p).toMatchObject({
      name: 'GM Labs',
      isTest: false,
      statements: 7,
      rows: 7,
      needOk: 7,
      invoices: 7,
      bookEntries: 7,
      files: 1,
    });
  });

  it('real company: wrong name or missing second confirm deletes nothing', async () => {
    const { s, prisma, tx } = make();
    prisma.tenant.findUnique.mockResolvedValue(realTenant);
    await expect(s.clearTestData(admin, 't1', 'Wrong', 'CLEAR ALL DATA')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(s.clearTestData(admin, 't1', 'GM Labs', '')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(s.clearTestData(admin, 't1', 'GM Labs', 'clear')).rejects.toMatchObject({
      statusCode: 400,
    });
    for (const m of Object.values(tx)) {
      expect(m.deleteMany).not.toHaveBeenCalled();
    }
  });

  it('real company with double confirm clears only that tenant, files scoped, audit logged', async () => {
    const { s, prisma, tx, audit, storage } = make();
    prisma.tenant.findUnique.mockResolvedValue(realTenant);
    const res = await s.clearTestData(admin, 't1', 'GM Labs', 'CLEAR ALL DATA');
    expect(res.deleted.bankTransaction).toBe(3);
    for (const [name, m] of Object.entries(tx)) {
      // Audit history stays (round 2 safe default, hash chain).
      if (name === 'auditEvent') {
        expect(m.deleteMany).not.toHaveBeenCalled();
      } else {
        expect(m.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 't1' } });
      }
    }
    expect(storage.deleteObject).toHaveBeenCalledTimes(1);
    expect(storage.deleteObject).toHaveBeenCalledWith('tenants/t1/a.pdf');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADMIN_TEST_DATA_CLEARED', tenantId: 't1' }),
    );
  });

  it('TEST company needs typed name only; non-admin blocked', async () => {
    const { s, prisma } = make();
    prisma.tenant.findUnique.mockResolvedValue({
      id: 't1',
      legalName: 'TEST Co',
      slug: 'test-co',
      memberships: [{ user: { email: 'a+agentic-test@example.com' } }],
    });
    await expect(
      s.clearTestData({ userId: 'x', email: 'no@x.com' }, 't1', 'TEST Co', ''),
    ).rejects.toMatchObject({ statusCode: 403 });
    const res = await s.clearTestData(admin, 't1', 'TEST Co', '');
    expect(res.name).toBe('TEST Co');
  });
});
