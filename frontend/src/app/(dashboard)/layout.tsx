'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  CheckCircle,
  Building2,
  Receipt,
  FileText,
  BarChart3,
  Menu,
  X,
  LogOut,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { JobCenter } from '@/components/shared/job-center';
import { ThemeToggle } from '@/components/shared/theme-toggle';
import { authStorage, AuthUser } from '@/lib/auth-storage';
import { apiClient } from '@/lib/api-client';
import { BrandLogo } from '@/components/brand/brand-logo';
import { isNavItemActive, NAV_STEPS } from '@/lib/easy-words';

const NAV_ICONS: Record<string, typeof LayoutDashboard> = {
  '/banking': Building2,
  '/exceptions': CheckCircle,
  '/exceptions#approve-groups': CheckCircle,
  '/reports': BarChart3,
  '/overview': LayoutDashboard,
  '/transactions': Receipt,
  '/invoices': FileText,
  '/contacts': Users,
  '/settings': Settings,
};

// One flow first: Upload -> Check -> Approve -> Reports.
// Quiet second menu after, so main buttons do not fight.
const navigation = NAV_STEPS.map((item) => ({
  name: item.label,
  href: item.href,
  icon: NAV_ICONS[item.href] || LayoutDashboard,
  step: item.step,
}));

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [currentUser, setCurrentUser] = React.useState<AuthUser | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = React.useState(true);
  const [isAdmin, setIsAdmin] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState('');
  const [hash, setHash] = React.useState('');
  React.useEffect(() => {
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [pathname]);
  React.useEffect(() => {
    apiClient
      .get<{ data: { announcement?: string } }>('/public/settings', { silent: true })
      .then((r) => setAnnouncement(r.data?.announcement || ''))
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    if (!authStorage.isAuthenticated()) {
      router.push('/login');
    } else {
      const user = authStorage.getAuthUser();
      setCurrentUser(user);
      setIsCheckingAuth(false);

      apiClient
        .get('/admin/overview', { silent: true })
        .then(() => setIsAdmin(true))
        .catch(() => {});
      const tenantId = authStorage.getActiveTenantId() || user?.tenantId;
      if (tenantId) {
        apiClient
          .get<{ data: { baseCurrency?: string } }>(`/organizations/${tenantId}`, { silent: true })
          .then((res) => {
            if (res.data?.baseCurrency) {
              authStorage.setTenantCurrency(res.data.baseCurrency);
            }
          })
          .catch(() => {});
      }
    }
  }, [router]);

  const handleLogout = () => {
    authStorage.clearAuthSession();
    router.push('/login');
  };

  if (isCheckingAuth) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-2">
          <BrandLogo size={40} className="animate-pulse" />
          <p className="text-sm text-muted-foreground font-medium">Verifying session...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-muted/20 print:h-auto print:bg-white">
      {/* Mobile sidebar */}
      <div
        className={`md:hidden fixed inset-0 z-50 print:hidden bg-background/80 backdrop-blur-sm transition-opacity ${mobileMenuOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        onClick={() => setMobileMenuOpen(false)}
      />
      <div
        className={`md:hidden fixed inset-y-0 left-0 z-50 w-64 bg-background border-r flex flex-col transition-transform transform ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex items-center h-16 px-4 border-b shrink-0">
          <BrandLogo size={28} className="mr-2.5" />
          <span className="font-semibold tracking-tight">Agentic Business OS</span>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto"
            aria-label="Close menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            <X className="w-5 h-5" />
          </Button>
        </div>
        <nav className="flex-1 overflow-y-auto p-4 space-y-1">
          {[
            ...navigation,
            ...(isAdmin ? [{ name: 'Admin', href: '/admin', icon: ShieldCheck }] : []),
          ].map((item) => {
            const isActive = isNavItemActive(item.href, pathname, hash);
            return (
              <Link
                key={item.name}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                  isActive
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <item.icon className="w-4 h-4 shrink-0" />
                {item.name}
              </Link>
            );
          })}
        </nav>
        <div className="p-4 border-t shrink-0">
          <div className="flex items-center justify-between">
            <Link
              href="/settings"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center gap-3 overflow-hidden group hover:opacity-80 transition-opacity"
            >
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-medium shrink-0 group-hover:bg-primary/20 transition-colors">
                {currentUser?.fullName
                  ? currentUser.fullName
                      .split(' ')
                      .map((n) => n[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase()
                  : 'US'}
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-medium leading-none truncate group-hover:text-primary transition-colors">
                  {currentUser?.fullName || 'Active User'}
                </span>
                <span className="text-xs text-muted-foreground mt-1 truncate">
                  {currentUser?.email || 'Admin'}
                </span>
              </div>
            </Link>
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground shrink-0"
              onClick={handleLogout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Desktop sidebar */}
      <div className="hidden md:flex flex-col w-64 border-r bg-background shrink-0 print:hidden">
        <div className="flex items-center h-16 px-6 border-b shrink-0">
          <BrandLogo size={28} className="mr-2.5" />
          <span className="font-semibold tracking-tight">Agentic Business OS</span>
        </div>
        <nav className="flex-1 overflow-y-auto p-4 space-y-1">
          {[
            ...navigation,
            ...(isAdmin ? [{ name: 'Admin', href: '/admin', icon: ShieldCheck }] : []),
          ].map((item) => {
            const isActive = isNavItemActive(item.href, pathname, hash);
            return (
              <Link
                key={item.name}
                href={item.href}
                className={`flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                  isActive
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <item.icon className="w-4 h-4 shrink-0" />
                {item.name}
              </Link>
            );
          })}
        </nav>
        <div className="p-4 border-t">
          <div className="flex items-center justify-between">
            <Link
              href="/settings"
              className="flex items-center gap-3 overflow-hidden group hover:opacity-80 transition-opacity"
            >
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-medium shrink-0 group-hover:bg-primary/20 transition-colors">
                {currentUser?.fullName
                  ? currentUser.fullName
                      .split(' ')
                      .map((n) => n[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase()
                  : 'US'}
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-medium leading-none truncate group-hover:text-primary transition-colors">
                  {currentUser?.fullName || 'Active User'}
                </span>
                <span className="text-xs text-muted-foreground mt-1 truncate">
                  {currentUser?.email || 'Admin'}
                </span>
              </div>
            </Link>
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground shrink-0"
              onClick={handleLogout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Main content wrapper */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        {/* Top Header */}
        <header className="flex items-center h-16 px-4 md:px-6 border-b bg-background shrink-0 gap-4 print:hidden">
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="Open menu"
            onClick={() => setMobileMenuOpen(true)}
          >
            <Menu className="w-5 h-5" />
          </Button>
          <div className="flex-1" />
          <JobCenter />
          <ThemeToggle />
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden text-muted-foreground hover:text-foreground"
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </Button>
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto p-4 md:p-6 print:overflow-visible print:p-0">
          {announcement && (
            <div
              className="mx-auto max-w-6xl mb-4 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-4 py-3 text-sm"
              role="status"
            >
              {announcement}
            </div>
          )}
          <div className="mx-auto max-w-6xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
