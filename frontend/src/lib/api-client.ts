import { hideWakingNote, showFriendlyError, showWakingNote } from './friendly-toast';
import { authStorage } from './auth-storage';
import { isRetryableRequest, isWakeStatus, WAKE_MESSAGE, withWakeRetry } from './wake-retry';

// Localhost fallback is for local development only. In production a missing
// NEXT_PUBLIC_API_URL must surface as a clear config error, never silently
// call localhost. Checked at request time (not module load) so builds pass
// without the env var.
const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NODE_ENV === 'development' ? 'http://localhost:4000/api/v1' : '');

function requireApiBaseUrl(): string {
  if (!API_BASE_URL) {
    const msg = 'Something went wrong. Your data is safe.';
    showFriendlyError(new Error(msg));
    throw new ApiError(msg, 0, null);
  }
  return API_BASE_URL;
}

interface RequestOptions extends RequestInit {
  params?: Record<string, string | number | boolean>;
  silent?: boolean;
}

export class ApiError extends Error {
  public status: number;
  public data: unknown;

  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.status = status;
    this.data = data;
    this.name = 'ApiError';
  }
}

function extractReadableError(errorData: unknown, status: number, statusText: string): string {
  if (status >= 500) {
    return 'An unexpected server error occurred. Our team has been notified.';
  }

  if (typeof errorData === 'object' && errorData !== null) {
    const data = errorData as Record<string, unknown>;

    // Format structured field validation details into friendly messages
    if (Array.isArray(data.details) && data.details.length > 0) {
      const detailsList = data.details
        .map((d: unknown) => {
          if (typeof d === 'string') return d;
          if (typeof d === 'object' && d !== null) {
            const item = d as { field?: string; message?: string };
            if (item.field && item.message) {
              const friendlyField = item.field
                .replace(/^lines\.\d+\./, 'Line item ')
                .replace('accountId', 'account category')
                .replace('ledgerAccountId', 'account category')
                .replace('counterpartyId', 'customer / vendor')
                .replace('invoiceNumber', 'invoice number')
                .replace('issueDate', 'issue date')
                .replace('dueDate', 'due date');
              return `${friendlyField}: ${item.message}`;
            }
            return item.message || JSON.stringify(item);
          }
          return String(d);
        })
        .filter(Boolean);

      if (detailsList.length > 0) {
        return `${data.message || 'Validation failed'} (${detailsList.join(', ')})`;
      }
    }

    if (Array.isArray(data.message)) {
      return data.message.map((msg: string) => `• ${msg}`).join('\n');
    }

    if (typeof data.message === 'string') {
      if (data.message.includes('P2002') || data.code === 'P2002') {
        return 'This record already exists. Please use a different value.';
      }
      return data.message;
    }
  }

  return statusText || 'An error occurred. Please try again.';
}

let isRefreshing = false;
let failedQueue: Array<{ resolve: (token: string) => void; reject: (err: unknown) => void }> = [];

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token as string);
    }
  });
  failedQueue = [];
};

