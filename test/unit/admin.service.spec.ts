import { describe, expect, it, vi } from 'vitest';

import { AdminService, isTestWorkspace } from '../../src/modules/admin/services/admin.service';

function makePrisma() {
  const del = () => vi.fn(async () => ({ count: 2 }));
  const tx: Record<string, unknown> = {};
  for (const m of [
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
  ]) {
    tx[m] = { deleteMany: del() };
  }
  return {
    tx,
    prisma: {
      user: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
      userSession: { updateMany: vi.fn(async () => ({ count: 1 })) },
      tenant: { findUnique: vi.fn() },
      bankStatement: {
        findMany: vi.fn(async () => [{ metadata: { storedObjectKey: 'tenants/t1/a.pdf' } }]),
      },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    },
  };
}
const admin = { userId: 'admin1', email: 'boss@example.com' };
function svc(prisma: unknown, emails = 'boss@example.com') {
  const audit = { log: vi.fn(async () => ({})) };
  const storage = { deleteObject: vi.fn(async () => undefined) };
  const config = { get: () => emails };
  return {
    s: new AdminService(prisma as never, config as never, audit as never, storage as never),
    audit,
    storage,
  };
}

describe('admin safety', () => {
  it('non-admin gets 403, empty allowlist fails closed', async () => {
    const { prisma } = makePrisma();
    await expect(
      svc(prisma).s.overview({ userId: 'x', email: 'other@example.com' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc(prisma, '').s.overview(admin)).rejects.toMatchObject({ statusCode: 403 });
  });
  it('cannot disable self or another admin', async () => {
    const { prisma } = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: 'admin1',
      email: 'boss@example.com',
      status: 'ACTIVE',
    });
    await expect(
      svc(prisma).s.disableUser(admin, 'admin1', 'boss@example.com'),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('disable needs typed email, then suspends + revokes sessions + audits', async () => {
    const { prisma } = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u2',
      email: 'test+agentic-test@example.com',
      status: 'ACTIVE',
      memberships: [{ tenantId: 't1' }],
    });
    const { s, audit } = svc(prisma);
    await expect(s.disableUser(admin, 'u2', 'wrong@example.com')).rejects.toMatchObject({
      statusCode: 400,
    });
    await s.disableUser(admin, 'u2', 'test+agentic-test@example.com');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'SUSPENDED' } }),
    );
    expect(prisma.userSession.updateMany).toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalled();
  });
  it('empty refuses real workspace, wrong typed name; empties only that tenant', async () => {
    const { prisma, tx } = makePrisma();
    const { s, storage } = svc(prisma);
    prisma.tenant.findUnique.mockResolvedValue({
      id: 't1',
      legalName: 'Real Company',
      slug: 'real',
      memberships: [{ user: { email: 'owner@real.com' } }],
    });
    await expect(s.emptyWorkspace(admin, 't1', 'Real Company')).rejects.toMatchObject({
      statusCode: 403,
    });
    prisma.tenant.findUnique.mockResolvedValue({
      id: 't1',
      legalName: 'TEST Company',
      slug: 'test-co',
      memberships: [{ user: { email: 'a+agentic-test@example.com' } }],
    });
    await expect(s.emptyWorkspace(admin, 't1', 'nope')).rejects.toMatchObject({ statusCode: 400 });
    const res = await s.emptyWorkspace(admin, 't1', 'TEST Company');
    expect(res.deleted.bankTransaction).toBe(2);
    for (const [name, m] of Object.entries(tx) as [
      string,
      { deleteMany: ReturnType<typeof vi.fn> },
    ][]) {
      if (name === 'auditEvent') {
        expect(m.deleteMany).not.toHaveBeenCalled();
      } else {
        expect(m.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 't1' } });
      }
    }
    expect(storage.deleteObject).toHaveBeenCalledWith('tenants/t1/a.pdf');
  });
  it('test workspace detection', () => {
    expect(isTestWorkspace('GM Labs', 'gm', ['ghulam1@gmail.com'])).toBe(false);
    expect(isTestWorkspace('TEST Audit', 'x', ['a@b.com'])).toBe(true);
    expect(isTestWorkspace('Acme', 'acme', ['a+agentic-test@gmail.com'])).toBe(true);
    expect(isTestWorkspace('Latest Foods', 'latest', ['owner@latest.com'])).toBe(false);
  });
});
