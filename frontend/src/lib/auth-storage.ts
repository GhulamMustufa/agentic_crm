export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  tenantId?: string;
}

const TOKEN_KEY = 'agentic_os_token';
const REFRESH_TOKEN_KEY = 'agentic_os_refresh_token';
const USER_KEY = 'agentic_os_user';
const TENANT_KEY = 'agentic_os_tenant_id';
const CURRENCY_KEY = 'agentic_os_currency';

/**
 * Storage can throw (blocked cookies/storage, private mode, quota).
 * A throw inside the session check used to leave the dashboard stuck on
 * "Verifying session..." forever, so every access here is safe: reads
 * return null, writes and clears quietly do their best.
 */
function safeGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSet(key: string, value: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* best effort */
  }
}
function safeRemove(key: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* best effort */
  }
}
function safeCookie(value: string) {
  if (typeof window === 'undefined') return;
  try {
    document.cookie = value;
  } catch {
    /* best effort */
  }
}

export const authStorage = {
  setAuthSession(tokens: { accessToken: string; refreshToken?: string }, user: AuthUser) {
    if (typeof window === 'undefined') return;

    safeSet(TOKEN_KEY, tokens.accessToken);
    if (tokens.refreshToken) {
      safeSet(REFRESH_TOKEN_KEY, tokens.refreshToken);
    }
    safeSet(USER_KEY, JSON.stringify(user));
    if (user.tenantId) {
      safeSet(TENANT_KEY, user.tenantId);
    }

    // Set cookie for Next.js navigation checks
    safeCookie(`token=${tokens.accessToken}; path=/; max-age=604800; SameSite=Lax`);
    if (user.tenantId) {
      safeCookie(`tenantId=${user.tenantId}; path=/; max-age=604800; SameSite=Lax`);
    }
  },

  getAuthToken(): string | null {
    return safeGet(TOKEN_KEY);
  },

  getRefreshToken(): string | null {
    return safeGet(REFRESH_TOKEN_KEY);
  },

  getAuthUser(): AuthUser | null {
    const raw = safeGet(USER_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<AuthUser>;
      if (
        typeof parsed?.id !== 'string' ||
        !parsed.id ||
        typeof parsed.email !== 'string' ||
        !parsed.email ||
        typeof parsed.fullName !== 'string' ||
        !parsed.fullName
      )
        return null;
      return parsed as AuthUser;
    } catch {
      return null;
    }
  },

  getActiveTenantId(): string | null {
    return safeGet(TENANT_KEY);
  },

  setActiveTenantId(tenantId: string) {
    if (typeof window === 'undefined') return;
    safeSet(TENANT_KEY, tenantId);
    safeCookie(`tenantId=${tenantId}; path=/; max-age=604800; SameSite=Lax`);
    const user = this.getAuthUser();
    if (user) {
      user.tenantId = tenantId;
      safeSet(USER_KEY, JSON.stringify(user));
    }
  },

  getTenantCurrency(): string {
    if (typeof window === 'undefined') return 'MYR';
    return safeGet(CURRENCY_KEY) || 'MYR';
  },

  setTenantCurrency(currency: string) {
    if (typeof window === 'undefined' || !currency) return;
    safeSet(CURRENCY_KEY, currency.toUpperCase());
  },

  clearAuthSession() {
    if (typeof window === 'undefined') return;
    safeRemove(TOKEN_KEY);
    safeRemove(REFRESH_TOKEN_KEY);
    safeRemove(USER_KEY);
    safeRemove(TENANT_KEY);
    safeRemove(CURRENCY_KEY);
    safeCookie('token=; path=/; max-age=0');
    safeCookie('tenantId=; path=/; max-age=0');
  },

  isAuthenticated(): boolean {
    return !!safeGet(TOKEN_KEY);
  },
};
