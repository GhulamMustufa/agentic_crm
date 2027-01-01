'use client';

import * as React from 'react';
import {
  Sparkles,
  Building2,
  Users,
  User,
  Shield,
  ShieldCheck,
  Save,
  Plus,
  Mail,
  RefreshCw,
  Lock,
  Unlock,
  Calendar,
  AlertTriangle,
  Copy,
  Sliders,
  DollarSign,
  Percent,
  Receipt,
  Clock,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';
import { clearLocalUploadQueue } from '@/lib/heavy-e2e';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiClient } from '@/lib/api-client';
import { Chip } from '@/components/shared/chip';
import { refreshJobCenter } from '@/components/shared/job-center';
import { PageHeader } from '@/components/shared/page-header';
import { SkeletonList } from '@/components/shared/skeleton-list';
import { EmptyState } from '@/components/shared/empty-state';
import { InlineAlert } from '@/components/shared/inline-alert';
import { authStorage, AuthUser } from '@/lib/auth-storage';
import { formatCurrency, formatIsoDate } from '@/lib/formatters';

type SettingsTab = 'ORGANIZATION' | 'TEAM_MEMBERS' | 'MY_PROFILE' | 'AI_GUARDRAILS';

// Easy line for each role, shown under the role name.
const ROLE_HELP: Record<string, string> = {
  OWNER: 'Owner — can do everything',
  CONTROLLER: 'Controller — checks and approves money',
  BOOKKEEPER: 'Bookkeeper — adds invoices and bills',
  AUDITOR: 'Auditor — can only look, cannot change',
};

interface AccountingPeriodState {
  id: string;
  fiscalYearId: string;
  periodNumber: number;
  periodName: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'LOCKED' | 'CLOSED';
  closedAt?: string;
  closedByUserId?: string;
}

interface TenantSettingsState {
  allowAiAutoPosting: boolean;
  autoPostMinConfidence: number; // 0.50 to 1.00
  maxAutoPostAmountCents: string | number;
  requireReceiptAboveCents: string | number;
}

interface TenantDetails {
  id: string;
  slug: string;
  legalName: string;
  taxIdentifier?: string;
  baseCurrency: string;
  timezone: string;
  roleCode?: string;
}

interface TeamMember {
  id: string;
  userId: string;
  roleCode: string;
  status: string;
  createdAt: string;
  user?: {
    id: string;
    email: string;
    fullName: string;
  };
}

interface PendingInvitation {
  id: string;
  email: string;
  roleCode: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  invitedBy?: {
    id: string;
    email: string;
    fullName: string;
  };
}

