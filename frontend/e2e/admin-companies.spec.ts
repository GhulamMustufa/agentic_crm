import { test, expect } from '@playwright/test';

const SHOT_DIR = process.env.ADMIN_SHOTS || '../../agentic-crm-audit/pr29-screenshots';

function company(i: number) {
  const isTest = i % 4 === 3;
  return {
    id: `co-${i}`,
    name: isTest ? `TEST Sample ${i}` : `Sample Company ${i} Sdn Bhd`,
    status: i === 1 ? 'SUSPENDED' : 'ACTIVE',
    currency: 'MYR',
    members: 1 + (i % 3),
    statements: i,
    rows: i * 120,
    invoices: i % 5,
    ownerEmails: [`owner${i}@sample-company-${i}.my`],
    isTest,
    createdAt: new Date(Date.UTC(2026, 11, 23 - i)).toISOString(),
  };
}
const companies = Array.from({ length: 16 }, (_, i) => company(i)); // 12 real, 4 TEST, 1 disabled
const users = companies.map((c, i) => ({
  id: `u-${i}`,
  email: c.ownerEmails[0],
  fullName: `Sample Owner ${i}`,
  status: i === 1 ? 'SUSPENDED' : 'ACTIVE',
  companies: 1,
  isAdmin: false,
  createdAt: c.createdAt,
}));

test.describe('Clean admin companies list', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('agentic_os_token', 'mock-token');
      localStorage.setItem('agentic_os_tenant_id', 'org-1');
      localStorage.setItem(
        'agentic_os_user',
        JSON.stringify({
          id: 'usr-1',
          email: 'admin@sample.my',
          fullName: 'Admin',
          tenantId: 'org-1',
        }),
      );
      document.cookie = 'token=<redacted>; path=/';
      document.cookie = 'tenantId=org-1; path=/';
    });
    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      const json = (data: unknown) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data }),
        });
      if (url.includes('/admin/overview'))
        return json({
          companies: 16,
          users: 16,
          statements: 120,
          rows: 14400,
          suspendedUsers: 1,
          invoices: 30,
          aiCostEstimateUsd: 2.4,
        });
      if (url.includes('/admin/companies') && url.includes('clear-preview'))
        return json({
          name: 'Sample Company 0 Sdn Bhd',
          isTest: false,
          statements: 2,
          rows: 240,
          needOk: 10,
          invoices: 1,
          bookEntries: 5,
          files: 2,
        });
      if (url.includes('/admin/companies')) return json(companies);
      if (url.includes('/admin/users')) return json(users);
      if (url.includes('/admin/settings'))
        return json({
          freeMonthlyLimit: 5,
          freeMaxPdfPages: 100,
          proPriceUsd: 19,
          firmPriceUsd: 49,
          paymentsEnabled: false,
          announcement: '',
          announcementOn: false,
        });
      if (url.includes('/admin/health'))
        return json({
          ai: { gemini: false, deepseek: true },
          emailConfigured: false,
          paymentsEnabled: false,
          announcementOn: false,
        });
      if (url.includes('/admin/audit')) return json([]);
      if (url.includes('/organizations'))
        return json({ id: 'org-1', name: 'Sample Co', baseCurrency: 'MYR' });
      return json({});
    });
  });

  test('stats, TEST hidden default, search, filter, see more, actions menu, clear panel', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Companies' })).toBeVisible();
    // Default Real: TEST hidden, 10 of 12 real shown.
    await expect(page.getByText('TEST Sample')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /See more \(2 more companies\)/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Real (12)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.screenshot({ path: `${SHOT_DIR}/admin-companies-desktop-1440.png`, fullPage: true });

    // Search by owner email.
    await page.getByPlaceholder('Search company or owner email').fill('owner5@');
    await expect(page.getByText('Sample Company 5 Sdn Bhd')).toBeVisible();
    await expect(page.getByText('Sample Company 6 Sdn Bhd')).toHaveCount(0);
    await page.getByPlaceholder('Search company or owner email').fill('');

    // TEST filter.
    await page.getByRole('button', { name: 'TEST (4)' }).click();
    await expect(page.getByText('TEST Sample 3')).toBeVisible();
    await expect(page.getByText('Sample Company 0 Sdn Bhd')).toHaveCount(0);

    // Disabled filter.
    await page.getByRole('button', { name: 'Disabled (1)' }).click();
    await expect(page.getByText('Sample Company 1 Sdn Bhd')).toBeVisible();
    await expect(page.getByText('DISABLED', { exact: true })).toBeVisible();

    // Back to Real, actions menu opens clear panel (PR26 flow kept).
    await page.getByRole('button', { name: 'Real (12)' }).click();
    await page.getByRole('button', { name: 'Actions for Sample Company 0 Sdn Bhd' }).click();
    await expect(page.getByRole('menuitem', { name: '+5 bonus statements' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Disable / enable owner…' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Clear test data…' }).click();
    await page.getByRole('button', { name: 'Preview what will delete' }).click();
    await expect(page.getByText(/Will delete: 2 statements/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear test data', exact: true })).toBeDisabled();

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: `${SHOT_DIR}/admin-companies-mobile-${width}.png`,
        fullPage: true,
      });
    }
  });
});
