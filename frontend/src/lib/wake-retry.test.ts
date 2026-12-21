import { describe, expect, it, vi } from 'vitest';
import {
  isRetryableRequest,
  isWakeStatus,
  wakeRetryDelayMs,
  withWakeRetry,
} from './wake-retry';

describe('wake retry rules', () => {
  it('treats gateway/sleeping statuses as wake-up', () => {
    expect(isWakeStatus(502)).toBe(true);
    expect(isWakeStatus(503)).toBe(true);
    expect(isWakeStatus(504)).toBe(true);
    expect(isWakeStatus(500)).toBe(false);
    expect(isWakeStatus(401)).toBe(false);
  });

  it('retries safe reads and login, never blind-retries writes/uploads', () => {
    expect(isRetryableRequest('GET', '/banking/statements')).toBe(true);
    expect(isRetryableRequest('POST', '/auth/login')).toBe(true);
    expect(isRetryableRequest('POST', '/banking/statements/presign')).toBe(false);
    expect(isRetryableRequest('POST', '/auth/register')).toBe(false);
    expect(isRetryableRequest('POST', '/banking/exceptions/1/resolve')).toBe(false);
    expect(isRetryableRequest('DELETE', '/invoices/1')).toBe(false);
  });

  it('backs off but stays inside the wait budget', () => {
    expect(wakeRetryDelayMs(0)).toBe(2000);
    expect(wakeRetryDelayMs(1)).toBe(4000);
    expect(wakeRetryDelayMs(10)).toBeLessThanOrEqual(15000);
  });

  it('retries a sleeping response then returns success', async () => {
    const attempt = vi
      .fn()
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ status: 200 });
    const onWaiting = vi.fn();
    const sleep = vi.fn().mockResolvedValue(undefined);

    const result = await withWakeRetry(attempt, {
      retryable: true,
      onWaiting,
      sleep,
      now: () => 0,
    });

    expect(result.status).toBe(200);
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onWaiting).toHaveBeenCalledTimes(1);
  });

  it('gives up after the budget and returns last response', async () => {
    let clock = 0;
    const attempt = vi.fn().mockResolvedValue({ status: 503 });
    const result = await withWakeRetry(attempt, {
      retryable: true,
      budgetMs: 5000,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    });
    expect(result.status).toBe(503);
    expect(attempt.mock.calls.length).toBeGreaterThan(1);
    expect(clock).toBeLessThanOrEqual(5000);
  });

  it('does not retry non-retryable requests', async () => {
    const attempt = vi.fn().mockResolvedValue({ status: 503 });
    const result = await withWakeRetry(attempt, { retryable: false });
    expect(result.status).toBe(503);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('retries network failure for retryable requests', async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce({ status: 200 });
    const result = await withWakeRetry(attempt, {
      retryable: true,
      sleep: async () => undefined,
      now: () => 0,
    });
    expect(result.status).toBe(200);
  });
});
