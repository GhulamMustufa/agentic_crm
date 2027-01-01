// Free hosting sleeps after idle time. First request can fail with a
// gateway error (502/503/504) or a network error while the server wakes
// (~30 seconds). Retry only requests that are safe to repeat: reads and
// login. Writes/uploads are never blind-retried — the first attempt may
// already have reached the server.

export const WAKE_BUDGET_MS = 60_000;
export const WAKE_MESSAGE = 'Starting up… your data is safe. Wait a moment.';

export function isWakeStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export function isRetryableRequest(method: string, endpoint: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') return true;
  // Login creates no business data; repeating it is safe.
  if (m === 'POST' && endpoint.startsWith('/auth/login')) return true;
  return false;
}

export function wakeRetryDelayMs(attempt: number): number {
  return Math.min(2000 * 2 ** attempt, 15000);
}

interface WakeRetryOptions {
  retryable: boolean;
  budgetMs?: number;
  onWaiting?: () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withWakeRetry<T extends { status: number }>(
  attempt: () => Promise<T>,
  options: WakeRetryOptions,
): Promise<T> {
  const budgetMs = options.budgetMs ?? WAKE_BUDGET_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const start = now();
  let tries = 0;

  for (;;) {
    let response: T;
    try {
      response = await attempt();
    } catch (err) {
      const elapsed = now() - start;
      if (!options.retryable || elapsed >= budgetMs) throw err;
      options.onWaiting?.();
      await sleep(Math.min(wakeRetryDelayMs(tries++), budgetMs - elapsed));
      continue;
    }

    if (!options.retryable || !isWakeStatus(response.status)) return response;
    const elapsed = now() - start;
    if (elapsed >= budgetMs) return response;
    options.onWaiting?.();
    await sleep(Math.min(wakeRetryDelayMs(tries++), budgetMs - elapsed));
  }
}
