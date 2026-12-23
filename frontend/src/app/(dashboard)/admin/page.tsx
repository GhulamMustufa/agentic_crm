'use client';
import * as React from 'react';
import { apiClient } from '@/lib/api-client';
import { Button } from '@/components/ui/button';

type Company = { id: string; name: string; status: string; currency: string; members: number; statements: number; rows: number; invoices: number; ownerEmails: string[]; isTest: boolean; createdAt: string };
type User = { id: string; email: string; fullName: string; status: string; companies: number; isAdmin: boolean; createdAt: string };
type Overview = { companies: number; users: number; statements: number; rows: number; suspendedUsers: number; invoices?: number; aiCostEstimateUsd?: number };
type Settings = { freeMonthlyLimit: number; freeMaxPdfPages: number; proPriceUsd: number; firmPriceUsd: number; paymentsEnabled: boolean; announcement: string; announcementOn: boolean };
type Health = { ai: Record<string, boolean>; emailConfigured: boolean; paymentsEnabled: boolean; announcementOn: boolean };
type Audit = { at: string; by: string; action: string; detail: Record<string, unknown> };
type ClearPreview = { name: string; isTest: boolean; statements: number; rows: number; needOk: number; invoices: number; bookEntries: number; files: number };

export default function AdminPage() {
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [companies, setCompanies] = React.useState<Company[]>([]);
  const [users, setUsers] = React.useState<User[]>([]);
  const [error, setError] = React.useState('');
  const [confirm, setConfirm] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState('');
  const [settings, setSettings] = React.useState<Settings | null>(null);
  const [health, setHealth] = React.useState<Health | null>(null);
  const [audit, setAudit] = React.useState<Audit[]>([]);
  const [preview, setPreview] = React.useState<Record<string, ClearPreview>>({});
  const [phrase, setPhrase] = React.useState<Record<string, string>>({});

  const load = React.useCallback(async () => {
    try {
      const [o, c, u, st, h, au] = await Promise.all([
        apiClient.get<{ data: Overview }>('/admin/overview', { silent: true }),
        apiClient.get<{ data: Company[] }>('/admin/companies', { silent: true }),
        apiClient.get<{ data: User[] }>('/admin/users', { silent: true }),
        apiClient.get<{ data: Settings }>('/admin/settings', { silent: true }),
        apiClient.get<{ data: Health }>('/admin/health', { silent: true }),
        apiClient.get<{ data: Audit[] }>('/admin/audit', { silent: true }),
      ]);
      setOverview(o.data); setCompanies(c.data); setUsers(u.data);
      setSettings(st.data); setHealth(h.data); setAudit(au.data); setError('');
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
        <p className="text-sm text-muted-foreground">All companies and users. Clear test data needs typed confirm. Real companies need a second confirm phrase.</p>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[['Companies', overview.companies], ['Users', overview.users], ['Statements', overview.statements], ['Rows', overview.rows], ['Invoices', overview.invoices ?? 0], ['AI cost est. $', overview.aiCostEstimateUsd ?? 0], ['Disabled users', overview.suspendedUsers]].map(([label, value]) => (
          <div key={label as string} className="rounded-lg border bg-background p-4">
            <div className="text-2xl font-semibold">{Number(value).toLocaleString()}</div>
            <div className="text-xs text-muted-foreground">{label}</div>
          </div>
        ))}
      </div>


      {settings && (
        <section className="space-y-3 rounded-lg border bg-background p-4">
          <h2 className="text-lg font-semibold">Common settings</h2>
          <p className="text-sm text-muted-foreground">Change here, no code or deploy needed. Saves with an audit record below.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {([['freeMonthlyLimit', 'Free statements / month'], ['freeMaxPdfPages', 'Free max pages each'], ['proPriceUsd', 'Pro price $/month (display)'], ['firmPriceUsd', 'Firm price $/month (display)']] as const).map(([key, label]) => (
              <label key={key} className="text-sm space-y-1 block">{label}
                <input type="number" min={0} className="border rounded-md px-3 py-2 w-full min-h-11" value={settings[key]}
                  onChange={(e) => setSettings({ ...settings, [key]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
          <label className="text-sm space-y-1 block">Announcement banner (shown in dashboard)
            <input className="border rounded-md px-3 py-2 w-full min-h-11" maxLength={200} value={settings.announcement}
              placeholder="e.g. Short maintenance Sunday 2 AM"
              onChange={(e) => setSettings({ ...settings, announcement: e.target.value })} />
          </label>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={settings.announcementOn}
              onChange={(e) => setSettings({ ...settings, announcementOn: e.target.checked })} /> Banner on</label>
            <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={settings.paymentsEnabled}
              onChange={(e) => setSettings({ ...settings, paymentsEnabled: e.target.checked })} /> Payments on (switch only, no gateway yet)</label>
          </div>
          <Button className="min-h-11" disabled={busy === 'settings'}
            onClick={() => act('settings', '/admin/settings', settings)}>Save settings</Button>
          {health && (
            <p className="text-xs text-muted-foreground">
              Health: AI {Object.entries(health.ai).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(' · ')} · Email {health.emailConfigured ? 'on' : 'off (add RESEND_API_KEY on Render)'}
            </p>
          )}
        </section>
      )}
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
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="min-h-11" disabled={busy === `bonus-${c.id}`}
                onClick={() => act(`bonus-${c.id}`, `/admin/companies/${c.id}/bonus`, { amount: 5 })}>+5 bonus statements this month</Button>
            </div>
            <div className="rounded-md border border-dashed p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">Clear test data</span>
                <Button variant="outline" className="min-h-11" disabled={busy === `preview-${c.id}`}
                  onClick={async () => {
                    setBusy(`preview-${c.id}`);
                    try {
                      const r = await apiClient.get<{ data: ClearPreview }>(`/admin/companies/${c.id}/clear-preview`);
                      setPreview({ ...preview, [c.id]: r.data });
                    } catch { /* toast shows plain reason */ } finally { setBusy(''); }
                  }}>Preview what will delete</Button>
              </div>
              {preview[c.id] && (
                <p className="text-xs text-muted-foreground">
                  Will delete: {preview[c.id].statements} statements · {preview[c.id].rows.toLocaleString()} rows · {preview[c.id].needOk.toLocaleString()} need-OK items · {preview[c.id].invoices} invoices · {preview[c.id].bookEntries} book entries · {preview[c.id].files} files.
                  Company and users stay, so you can upload again. Cannot be undone.
                </p>
              )}
              <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={`Type ${c.name} to clear`} placeholder={`Type "${c.name}" to clear`}
                  className="border rounded-md px-3 py-2 text-sm flex-1 min-h-11"
                  value={confirm[c.id] || ''} onChange={(e) => setConfirm({ ...confirm, [c.id]: e.target.value })} />
                {!c.isTest && (
                  <input aria-label="Type CLEAR ALL DATA to confirm" placeholder="Also type CLEAR ALL DATA"
                    className="border rounded-md px-3 py-2 text-sm flex-1 min-h-11"
                    value={phrase[c.id] || ''} onChange={(e) => setPhrase({ ...phrase, [c.id]: e.target.value })} />
                )}
                <Button variant="destructive" className="min-h-11"
                  disabled={busy === c.id || confirm[c.id] !== c.name || (!c.isTest && phrase[c.id] !== 'CLEAR ALL DATA')}
                  onClick={() => act(c.id, `/admin/companies/${c.id}/clear-test-data`, { confirmName: confirm[c.id], confirmPhrase: phrase[c.id] || '' })}>
                  Clear test data
                </Button>
              </div>
              {!c.isTest && <p className="text-xs text-muted-foreground">Real company: two confirms needed — company name + CLEAR ALL DATA.</p>}
            </div>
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

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Recent admin actions</h2>
        {audit.length === 0 && <p className="text-sm text-muted-foreground">No admin actions yet.</p>}
        {audit.map((a, i) => (
          <p key={i} className="text-xs text-muted-foreground break-all">{new Date(a.at).toLocaleString()} · {a.action} · {a.by} · {JSON.stringify(a.detail)}</p>
        ))}
      </section>
    </div>
  );
}
