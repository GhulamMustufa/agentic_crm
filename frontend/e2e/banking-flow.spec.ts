import { test, expect } from '@playwright/test';

test.describe('Banking & Statement Ingestion Flow', () => {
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

    await page.route('**/api/v1/banking/accounts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 'acc-1',
              accountName: 'Operating Vault',
              institutionName: 'Chase Business Checking',
              accountType: 'CHECKING',
              currency: 'USD',
              accountNumberLast4: '4092',
              currentBalanceCents: '1250000',
              reconciledBalanceCents: '1250000',
              isActive: true,
              createdAt: '2026-10-01T00:00:00Z',
            },
            {
              id: 'acc-2',
              accountName: 'Reserve Vault',
              institutionName: 'SVB Corporate Savings',
              accountType: 'SAVINGS',
              currency: 'USD',
              accountNumberLast4: '8812',
              currentBalanceCents: '5400000',
              reconciledBalanceCents: '5400000',
              isActive: true,
              createdAt: '2026-10-01T00:00:00Z',
            },
          ],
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
  });

  test('should display connected bank accounts and statement upload dropzone', async ({ page }) => {
    // 1. Visit Banking Page
    await page.goto('/banking');
    await expect(page.getByRole('heading', { name: /bank accounts/i })).toBeVisible();

    // 2. Verify Connected Accounts
    await expect(page.getByText('Chase Business Checking')).toBeVisible();
    await expect(page.getByText('SVB Corporate Savings')).toBeVisible();

    // 3. Verify Statement Upload Dropzone & Bank Badges
    const uploadDropzone = page.getByRole('heading', { name: /click or drag bank statements/i });
    await expect(uploadDropzone).toBeVisible();
    await expect(page.getByText('Maybank', { exact: true })).toBeVisible();
    await expect(page.getByText('Chase', { exact: true })).toBeVisible();
    await expect(page.getByText('Mercury', { exact: true })).toBeVisible();
  });
  test('shows the imported row count and review status from the processing job', async ({
    page,
  }) => {
    const fileName = 'small-statement.csv';
    await page.route('**/banking/statements/presigned-url', (route) =>
      route.fulfill({
        json: { data: { url: 'http://localhost:3099/test-upload', objectKey: 'sample-key' } },
      }),
    );
    await page.route('**/test-upload', (route) => route.fulfill({ status: 200 }));
    await page.route('**/banking/statements/queue-upload', (route) =>
      route.fulfill({ json: { data: { jobId: 'sample-job', status: 'QUEUED' } } }),
    );
    await page.route('**/banking/statements/jobs/sample-job', (route) =>
      route.fulfill({
        json: {
          data: {
            state: 'completed',
            result: {
              statement: { id: 'sample-statement', status: 'PARSED' },
              transactionCount: 17,
              proposalsCount: 4,
              exceptionsCount: 2,
            },
          },
        },
      }),
    );
    await page.goto('/banking');
    await page.getByRole('heading', { name: /click or drag bank statements/i }).waitFor();
    await page.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: 'text/csv',
      buffer: Buffer.from('Date,Description,Amount\n2026-11-08,Studio rent,-650.00'),
    });
    await expect(page.getByText('1 of 1 completed')).toBeVisible();
    await expect(page.getByText('Ready to review', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('17 rows', { exact: true })).toBeVisible();
    await expect(page.getByText('4 suggestions', { exact: true })).toBeVisible();
    await expect(page.getByText('2 needs review', { exact: true })).toBeVisible();
  });
});
