import { test, expect } from '@playwright/test';

const SHOT_DIR = process.env.GROUP_LIST_SHOTS || '../../agentic-crm-audit/pr26-screenshots';

function cluster(i: number) {
  const inflow = i % 3 !== 2;
  const safe = i === 0;
  return {
    payee: safe ? 'Sample Software Co' : `Sample Customer ${i}`,
    count: 8 - (i % 4),
    totalAmountCents: String(4000 + i * 1375),
    currency: 'MYR',
    direction: inflow ? 'INFLOW' : 'OUTFLOW',
    suggestedCategory: safe ? 'Software & subscriptions' : 'Retained Earnings',
    suggestedAccountCode: safe ? '6010' : '3999',
    averageConfidence: safe ? 96 : 45,
    minConfidence: safe ? 94 : 45,
    bulkSafe: safe,
    bulkBlockReason: safe
      ? undefined
      : 'Suggested category is not safe for group approve. Pick a real category first.',
    exceptionIds: [`exc-g${i}-1`, `exc-g${i}-2`],
  };
}

test.describe('Clean group list', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('agentic_os_token', 'mock-token');
      localStorage.setItem('agentic_os_tenant_id', 'org-1');
      localStorage.setItem(
        'agentic_os_user',
        JSON.stringify({
          id: 'usr-1',
          email: 'demo@example.com',
          fullName: 'Demo',
          tenantId: 'org-1',
        }),
      );
      document.cookie = 'token=mock; path=/';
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
      if (url.includes('/banking/exceptions/clusters')) {
        return json(Array.from({ length: 12 }, (_, i) => cluster(i)));
      }
      if (url.includes('/organizations')) {
        return json({ id: 'org-1', name: 'Demo Co', baseCurrency: 'MYR' });
      }
      if (url.includes('/banking/exceptions')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [
              {
                id: 'exc-1',
                createdAt: '2026-11-06T08:30:00.000Z',
                type: 'UNKNOWN_TRANSACTION',
                reason: 'Sample row',
                severity: 'medium',
                status: 'OPEN',
                evidence: [
                  { source: 'TRANSACTION_CONTEXT', signedAmountCents: '4000', rawMemo: 'SAMPLE' },
                ],
                proposedResolution: {
                  amountCents: 4000,
                  signedAmountCents: '4000',
                  transactionDate: '2026-11-06',
                },
              },
            ],
            meta: { pagination: { totalCount: 1, page: 1, pageSize: 50, totalPages: 1 } },
          }),
        });
      }
      return json({});
    });
  });

  test('one warning, compact rows, chips, search, filter, see more', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/exceptions');
    await expect(page.getByText('Approve same-name groups')).toBeVisible();
    // One top warning only — repeated red text is gone.
    await expect(page.getByText(/not sure yet — pick what it was for first/)).toHaveCount(1);
    await expect(page.getByText('Suggested category is not safe')).toHaveCount(0);
    await expect(page.getByText('Retained Earnings')).toHaveCount(0);
    // Show 10 first.
    await expect(page.locator('li').filter({ hasText: 'rows' })).toHaveCount(10);
    await expect(page.getByRole('button', { name: /See more \(2 more groups\)/ })).toBeVisible();
    // Direction-aware chips: money in has Sales, money out has Expense, never crossed.
    await expect(page.getByRole('button', { name: 'Sales', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Expense…' }).first()).toBeVisible();
    await page.screenshot({ path: `${SHOT_DIR}/groups-desktop-1440.png`, fullPage: true });

    // Search narrows.
    await page.getByPlaceholder('Search name…').fill('Customer 3');
    await expect(page.locator('li').filter({ hasText: 'rows' })).toHaveCount(1);
    await page.getByPlaceholder('Search name…').fill('');

    // Money out filter: no Sales chips.
    await page.getByRole('button', { name: 'Money out' }).click();
    await expect(page.getByRole('button', { name: 'Sales', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Expense…' }).first()).toBeVisible();

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole('button', { name: 'All', exact: true }).click();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOT_DIR}/groups-mobile-${width}.png`, fullPage: true });
    }
  });
  test('approve-groups anchor exists and hash scrolls to it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto('/exceptions#approve-groups');
    await expect(page.getByText('Approve same-name groups')).toBeVisible();
    await expect(page.locator('#approve-groups')).toHaveCount(1);
    await expect
      .poll(async () => (await page.locator('#approve-groups').boundingBox())?.y ?? 9999)
      .toBeLessThan(300);
  });
});
