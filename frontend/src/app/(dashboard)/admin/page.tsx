'use client';
import * as React from 'react';
import { apiClient } from '@/lib/api-client';
import { Button } from '@/components/ui/button';

type Company = { id: string; name: string; status: string; currency: string; members: number; statements: number; rows: number; invoices: number; ownerEmails: string[]; isTest: boolean; createdAt: string };
type User = { id: string; email: string; fullName: string; status: string; companies: number; isAdmin: boolean; createdAt: string };
type Overview = { companies: number; users: number; statements: number; rows: number; suspendedUsers: number };

export default function AdminPage() {
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [companies, setCompanies] = React.useState<Company[]>([]);
  const [users, setUsers] = React.useState<User[]>([]);
  const [error, setError] = React.useState('');
  const [confirm, setConfirm] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const [o, c, u] = await Promise.all([
        apiClient.get<{ data: Overview }>('/admin/overview', { silent: true }),
        apiClient.get<{ data: Company[] }>('/admin/companies', { silent: true }),
        apiClient.get<{ data: User[] }>('/admin/users', { silent: true }),
      ]);
      setOverview(o.data); setCompanies(c.data); setUsers(u.data); setError('');
    } catch {
      setError('Admin access only. If this is your account, add your email to ADMIN_EMAILS on the server, then sign in again.');
    }
  }, []);
  React.useEffect(() => { load(); }, [load]);

  async function act(key: string, path: string, body: object) {
    setBusy(key);
    try { await apiClient.post(path, body); await load(); }
    catch { /* toast shows plain reason */ } finally { setBusy(''); }
  }

  if (error) return <div className="p-6 max-w-2xl"><h1 className="text-2xl font-semibold mb-2">Admin</h1><p className="text-muted-foreground">{error}</p></div>;
  if (!overview) return <div className="p-6">Loading admin…</div>;

  return (
    <div className="p-4 md:p-6 space-y-8 max-w-6xl">
      <div>
        <h1 className="text-2xl font-semibold">Admin</h1>
        <p className="text-sm text-muted-foreground">All companies and users. Real company data cannot be emptied here — only TEST workspaces.</p>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[['Companies', overview.companies], ['Users', overview.users], ['Statements', overview.statements], ['Rows', overview.rows], ['Disabled users', overview.suspendedUsers]].map(([label, value]) => (
          <div key={label as string} className="rounded-lg border bg-background p-4">
            <div className="text-2xl font-semibold">{Number(value).toLocaleString()}</div>
            <div className="text-xs text-muted-foreground">{label}</div>
          </div>
        ))}
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Companies</h2>
        {companies.map((c) => (
          <div key={c.id} className="rounded-lg border bg-background p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{c.name}</span>
              {c.isTest && <span className="text-xs rounded bg-amber-100 text-amber-800 px-2 py-0.5">TEST</span>}
              <span className="text-xs text-muted-foreground">{c.status} · {c.currency} · {c.members} members · {c.statements} statements · {c.rows.toLocaleString()} rows · {c.invoices} invoices</span>
            </div>
            <p className="text-xs text-muted-foreground break-all">{c.ownerEmails.join(', ')}</p>
            {c.isTest && (
              <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={`Type ${c.name} to empty`} placeholder={`Type "${c.name}" to empty`}
                  className="border rounded-md px-3 py-2 text-sm flex-1 min-h-11"
                  value={confirm[c.id] || ''} onChange={(e) => setConfirm({ ...confirm, [c.id]: e.target.value })} />
                <Button variant="destructive" className="min-h-11" disabled={busy === c.id || confirm[c.id] !== c.name}
                  onClick={() => act(c.id, `/admin/companies/${c.id}/empty`, { confirmName: confirm[c.id] })}>
                  Empty test data
                </Button>
              </div>
            )}
            {c.isTest && <p className="text-xs text-muted-foreground">Deletes statements, rows, invoices and files in this TEST workspace only. Company and users stay. Export/backup first if needed — this cannot be undone.</p>}
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Users</h2>
        {users.map((u) => (
          <div key={u.id} className="rounded-lg border bg-background p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium break-all">{u.email}</span>
              {u.isAdmin && <span className="text-xs rounded bg-blue-100 text-blue-800 px-2 py-0.5">ADMIN</span>}
              <span className="text-xs text-muted-foreground">{u.fullName} · {u.status} · {u.companies} companies</span>
            </div>
            {!u.isAdmin && (
              <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={`Type ${u.email} to confirm`} placeholder="Type exact email to confirm"
                  className="border rounded-md px-3 py-2 text-sm flex-1 min-h-11"
                  value={confirm[u.id] || ''} onChange={(e) => setConfirm({ ...confirm, [u.id]: e.target.value })} />
                {u.status === 'ACTIVE' ? (
                  <Button variant="destructive" className="min-h-11" disabled={busy === u.id || confirm[u.id] !== u.email}
                    onClick={() => act(u.id, `/admin/users/${u.id}/disable`, { confirmEmail: confirm[u.id] })}>Disable user</Button>
                ) : (
                  <Button className="min-h-11" disabled={busy === u.id || confirm[u.id] !== u.email}
                    onClick={() => act(u.id, `/admin/users/${u.id}/enable`, { confirmEmail: confirm[u.id] })}>Enable user</Button>
                )}
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
