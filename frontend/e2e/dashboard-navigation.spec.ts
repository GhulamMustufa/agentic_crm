import { test, expect } from '@playwright/test';

test.describe('Dashboard & Navigation Flow', () => {
  test.beforeEach(async ({ page }) => {
    // Inject authenticated session
    await page.addInitScript(() => {
      localStorage.setItem('agentic_os_token', 'mock-token-xyz');
      localStorage.setItem('agentic_os_tenant_id', 'org-1');
      localStorage.setItem(
        'agentic_os_user',
        JSON.stringify({
          id: 'usr-1',
          email: 'founder@omnicorp.io',
          fullName: 'Founder',
          tenantId: 'org-1',
        }),
      );
      document.cookie = 'token=mock-token-xyz; path=/';
      document.cookie = 'tenantId=org-1; path=/';
    });

    // Mock API responses
    await page.route('**/api/v1/organizations/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: { id: 'org-1', name: 'OmniCorp Inc.', baseCurrency: 'USD' },
        }),
      });
    });

    await page.route('**/api/v1/banking/overview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            booksStatus: 'RECONCILED',
            transactionsProcessedCount: 42,
            reconciledAmountCents: 1250000,
            pendingExceptionsCount: 2,
            totalCashBalanceCents: 5400000,
            accounts: [],
            recentTransactions: [],
          },
        }),
      });
    });

    await page.route('**/api/v1/banking/accounts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 'acc-1',
              accountName: 'Main Bank Account',
              currency: 'USD',
              currentBalanceCents: 5400000,
            },
          ],
        }),
      });
    });

    await page.route('**/api/v1/banking/transactions', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 'tx-1',
              description: 'Client payment',
              amountCents: 125000,
              currency: 'USD',
              status: 'RECONCILED',
              transactionDate: '2026-11-08',
            },
          ],
          meta: { pagination: { totalCount: 42 } },
        }),
      });
    });

    await page.route('**/api/v1/banking/statements', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [] }),
      });
    });

    await page.route('**/api/v1/banking/exceptions*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'exc-1', status: 'OPEN' },
            { id: 'exc-2', status: 'OPEN' },
          ],
          meta: { pagination: { totalCount: 2 } },
        }),
      });
    });
  });

  test('should render dashboard metrics and navigate across main sections', async ({ page }) => {
    // 1. Visit Dashboard
    await page.goto('/overview');
    await expect(page.getByRole('heading', { name: /^home$/i })).toBeVisible();

    // 2. Verify Key Metric Cards with exact match
    await expect(page.getByText('Your company', { exact: true })).toBeVisible();
    await expect(page.getByText('Total Cash Balance', { exact: true })).toBeVisible();
    await expect(page.getByText('42 rows sorted')).toBeVisible();

    // 3. Test Sidebar Navigation: Approvals
    await page.getByRole('link', { name: '2 · Check' }).click();
    await expect(page).toHaveURL(/\/exceptions/);
    await expect(page.getByRole('heading', { name: /2 · check & 3 · approve/i })).toBeVisible();

    // 4. Test Sidebar Navigation: Banking
    await page.getByRole('link', { name: '1 · Upload' }).click();
    await expect(page).toHaveURL(/\/banking/);
    await expect(page.getByRole('heading', { name: /1 · upload bank file/i })).toBeVisible();

    // 5. Test Sidebar Navigation: Overview
    await page.getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/\/overview/);
    await expect(page.getByRole('heading', { name: /^home$/i })).toBeVisible();
  });
});