export default function SettingsPage() {
  const [activeTab, setActiveTab] = React.useState<SettingsTab>('ORGANIZATION');
  const [savedNote, setSavedNote] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [savingSettings, setSavingSettings] = React.useState(false);
  const [savingOrg, setSavingOrg] = React.useState(false);
  const [invitingMember, setInvitingMember] = React.useState(false);

  // Tenant / User Context
  const [currentUser, setCurrentUser] = React.useState<AuthUser | null>(null);
  const [tenantId, setTenantId] = React.useState<string | null>(null);
  const [tenant, setTenant] = React.useState<TenantDetails | null>(null);

  // Settings state
  const [aiSettings, setAiSettings] = React.useState<TenantSettingsState>({
    allowAiAutoPosting: true,
    autoPostMinConfidence: 0.95,
    maxAutoPostAmountCents: 500000,
    requireReceiptAboveCents: 7500,
  });

  // Org state for editing
  const [editOrgName, setEditOrgName] = React.useState('');
  const [editTimezone, setEditTimezone] = React.useState('UTC');
  const [editBaseCurrency, setEditBaseCurrency] = React.useState('USD');

  // Members state
  const [members, setMembers] = React.useState<TeamMember[]>([]);
  const [pendingInvitations, setPendingInvitations] = React.useState<PendingInvitation[]>([]);
  const [revokingInviteId, setRevokingInviteId] = React.useState<string | null>(null);
  const [recentInviteUrl, setRecentInviteUrl] = React.useState<string | null>(null);

  const [inviteModalOpen, setInviteModalOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState('');
  const [inviteRole, setInviteRole] = React.useState<
    'BOOKKEEPER' | 'CONTROLLER' | 'AUDITOR' | 'OWNER'
  >('BOOKKEEPER');

  // Accounting Periods state
  const [periods, setPeriods] = React.useState<AccountingPeriodState[]>([]);
  const [loadingPeriods, setLoadingPeriods] = React.useState(false);
  const [updatingPeriodId, setUpdatingPeriodId] = React.useState<string | null>(null);
  const [initializingFiscalYear, setInitializingFiscalYear] = React.useState(false);
  const [clearName, setClearName] = React.useState('');
  const [clearPhrase, setClearPhrase] = React.useState('');
  const [clearing, setClearing] = React.useState(false);
  const handleClearAll = async () => {
    if (!tenantId) return;
    setClearing(true);
    try {
      await apiClient.post(`/organizations/${tenantId}/clear-all-data`, {
        confirmName: clearName,
        confirmPhrase: clearPhrase,
      });
      clearLocalUploadQueue();
      // Background job now: confirm returns fast, bell shows progress.
      toast.info('Deleting old data in the background. You can keep working — check the bell.', {
        id: 'clear-all-started',
        duration: 8000,
      });
      refreshJobCenter();
      setClearName('');
      setClearPhrase('');
    } catch (e) {
      const err = e as { data?: { message?: string }; message?: string };
      showFriendlyError(err, {
        fallbackTitle: 'Could not clear data',
        onAction: () => void handleClearAll(),
      });
    } finally {
      setClearing(false);
    }
  };

  const loadPeriods = React.useCallback(async () => {
    try {
      setLoadingPeriods(true);
      const res = await apiClient.get<{ data: AccountingPeriodState[] }>('/ledger/periods');
      if (res && res.data) {
        setPeriods(res.data);
      }
    } catch {
      showFriendlyError(new Error('load failed'), {
        fallbackTitle: 'Could not load periods',
        onAction: () => window.location.reload(),
      });
    } finally {
      setLoadingPeriods(false);
    }
  }, []);

  const handleInitializeFiscalYear = async () => {
    try {
      setInitializingFiscalYear(true);
      const currentYear = new Date().getFullYear();
      await apiClient.post('/ledger/fiscal-years', { year: currentYear });
      toast.success(`Fiscal Year ${currentYear} initialized with 12 monthly periods`);
      await loadPeriods();
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not set up the year',
        onAction: () => void handleInitializeFiscalYear(),
      });
    } finally {
      setInitializingFiscalYear(false);
    }
  };

  const handleTogglePeriodStatus = async (period: AccountingPeriodState) => {
    const newStatus = period.status === 'OPEN' ? 'CLOSED' : 'OPEN';
    try {
      setUpdatingPeriodId(period.id);
      await apiClient.patch<{ data: AccountingPeriodState }>(
        `/ledger/periods/${period.id}/status`,
        {
          status: newStatus,
        },
      );
      setPeriods((prev) => prev.map((p) => (p.id === period.id ? { ...p, status: newStatus } : p)));
      toast.success(
        newStatus === 'CLOSED'
          ? `Period ${period.periodName} is now CLOSED. Transactions are locked.`
          : `Period ${period.periodName} has been REOPENED.`,
      );
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not change period',
        onAction: () => void handleTogglePeriodStatus(period),
      });
    } finally {
      setUpdatingPeriodId(null);
    }
  };

  const loadSettingsData = React.useCallback(async (tid: string) => {
    try {
      setLoading(true);
      const [settingsRes, orgRes, membersRes, invitesRes, periodsRes] = await Promise.allSettled([
        apiClient.get<{ data: Record<string, unknown> }>(`/organizations/${tid}/settings`),
        apiClient.get<{ data: TenantDetails }>(`/organizations/${tid}`),
        apiClient.get<{ data: TeamMember[] }>(`/organizations/${tid}/members`),
        apiClient.get<{ data: PendingInvitation[] }>(`/organizations/${tid}/invitations`),
        apiClient.get<{ data: AccountingPeriodState[] }>('/ledger/periods'),
      ]);

      if (settingsRes.status === 'fulfilled' && settingsRes.value.data) {
        const s = settingsRes.value.data;
        setAiSettings({
          allowAiAutoPosting: Boolean(s.allowAiAutoPosting),
          autoPostMinConfidence: Number(s.autoPostMinConfidence ?? 0.95),
          maxAutoPostAmountCents: (s.maxAutoPostAmountCents as number | string) ?? 500000,
          requireReceiptAboveCents: (s.requireReceiptAboveCents as number | string) ?? 7500,
        });
      }

      if (orgRes.status === 'fulfilled' && orgRes.value.data) {
        const org = orgRes.value.data;
        setTenant(org);
        setEditOrgName(org.legalName);
        setEditTimezone(org.timezone || 'UTC');
        setEditBaseCurrency(org.baseCurrency || 'USD');
      }

      if (membersRes.status === 'fulfilled' && membersRes.value.data) {
        setMembers(membersRes.value.data);
      }

      if (invitesRes.status === 'fulfilled' && invitesRes.value.data) {
        setPendingInvitations(invitesRes.value.data);
      }

      if (periodsRes.status === 'fulfilled' && periodsRes.value.data) {
        setPeriods(periodsRes.value.data);
      }
    } catch {
      showFriendlyError(new Error('load failed'), {
        fallbackTitle: 'Could not load company',
        onAction: () => window.location.reload(),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    const user = authStorage.getAuthUser();
    const activeTenantId = authStorage.getActiveTenantId();
    setCurrentUser(user);
    setTenantId(activeTenantId);

    if (activeTenantId) {
      loadSettingsData(activeTenantId);
    } else {
      setLoading(false);
    }
  }, [loadSettingsData]);

  const handleSaveAiGuardrails = async () => {
    if (!tenantId) return;
    try {
      setSavingSettings(true);
      await apiClient.patch(`/organizations/${tenantId}/settings`, {
        allowAiAutoPosting: aiSettings.allowAiAutoPosting,
        autoPostMinConfidence: Number(aiSettings.autoPostMinConfidence),
        maxAutoPostAmountCents: Number(aiSettings.maxAutoPostAmountCents),
        requireReceiptAboveCents: Number(aiSettings.requireReceiptAboveCents),
      });
      toast.success('Safety settings saved');
      setSavedNote('safety');
      setSaveError(null);
    } catch (err: any) {
      setSaveError('Could not save. Check your connection and tap Save again.');
      showFriendlyError(err, {
        fallbackTitle: 'Could not save safety settings',
        onAction: () => void handleSaveAiGuardrails(),
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveOrgDetails = async () => {
    if (!tenantId) return;
    try {
      setSavingOrg(true);
      const res = await apiClient.patch<{ data: TenantDetails }>(`/organizations/${tenantId}`, {
        legalName: editOrgName,
        timezone: editTimezone,
        baseCurrency: editBaseCurrency,
      });
      setTenant(res.data);
      if (res.data?.baseCurrency) {
        authStorage.setTenantCurrency(res.data.baseCurrency);
      }
      toast.success('Company saved');
      setSavedNote('company');
      setSaveError(null);
    } catch (err: any) {
      setSaveError('Could not save. Check your connection and tap Save again.');
      showFriendlyError(err, {
        fallbackTitle: 'Could not save company',
        onAction: () => void handleSaveOrgDetails(),
      });
    } finally {
      setSavingOrg(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId || !inviteEmail.trim()) {
      showFriendlyError(new Error('Please enter a valid email address'));
      return;
    }

    try {
      setInvitingMember(true);
      const res = await apiClient.post<{
        data: {
          invitationId: string;
          email: string;
          roleCode: string;
          debugInviteUrl?: string;
        };
      }>(`/organizations/${tenantId}/members`, {
        email: inviteEmail.trim(),
        roleCode: inviteRole,
      });

      if (res.data?.debugInviteUrl) {
        setRecentInviteUrl(res.data.debugInviteUrl);
        navigator.clipboard.writeText(res.data.debugInviteUrl);
        toast.success(`Invitation created! Secure link copied to clipboard.`);
      } else {
        toast.success(`Invitation sent via Resend to ${inviteEmail}`);
      }

      setInviteEmail('');
      setInviteModalOpen(false);

      const [membersRes, invitesRes] = await Promise.allSettled([
        apiClient.get<{ data: TeamMember[] }>(`/organizations/${tenantId}/members`),
        apiClient.get<{ data: PendingInvitation[] }>(`/organizations/${tenantId}/invitations`),
      ]);
      if (membersRes.status === 'fulfilled' && membersRes.value.data) {
        setMembers(membersRes.value.data);
      }
      if (invitesRes.status === 'fulfilled' && invitesRes.value.data) {
        setPendingInvitations(invitesRes.value.data);
      }
    } catch (err: any) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not send invitation',
        onAction: () => void handleInviteMember(e),
      });
    } finally {
      setInvitingMember(false);
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    if (!tenantId) return;
    try {
      setRevokingInviteId(invitationId);
      await apiClient.delete(`/organizations/${tenantId}/invitations/${invitationId}`);
      toast.success('Invitation revoked');
      setPendingInvitations((prev) => prev.filter((inv) => inv.id !== invitationId));
    } catch (err: any) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not cancel invitation',
        onAction: () => void handleRevokeInvitation(invitationId),
      });
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleCopyTenantId = () => {
    if (tenantId) {
      navigator.clipboard.writeText(tenantId);
      toast.success('Organization ID copied to clipboard');
    }
  };

  const currencySymbol = tenant?.baseCurrency === 'MYR' ? 'RM' : '$';

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full">
      <PageHeader
        title="Settings"
        help="Company, people, your account and safety. One tab at a time."
        action={
          tenant ? (
            <>
              <Badge variant="outline" className="min-h-11 items-center px-3 text-xs">
                {ROLE_HELP[tenant.roleCode || 'OWNER'] || tenant.roleCode}
              </Badge>
              <Button
                variant="outline"
                onClick={() => tenantId && loadSettingsData(tenantId)}
                disabled={loading}
                className="min-h-11 gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </>
          ) : undefined
        }
      />

      {/* 4 easy tabs, one open at a time */}
      <div
        role="tablist"
        aria-label="Settings"
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
      >
        <Chip
          role="tab"
          selected={activeTab === 'ORGANIZATION'}
          onClick={() => setActiveTab('ORGANIZATION')}
        >
          <Building2 className="w-4 h-4" /> Company
        </Chip>
        <Chip
          role="tab"
          selected={activeTab === 'TEAM_MEMBERS'}
          onClick={() => setActiveTab('TEAM_MEMBERS')}
        >
          <Users className="w-4 h-4" /> People ({members.length})
        </Chip>
        <Chip
          role="tab"
          selected={activeTab === 'MY_PROFILE'}
          onClick={() => setActiveTab('MY_PROFILE')}
        >
          <User className="w-4 h-4" /> My account
        </Chip>
        <Chip
          role="tab"
          selected={activeTab === 'AI_GUARDRAILS'}
          onClick={() => setActiveTab('AI_GUARDRAILS')}
        >
          <ShieldCheck className="w-4 h-4" /> Safety
        </Chip>
      </div>

      {saveError ? <InlineAlert message={saveError} /> : null}
      {loading ? (
        <Card className="border-border/70">
          <SkeletonList rows={5} label="Loading settings" />
        </Card>
      ) : null}

      {/* TAB 1: AI AUTOMATION & GUARDRAILS */}
      {!loading && activeTab === 'AI_GUARDRAILS' && (
        <div className="space-y-6">
          {/* Header Callout */}
          <Card className="border-border/70 bg-primary/5 shadow-sm">
            <CardHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-2 pt-4 px-5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 text-primary" />
                </div>
                <CardTitle className="text-sm font-semibold">You stay in control</CardTitle>
              </div>
              <Badge
                variant="outline"
                className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 text-xs font-mono shrink-0 px-2.5 py-0.5 font-semibold"
              >
                You stay in control
              </Badge>
            </CardHeader>
            <CardContent className="px-5 pb-4 text-xs text-muted-foreground leading-relaxed">
              The AI accountant operates under clear limits. It reads document layouts and suggests
              categories, but{' '}
              <strong>
                only transactions meeting your exact confidence threshold and dollar limits
              </strong>{' '}
              are ever recorded automatically. All ambiguous items are safely held in Review &
              Approvals.
            </CardContent>
          </Card>

          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-primary" />
                <CardTitle className="text-base font-semibold">Record automatically?</CardTitle>
              </div>
              <CardDescription className="text-xs">
                Choose when AI can save rows without asking you.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-5 space-y-6">
              {/* Rule 1: Allow AI Auto-Posting Toggle */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 rounded-xl border border-border/70 bg-muted/20 gap-4">
                <div className="space-y-0.5">
                  <div className="font-semibold text-sm text-foreground">Record automatically</div>
                  <p className="text-xs text-muted-foreground max-w-xl leading-relaxed">
                    When active, high-confidence transactions meeting your thresholds are posted
                    instantly to books. When paused, all statement items require human one-click
                    confirmation.
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <Badge
                    variant={aiSettings.allowAiAutoPosting ? 'default' : 'secondary'}
                    className="cursor-pointer select-none px-3 py-1.5 text-xs font-medium"
                    onClick={() =>
                      setAiSettings((prev) => ({
                        ...prev,
                        allowAiAutoPosting: !prev.allowAiAutoPosting,
                      }))
                    }
                  >
                    {aiSettings.allowAiAutoPosting
                      ? '✓ Active (Auto-Post)'
                      : 'Paused (Manual Confirmation)'}
                  </Badge>
                </div>
              </div>

              {/* Rule 2: Minimum How sure AI must be Slider */}
              <div className="space-y-3 p-4 rounded-xl border border-border/70">
                <div className="flex justify-between items-center">
                  <div>
                    <label className="font-semibold text-sm flex items-center gap-1.5 text-foreground">
                      <Percent className="w-4 h-4 text-primary" />
                      How sure AI must be
                    </label>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Any transaction with AI certainty below this percentage will be queued for
                      manual approval.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-base font-bold text-primary px-2.5 py-0.5 rounded-lg bg-primary/10 border border-primary/20">
                      {Math.round(aiSettings.autoPostMinConfidence * 100)}%
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min="50"
                  max="100"
                  step="1"
                  value={Math.round(aiSettings.autoPostMinConfidence * 100)}
                  onChange={(e) =>
                    setAiSettings((prev) => ({
                      ...prev,
                      autoPostMinConfidence: Number(e.target.value) / 100,
                    }))
                  }
                  className="w-full accent-primary h-2 bg-muted rounded-lg cursor-pointer"
                />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>50% (Permissive)</span>
                  <span className="font-semibold text-primary">95% (Recommended Default)</span>
                  <span>100% (Strict Exact Match)</span>
                </div>
              </div>

              {/* Rule 3: Max Auto-Post Dollar Limit */}
              <div className="space-y-3 p-4 rounded-xl border border-border/70">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <label className="font-semibold text-sm flex items-center gap-1.5 text-foreground">
                      <DollarSign className="w-4 h-4 text-primary" />
                      Maximum Auto-Post Transaction Cap
                    </label>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Transactions exceeding this amount will always require human controller
                      sign-off.
                    </p>
                  </div>
                  <div className="font-mono text-sm font-semibold text-foreground bg-muted px-2.5 py-1 rounded-lg">
                    {formatCurrency(
                      Number(aiSettings.maxAutoPostAmountCents) / 100,
                      tenant?.baseCurrency || 'USD',
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-muted-foreground font-mono text-sm">
                      {currencySymbol}
                    </span>
                    <Input
                      type="number"
                      step="100"
                      min="0"
                      value={Number(aiSettings.maxAutoPostAmountCents) / 100}
                      onChange={(e) =>
                        setAiSettings((prev) => ({
                          ...prev,
                          maxAutoPostAmountCents: Math.round(Number(e.target.value) * 100),
                        }))
                      }
                      className="pl-8 font-mono font-medium h-9 text-sm"
                    />
                  </div>
                  {/* Quick Preset Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[1000, 5000, 10000, 25000, 50000].map((val) => (
                      <Button
                        key={val}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setAiSettings((prev) => ({
                            ...prev,
                            maxAutoPostAmountCents: val * 100,
                          }))
                        }
                        className={`text-xs h-9 font-mono ${
                          Number(aiSettings.maxAutoPostAmountCents) === val * 100
                            ? 'border-primary text-primary bg-primary/5'
                            : ''
                        }`}
                      >
                        {currencySymbol}
                        {val.toLocaleString()}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Rule 4: Receipt Compliance Threshold */}
              <div className="space-y-3 p-4 rounded-xl border border-border/70">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <label className="font-semibold text-sm flex items-center gap-1.5 text-foreground">
                      <Receipt className="w-4 h-4 text-primary" />
                      Receipt & Bill Compliance Policy
                    </label>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Flag operating expenses over this amount that lack an attached vendor invoice
                      or receipt.
                    </p>
                  </div>
                  <div className="font-mono text-sm font-semibold text-foreground bg-muted px-2.5 py-1 rounded-lg">
                    {formatCurrency(
                      Number(aiSettings.requireReceiptAboveCents) / 100,
                      tenant?.baseCurrency || 'USD',
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-muted-foreground font-mono text-sm">
                      {currencySymbol}
                    </span>
                    <Input
                      type="number"
                      step="5"
                      min="0"
                      value={Number(aiSettings.requireReceiptAboveCents) / 100}
                      onChange={(e) =>
                        setAiSettings((prev) => ({
                          ...prev,
                          requireReceiptAboveCents: Math.round(Number(e.target.value) * 100),
                        }))
                      }
                      className="pl-8 font-mono font-medium h-9 text-sm"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[25, 75, 250, 500].map((val) => (
                      <Button
                        key={val}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setAiSettings((prev) => ({
                            ...prev,
                            requireReceiptAboveCents: val * 100,
                          }))
                        }
                        className={`text-xs h-9 font-mono ${
                          Number(aiSettings.requireReceiptAboveCents) === val * 100
                            ? 'border-primary text-primary bg-primary/5'
                            : ''
                        }`}
                      >
                        {currencySymbol}
                        {val} {val === 75 ? '(IRS Std)' : ''}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="sticky bottom-0 -mx-1 flex items-center justify-end gap-3 bg-card/95 px-1 py-3 backdrop-blur">
                {savedNote === 'safety' ? (
                  <span role="status" className="text-sm font-medium text-emerald-600">
                    Saved ✓
                  </span>
                ) : null}
                <Button
                  onClick={handleSaveAiGuardrails}
                  disabled={savingSettings}
                  className="min-h-11 gap-2"
                >
                  <Save className="w-4 h-4" />
                  {savingSettings ? 'Saving…' : 'Save safety'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 2: ORGANIZATION PROFILE */}
      {!loading && activeTab === 'ORGANIZATION' && (
        <div className="space-y-6">
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <CardTitle className="text-base font-semibold">Company</CardTitle>
              <CardDescription className="text-xs">
                Company name, money type and time zone.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-5 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-1.5">
                  <label htmlFor="companyName" className="text-xs font-semibold text-foreground">
                    Company name
                  </label>
                  <Input
                    id="companyName"
                    value={editOrgName}
                    onChange={(e) => setEditOrgName(e.target.value)}
                    placeholder="e.g. Acme Corp Pte Ltd"
                    className="h-9 text-sm"
                  />
                  <p className="text-xs text-muted-foreground">Shown on invoices and reports.</p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Business web name</label>
                  <Input
                    value={tenant?.slug || ''}
                    disabled
                    className="bg-muted font-mono h-9 text-sm"
                  />
                  <p className="text-xs text-muted-foreground">This name cannot change.</p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Money type</label>
                  <div className="flex items-center gap-2">
                    <select
                      value={editBaseCurrency}
                      onChange={(e) => setEditBaseCurrency(e.target.value)}
                      className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring font-mono font-medium"
                    >
                      <option value="MYR">MYR (RM) - Malaysian Ringgit</option>
                      <option value="USD">USD ($) - US Dollar</option>
                      <option value="SGD">SGD ($) - Singapore Dollar</option>
                      <option value="EUR">EUR (€) - Euro</option>
                      <option value="GBP">GBP (£) - British Pound</option>
                    </select>
                    <Badge variant="outline" className="text-xs shrink-0">
                      Books currency
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">All money is shown in this type.</p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Time zone</label>
                  <select
                    value={editTimezone}
                    onChange={(e) => setEditTimezone(e.target.value)}
                    className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="UTC">UTC (Universal Time)</option>
                    <option value="Asia/Kuala_Lumpur">Asia/Kuala_Lumpur (MYT +08:00)</option>
                    <option value="Asia/Singapore">Asia/Singapore (SGT +08:00)</option>
                    <option value="America/New_York">America/New_York (EST/EDT)</option>
                    <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT)</option>
                    <option value="Europe/London">Europe/London (GMT/BST)</option>
                  </select>
                  <p className="text-xs text-muted-foreground">Used for dates on statements.</p>
                </div>
              </div>

              <details className="rounded-xl border border-border/70 bg-muted/20 p-4">
                <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                  For your accountant
                </summary>
                <p className="pt-2 text-xs leading-relaxed text-muted-foreground">
                  Agentic Business OS strictly enforces{' '}
                  <strong>Accrual-Basis Double-Entry Bookkeeping</strong>. Every posted transaction
                  records balanced debits and credits across assets, liabilities, equity, revenues,
                  and expenses.
                </p>
              </details>

              {/* Organization ID */}
              <div className="space-y-1.5 pt-1">
                <label className="text-xs font-semibold text-foreground">Company ID</label>
                <div className="flex items-center gap-2 max-w-md">
                  <Input
                    value={tenantId || ''}
                    disabled
                    className="font-mono text-xs bg-muted h-9"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={handleCopyTenantId}
                    title="Copy Organization ID"
                    className="h-9 w-9 shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>

              <div className="sticky bottom-0 -mx-1 flex items-center justify-end gap-3 bg-card/95 px-1 py-3 backdrop-blur">
                {savedNote === 'company' ? (
                  <span role="status" className="text-sm font-medium text-emerald-600">
                    Saved ✓
                  </span>
                ) : null}
                <Button
                  onClick={handleSaveOrgDetails}
                  disabled={savingOrg}
                  className="min-h-11 gap-2"
                >
                  <Save className="w-4 h-4" />
                  {savingOrg ? 'Saving…' : 'Save company'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 3: TEAM & PERMISSIONS */}
      {!loading && activeTab === 'TEAM_MEMBERS' && (
        <div className="space-y-6">
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base font-semibold">People</CardTitle>
                <CardDescription className="text-xs">
                  Who can use this company, and what each person can do.
                </CardDescription>
              </div>
              <Button
                onClick={() => setInviteModalOpen(true)}
                size="sm"
                className="gap-2 shrink-0 h-9"
              >
                <Plus className="w-3.5 h-3.5" />
                Invite person
              </Button>
            </CardHeader>
            <CardContent className="pt-4">
              {recentInviteUrl && (
                <div className="mb-4 rounded-lg border border-primary/20 bg-primary/5 p-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-semibold text-primary shrink-0">Latest Invite Link:</span>
                    <span className="font-mono text-muted-foreground truncate">
                      {recentInviteUrl}
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs shrink-0 cursor-pointer"
                    onClick={() => {
                      navigator.clipboard.writeText(recentInviteUrl);
                      toast.success('Invite link copied to clipboard');
                    }}
                  >
                    <Copy className="w-3 h-3 mr-1" />
                    Copy
                  </Button>
                </div>
              )}

              {members.length === 0 ? (
                <EmptyState
                  icon={Users}
                  title="No people yet"
                  description="Invite one person to help with the books."
                  actionLabel="Invite person"
                  onAction={() => setInviteModalOpen(true)}
                />
              ) : (
                <div className="rounded-xl border border-border/70 overflow-hidden">
                  {/* Desktop Table View */}
                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Member</TableHead>
                          <TableHead>Role</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Permissions</TableHead>
                          <TableHead>Joined Date</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {members.map((mem) => {
                          const displayName = mem.user?.fullName || 'Active Member';
                          const displayEmail = mem.user?.email || 'Registered User';
                          return (
                            <TableRow key={mem.id} className="hover:bg-muted/30">
                              <TableCell>
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs shrink-0">
                                    {displayName.slice(0, 2).toUpperCase()}
                                  </div>
                                  <div className="flex flex-col min-w-0">
                                    <span className="font-medium text-sm truncate text-foreground">
                                      {displayName}
                                    </span>
                                    <span className="text-xs text-muted-foreground truncate">
                                      {displayEmail}
                                    </span>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge
                                  variant={mem.roleCode === 'OWNER' ? 'default' : 'outline'}
                                  className="font-mono text-xs"
                                >
                                  {mem.roleCode}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <Badge
                                  variant="outline"
                                  className="text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                                >
                                  {mem.status}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground max-w-xs">
                                {mem.roleCode === 'OWNER' && ROLE_HELP.OWNER}
                                {mem.roleCode === 'CONTROLLER' && ROLE_HELP.CONTROLLER}
                                {mem.roleCode === 'BOOKKEEPER' && ROLE_HELP.BOOKKEEPER}
                                {mem.roleCode === 'AUDITOR' && ROLE_HELP.AUDITOR}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground font-mono">
                                {new Date(mem.createdAt).toLocaleDateString()}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  {/* Mobile Team List View */}
                  <div className="md:hidden divide-y divide-border">
                    {members.map((mem) => {
                      const displayName = mem.user?.fullName || 'Active Member';
                      const displayEmail = mem.user?.email || 'Registered User';
                      return (
                        <div key={mem.id} className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs shrink-0">
                                {displayName.slice(0, 2).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <div className="font-medium text-sm text-foreground truncate">
                                  {displayName}
                                </div>
                                <div className="text-xs text-muted-foreground truncate">
                                  {displayEmail}
                                </div>
                              </div>
                            </div>
                            <Badge
                              variant={mem.roleCode === 'OWNER' ? 'default' : 'outline'}
                              className="font-mono text-xs shrink-0"
                            >
                              {mem.roleCode}
                            </Badge>
                          </div>

                          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t border-border/40">
                            <Badge
                              variant="outline"
                              className="text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 px-2 py-0.5 font-medium"
                            >
                              {mem.status}
                            </Badge>
                            <span className="font-mono text-xs">
                              Joined {new Date(mem.createdAt).toLocaleDateString()}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {ROLE_HELP[mem.roleCode] || mem.roleCode}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Pending Invitations Section */}
          {pendingInvitations.length > 0 && (
            <Card className="border-border/70 shadow-xs">
              <CardHeader className="pb-3 border-b border-border/40 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-base font-semibold text-foreground flex items-center gap-2">
                    <Clock className="w-4 h-4 text-amber-500" />
                    Pending Invitations
                    <Badge variant="secondary" className="text-xs px-2 py-0.5 ml-1">
                      {pendingInvitations.length}
                    </Badge>
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Sent invitations awaiting user registration or onboarding acceptance. Links are
                    valid for 7 days.
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent className="pt-4">
                <div className="rounded-xl border border-border/70 overflow-hidden">
                  {/* Desktop Table View */}
                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Invitee Email</TableHead>
                          <TableHead>Role</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Sent Date</TableHead>
                          <TableHead>Expires</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pendingInvitations.map((inv) => (
                          <TableRow key={inv.id} className="hover:bg-muted/30">
                            <TableCell className="font-mono text-xs text-foreground font-medium">
                              {inv.email}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="font-mono text-xs">
                                {inv.roleCode}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className="text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                              >
                                Pending
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground font-mono">
                              {new Date(inv.createdAt).toLocaleDateString()}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground font-mono">
                              {new Date(inv.expiresAt).toLocaleDateString()}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={revokingInviteId === inv.id}
                                onClick={() => handleRevokeInvitation(inv.id)}
                                className="text-xs text-destructive hover:bg-destructive/10 h-8 cursor-pointer"
                              >
                                {revokingInviteId === inv.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  'Revoke'
                                )}
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  {/* Mobile View */}
                  <div className="md:hidden divide-y divide-border">
                    {pendingInvitations.map((inv) => (
                      <div key={inv.id} className="p-4 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-medium font-mono text-xs text-foreground">
                              {inv.email}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              Sent {new Date(inv.createdAt).toLocaleDateString()} &middot; Expires{' '}
                              {new Date(inv.expiresAt).toLocaleDateString()}
                            </div>
                          </div>
                          <Badge variant="outline" className="font-mono text-xs">
                            {inv.roleCode}
                          </Badge>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <Badge
                            variant="outline"
                            className="text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                          >
                            Pending
                          </Badge>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={revokingInviteId === inv.id}
                            onClick={() => handleRevokeInvitation(inv.id)}
                            className="text-xs text-destructive hover:bg-destructive/10 h-8 cursor-pointer"
                          >
                            {revokingInviteId === inv.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              'Revoke'
                            )}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Role Reference Card */}
          <Card className="border-border/70 bg-muted/20 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <Shield className="w-3.5 h-3.5 text-primary" />
                Who can do what
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg border border-border/60 bg-card space-y-1">
                <span className="font-semibold text-foreground">Owner</span>
                <p className="text-muted-foreground text-xs leading-relaxed">Can do everything.</p>
              </div>
              <div className="p-3 rounded-lg border border-border/60 bg-card space-y-1">
                <span className="font-semibold text-foreground">Controller</span>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Checks and approves money.
                </p>
              </div>
              <div className="p-3 rounded-lg border border-border/60 bg-card space-y-1">
                <span className="font-semibold text-foreground">Bookkeeper</span>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Adds invoices and bills.
                </p>
              </div>
              <div className="p-3 rounded-lg border border-border/60 bg-card space-y-1">
                <span className="font-semibold text-foreground">Auditor</span>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Can only look, cannot change.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 4: MY PROFILE & SECURITY */}
      {!loading && activeTab === 'MY_PROFILE' && (
        <div className="space-y-6">
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <CardTitle className="text-base font-semibold">My account</CardTitle>
              <CardDescription className="text-xs">Your name, email and role.</CardDescription>
            </CardHeader>
            <CardContent className="pt-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Full Name</label>
                  <Input
                    value={currentUser?.fullName || ''}
                    disabled
                    className="bg-muted h-9 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Email Address</label>
                  <Input
                    value={currentUser?.email || ''}
                    disabled
                    className="bg-muted font-mono h-9 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">User ID</label>
                  <Input
                    value={currentUser?.id || ''}
                    disabled
                    className="bg-muted font-mono text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Your role</label>
                  <Input
                    value={tenant?.roleCode || 'OWNER'}
                    disabled
                    className="bg-muted font-mono font-semibold h-9 text-sm"
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Change Password */}
          <Card className="border-border/70 shadow-sm">
            <CardHeader className="pb-3 border-b border-border/40">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-primary" />
                <CardTitle className="text-base font-semibold">Password</CardTitle>
              </div>
              <CardDescription className="text-xs">How to set a new password.</CardDescription>
            </CardHeader>
            <CardContent className="pt-5">
              <div className="space-y-3 max-w-md text-sm text-muted-foreground">
                <p>
                  Password change is not available here yet. To set a new password, use{' '}
                  <a
                    href="/forgot-password"
                    className="text-primary font-medium hover:underline underline-offset-4"
                  >
                    Forgot password
                  </a>{' '}
                  on the sign-in page, or contact support at{' '}
                  <a
                    href="mailto:ghulammustafa.mf@gmail.com"
                    className="text-primary font-medium hover:underline underline-offset-4"
                  >
                    ghulammustafa.mf@gmail.com
                  </a>
                  .
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Accountant months, inside Safety, closed by default */}
      {!loading && activeTab === 'AI_GUARDRAILS' && (
        <details className="space-y-6 rounded-xl border border-border/70 p-4">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
            For your accountant: lock old months
          </summary>
          <div className="space-y-6 pt-4">
            {/* Header Callout */}
            <Card className="border-border/70 bg-primary/5 shadow-sm">
              <CardHeader className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-2 pt-4 px-5">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
                    <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div>
                    <CardTitle className="text-sm font-semibold">Lock old months</CardTitle>
                    <CardDescription className="text-xs">
                      Lock accounting periods to prevent unauthorized retroactive modifications or
                      backdated records.
                    </CardDescription>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={loadPeriods}
                    disabled={loadingPeriods}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingPeriods ? 'animate-spin' : ''}`} />
                    Refresh
                  </Button>
                  {periods.length === 0 && (
                    <Button
                      size="sm"
                      onClick={handleInitializeFiscalYear}
                      disabled={initializingFiscalYear}
                      className="h-8 gap-1.5 text-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {initializingFiscalYear
                        ? 'Initializing...'
                        : `Initialize Fiscal Year ${new Date().getFullYear()}`}
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="px-5 pb-4 pt-1">
                <div className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-muted-foreground flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold text-foreground">
                      GAAP / IFRS Tamper-Resistance Invariant:
                    </span>{' '}
                    When a period is{' '}
                    <span className="font-semibold text-amber-700 dark:text-amber-300">LOCKED</span>{' '}
                    or{' '}
                    <span className="font-semibold text-amber-700 dark:text-amber-300">CLOSED</span>
                    , no bank statement transactions can be settled into it, no backdated invoices
                    can be posted, and direct records are rejected.
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Periods Table */}
            <Card className="border-border/70 shadow-sm">
              <CardHeader className="pb-3 border-b border-border/40 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-base font-semibold">Months</CardTitle>
                  <CardDescription className="text-xs">
                    Review period statuses and toggle lock state to protect finalized tax books.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <Badge
                    variant="outline"
                    className="bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-400"
                  >
                    {periods.filter((p) => p.status === 'OPEN').length} Open
                  </Badge>
                  <Badge
                    variant="outline"
                    className="bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-400"
                  >
                    {periods.filter((p) => p.status !== 'OPEN').length} Locked
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {loadingPeriods ? (
                  <div className="p-12 text-center text-muted-foreground text-sm flex flex-col items-center gap-2">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                    Loading fiscal periods...
                  </div>
                ) : periods.length === 0 ? (
                  <div className="p-12 text-center space-y-3">
                    <Calendar className="w-10 h-10 text-muted-foreground mx-auto stroke-1" />
                    <p className="text-sm font-medium text-foreground">
                      No Accounting Periods Initialized
                    </p>
                    <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                      Initialize the 12 fiscal months for the current financial year to enable
                      month-end close workflows and period locking.
                    </p>
                    <Button
                      size="sm"
                      onClick={handleInitializeFiscalYear}
                      disabled={initializingFiscalYear}
                      className="gap-2 text-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {initializingFiscalYear
                        ? 'Initializing...'
                        : `Initialize Fiscal Year ${new Date().getFullYear()}`}
                    </Button>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-16">#</TableHead>
                        <TableHead>Period Name</TableHead>
                        <TableHead>Start Date</TableHead>
                        <TableHead>End Date</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Locked Date</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {periods.map((period) => {
                        const isClosed = period.status !== 'OPEN';
                        const isUpdating = updatingPeriodId === period.id;

                        return (
                          <TableRow key={period.id}>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {String(period.periodNumber).padStart(2, '0')}
                            </TableCell>
                            <TableCell className="font-medium text-sm">
                              {period.periodName}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground font-mono">
                              {formatIsoDate(period.startDate)}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground font-mono">
                              {formatIsoDate(period.endDate)}
                            </TableCell>
                            <TableCell>
                              {isClosed ? (
                                <Badge
                                  variant="outline"
                                  className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 gap-1 text-xs font-semibold"
                                >
                                  <Lock className="w-3 h-3" />
                                  {period.status}
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 gap-1 text-xs font-semibold"
                                >
                                  <Unlock className="w-3 h-3" />
                                  OPEN
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {period.closedAt ? formatIsoDate(period.closedAt) : '—'}
                            </TableCell>
                            <TableCell className="text-right">
                              {isClosed ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isUpdating}
                                  onClick={() => handleTogglePeriodStatus(period)}
                                  className="h-8 gap-1.5 text-xs text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 border-emerald-300 dark:border-emerald-800 dark:hover:bg-emerald-950/50"
                                >
                                  {isUpdating ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Unlock className="w-3.5 h-3.5" />
                                  )}
                                  Reopen Period
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isUpdating}
                                  onClick={() => handleTogglePeriodStatus(period)}
                                  className="h-8 gap-1.5 text-xs text-amber-600 hover:text-amber-700 hover:bg-amber-50 border-amber-300 dark:border-amber-800 dark:hover:bg-amber-950/50"
                                >
                                  {isUpdating ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Lock className="w-3.5 h-3.5" />
                                  )}
                                  Lock Period
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        </details>
      )}

      <Card className="border-red-300">
        <CardHeader>
          <CardTitle>Clear all company data</CardTitle>
          <CardDescription>
            Deletes bank files, rows, invoices, bills, customers, books and learned name choices in
            this company only. Company, login and settings stay. This cannot be undone.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input
            placeholder="Type exact company name"
            value={clearName}
            onChange={(e) => setClearName(e.target.value)}
          />
          <Input
            placeholder="Type CLEAR ALL DATA"
            value={clearPhrase}
            onChange={(e) => setClearPhrase(e.target.value)}
          />
          <Button
            variant="destructive"
            disabled={clearing || !clearName || clearPhrase !== 'CLEAR ALL DATA'}
            onClick={handleClearAll}
          >
            {clearing ? 'Clearing...' : 'Clear all data'}
          </Button>
        </CardContent>
      </Card>
      {/* Invite Member Modal */}
      {inviteModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <Card className="w-full max-w-md shadow-2xl border border-border">
            <CardHeader>
              <CardTitle>Invite person</CardTitle>
              <CardDescription>They get an email link to join.</CardDescription>
            </CardHeader>
            <form onSubmit={handleInviteMember}>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold">Email Address</label>
                  <Input
                    type="email"
                    required
                    placeholder="colleague@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold">Role</label>
                  <select
                    value={inviteRole}
                    onChange={(e: any) => setInviteRole(e.target.value)}
                    className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="BOOKKEEPER">Bookkeeper — adds invoices and bills</option>
                    <option value="CONTROLLER">Controller — checks and approves money</option>
                    <option value="AUDITOR">Auditor — can only look, cannot change</option>
                    <option value="OWNER">Owner — can do everything</option>
                  </select>
                </div>
              </CardContent>
              <div className="flex justify-end gap-2 p-6 pt-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setInviteModalOpen(false)}
                  disabled={invitingMember}
                  className="h-9"
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={invitingMember} className="gap-2 h-9">
                  <Mail className="w-3.5 h-3.5" />
                  {invitingMember ? 'Sending...' : 'Send Invitation'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}
