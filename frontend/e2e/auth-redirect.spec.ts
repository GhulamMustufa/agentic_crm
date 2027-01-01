import { test, expect, type Page } from '@playwright/test';

function jwt(expSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode({ sub: 'user-1', exp: expSeconds })}.signature`;
}

const now = () => Math.floor(Date.now() / 1000);
const validToken = () => jwt(now() + 3600);
const expiredToken = () => jwt(now() - 3600);

async function mockDashboard(page: Page) {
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

async function seedLocalSession(page: Page, accessToken: string, refreshToken?: string) {
  await page.addInitScript(
    ([access, refresh]) => {
      // Seed once only, like a real browser: clearing the session must stick
      // across the redirect to /login?expired=true.
      if (sessionStorage.getItem('auth-redirect-seeded')) return;
      sessionStorage.setItem('auth-redirect-seeded', '1');
      localStorage.setItem('agentic_os_token', access);
      if (refresh) localStorage.setItem('agentic_os_refresh_token', refresh);
      localStorage.setItem(
        'agentic_os_user',
        JSON.stringify({ id: 'user-1', email: 'founder@example.com', fullName: 'Founder' }),
      );
      localStorage.setItem('agentic_os_tenant_id', 'org-1');
    },
    [accessToken, refreshToken ?? ''],
  );
}

test.describe('signed-in users never see login/register', () => {
  test('live session cookie redirects /login and /register to the dashboard', async ({
    page,
    context,
  }) => {
    await mockDashboard(page);
    await context.addCookies([
      { name: 'token', value: validToken(), url: 'http://localhost:3099' },
    ]);
    await seedLocalSession(page, validToken());

    await page.goto('/login');
    await expect(page).toHaveURL(/\/overview/, { timeout: 10000 });
    await expect(page.getByRole('button', { name: /^sign in$/i })).toHaveCount(0);

    await page.goto('/register');
    await expect(page).toHaveURL(/\/overview/, { timeout: 10000 });
    await expect(page.getByRole('heading', { name: /create an account/i })).toHaveCount(0);
  });

  test('local-storage-only session redirects /register to the dashboard', async ({ page }) => {
    await mockDashboard(page);
    await seedLocalSession(page, validToken());

    await page.goto('/register');
    await expect(page).toHaveURL(/\/overview/, { timeout: 10000 });
  });

  test('expired access token with valid refresh token still goes to the dashboard', async ({
    page,
  }) => {
    await mockDashboard(page);
    await seedLocalSession(page, expiredToken(), validToken());

    await page.goto('/login');
    await expect(page).toHaveURL(/\/overview/, { timeout: 10000 });
  });

  test('ended session stays on login with a plain message and is cleared', async ({ page }) => {
    await seedLocalSession(page, expiredToken(), expiredToken());

    await page.goto('/login');
    await expect(page).toHaveURL(/\/login/, { timeout: 10000 });
    await expect(page.getByText(/your session ended\. please sign in again\./i)).toBeVisible();
    // Form button (the friendly toast also has a Sign in button).
    await expect(page.locator('form').getByRole('button', { name: /^sign in$/i })).toBeVisible();
    const stored = await page.evaluate(() => localStorage.getItem('agentic_os_token'));
    expect(stored).toBeNull();
  });

  test('no session shows the login form', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: /welcome back/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
  });
});
