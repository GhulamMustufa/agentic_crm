import { test, expect, type Page } from '@playwright/test';

function jwt(expSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ sub: 'user-1', exp: expSeconds })}.signature`;
}

const now = () => Math.floor(Date.now() / 1000);

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/organizations')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'org-1', name: 'OmniCorp Inc.', baseCurrency: 'MYR' }],
        }),
      });
    }
    if (url.includes('/dashboard')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            totalBalanceCents: 0,
            transactionCount: 0,
            totalReconciledCents: 0,
            exceptionsCount: 0,
            accounts: [],
            recentTransactions: [],
            primaryCurrency: 'MYR',
          },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    });
  });
}

async function seed(page: Page, values: Record<string, string>) {
  await page.addInitScript((entries) => {
    if (sessionStorage.getItem('session-hang-seeded')) return;
    sessionStorage.setItem('session-hang-seeded', '1');
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, values);
}

const goodUser = JSON.stringify({
  id: 'user-1',
  email: 'founder@example.com',
  fullName: 'Founder',
  tenantId: 'org-1',
});

test.describe('Verifying session never hangs', () => {
  test('valid session reaches the dashboard', async ({ page }) => {
    await mockApi(page);
    await seed(page, {
      agentic_os_token: jwt(now() + 3600),
      agentic_os_refresh_token: jwt(now() + 86400),
      agentic_os_user: goodUser,
      agentic_os_tenant_id: 'org-1',
    });
    await page.goto('/overview');
    await expect(page.getByText('Verifying session...')).toHaveCount(0, { timeout: 10000 });
    await expect(page).toHaveURL(/\/overview/);
  });

  test('stale expired session is cleared and lands on login, no hang', async ({ page }) => {
    await mockApi(page);
    await seed(page, {
      agentic_os_token: jwt(now() - 3600),
      agentic_os_refresh_token: jwt(now() - 60),
      agentic_os_user: goodUser,
      agentic_os_tenant_id: 'org-1',
    });
    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login\?expired=true/, { timeout: 10000 });
    await expect(page.getByText('Verifying session...')).toHaveCount(0);
    const stored = await page.evaluate(() => localStorage.getItem('agentic_os_token'));
    expect(stored).toBeNull();
  });

  test('corrupt stored user is cleared and lands on login, no hang', async ({ page }) => {
    await mockApi(page);
    await seed(page, {
      agentic_os_token: jwt(now() + 3600),
      agentic_os_user: '{not json',
      agentic_os_tenant_id: 'org-1',
    });
    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login\?expired=true/, { timeout: 10000 });
    await expect(page.getByText('Verifying session...')).toHaveCount(0);
  });

  test('live cookie with no local session does not loop login/dashboard', async ({
    page,
    context,
  }) => {
    await mockApi(page);
    await context.addCookies([
      { name: 'token', value: jwt(now() + 3600), url: 'http://localhost:3099' },
    ]);
    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login/, { timeout: 10000 });
    await page.waitForTimeout(1500);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('Verifying session...')).toHaveCount(0);
  });

  test('blocked storage does not hang the verifying screen', async ({ page }) => {
    await mockApi(page);
    await page.addInitScript(() => {
      const blocked = () => {
        throw new Error('storage blocked');
      };
      Storage.prototype.getItem = blocked;
      Storage.prototype.setItem = blocked;
      Storage.prototype.removeItem = blocked;
    });
    await page.goto('/overview');
    // Either it lands on login, or the friendly error card appears with
    // Try again / Sign out. It must never sit on Verifying forever.
    await expect
      .poll(
        async () => {
          if (/\/login/.test(page.url())) return 'login';
          if (
            await page
              .getByRole('button', { name: 'Sign out' })
              .isVisible()
              .catch(() => false)
          )
            return 'error-card';
          return 'waiting';
        },
        { timeout: 15000 },
      )
      .not.toBe('waiting');
  });
});