export const apiClient = {
  async fetch<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const { params, headers, ...customConfig } = options;

    let url = `${requireApiBaseUrl()}${endpoint}`;

    if (params) {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        searchParams.append(key, String(value));
      });
      url += `?${searchParams.toString()}`;
    }

    const token = authStorage.getAuthToken();
    const tenantId = authStorage.getActiveTenantId();

    const authHeaders: Record<string, string> = {};
    if (token) {
      authHeaders['Authorization'] = `Bearer ${token}`;
    }
    if (tenantId) {
      authHeaders['x-tenant-id'] = tenantId;
    }

    const config: RequestInit = {
      ...customConfig,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
        ...headers,
      },
    };

    // Server may be waking from sleep. Safe requests (reads, login) retry
    // for up to ~60s with a plain "Starting up" note; writes never retry.
    const method = (config.method || 'GET').toUpperCase();
    const retryable = isRetryableRequest(method, endpoint);
    let waitingToastShown = false;

    let response: Response;
    try {
      response = await withWakeRetry(
        () => {
          if (!retryable) return fetch(url, config);
          const timeout = AbortSignal.timeout(25_000);
          const signal = config.signal ? AbortSignal.any([config.signal, timeout]) : timeout;
          return fetch(url, { ...config, signal });
        },
        {
          retryable,
          onWaiting: () => {
            if (!options.silent && !waitingToastShown) {
              waitingToastShown = true;
              showWakingNote(WAKE_MESSAGE);
            }
          },
        },
      );
    } catch (netErr) {
      if (waitingToastShown) hideWakingNote();
      // User cancelled: pass through without an error toast.
      if (config.signal?.aborted) throw netErr;
      const msg = 'Could not reach the server. Please try again in a minute.';
      if (!options.silent) {
        // Screen may toast the same error; dedupe shows it once.
        showFriendlyError(new ApiError(msg, 0, netErr));
      }
      throw new ApiError(msg, 0, netErr);
    }
    if (waitingToastShown) hideWakingNote();

    if (!response.ok) {
      if (response.status === 401 && typeof window !== 'undefined') {
        const refreshToken = authStorage.getRefreshToken();
        const isAuthEndpoint = endpoint.startsWith('/auth/');

        if (refreshToken && !isAuthEndpoint) {
          if (!isRefreshing) {
            isRefreshing = true;

            try {
              // Hard cap: a refresh that never answers must not hang every
              // queued request (and the session check) forever.
              const refreshResponse = await window.fetch(`${requireApiBaseUrl()}/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refreshToken }),
                signal: AbortSignal.timeout(15_000),
              });

              if (!refreshResponse.ok) {
                throw new Error('Refresh failed');
              }

              const refreshData = await refreshResponse.json();
              authStorage.setAuthSession(refreshData.data.tokens, refreshData.data.user);

              processQueue(null, refreshData.data.tokens.accessToken);

              // Retry the original request
              return this.fetch<T>(endpoint, options);
            } catch (err) {
              processQueue(err, null);
              authStorage.clearAuthSession();
              if (!window.location.pathname.startsWith('/login')) {
                window.location.href = '/login?expired=true';
              }
              throw new ApiError('Session expired', 401, null);
            } finally {
              isRefreshing = false;
            }
          } else {
            // Already refreshing, queue the request
            return new Promise<T>((resolve, reject) => {
              failedQueue.push({
                resolve: () => resolve(this.fetch<T>(endpoint, options)),
                reject: (err) => reject(err),
              });
            });
          }
        } else {
          // No refresh token or we are already on an auth endpoint
          authStorage.clearAuthSession();
          if (!window.location.pathname.startsWith('/login')) {
            window.location.href = '/login?expired=true';
          }
        }
      }

      let errorData: unknown;
      try {
        errorData = await response.json();
      } catch {
        errorData = null;
      }

      const message = isWakeStatus(response.status)
        ? 'Server is starting up but took too long. Please try again in a minute.'
        : extractReadableError(errorData, response.status, response.statusText);

      if (response.status !== 401 && !options.silent) {
        showFriendlyError(new ApiError(message, response.status, errorData));
      }
      throw new ApiError(message, response.status, errorData);
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json();
  },

  get<T>(endpoint: string, options?: Omit<RequestOptions, 'method' | 'body'>) {
    return this.fetch<T>(endpoint, { ...options, method: 'GET' });
  },

  post<T>(endpoint: string, body: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) {
    return this.fetch<T>(endpoint, { ...options, method: 'POST', body: JSON.stringify(body) });
  },

  put<T>(endpoint: string, body: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) {
    return this.fetch<T>(endpoint, { ...options, method: 'PUT', body: JSON.stringify(body) });
  },

  patch<T>(endpoint: string, body: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) {
    return this.fetch<T>(endpoint, { ...options, method: 'PATCH', body: JSON.stringify(body) });
  },

  delete<T>(endpoint: string, options?: Omit<RequestOptions, 'method' | 'body'>) {
    return this.fetch<T>(endpoint, { ...options, method: 'DELETE' });
  },
};
