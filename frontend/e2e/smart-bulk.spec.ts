import { test, expect } from '@playwright/test';

const SHOT_DIR = process.env.SMART_BULK_SHOTS || '../../agentic-crm-audit/pr27-screenshots';

function cluster(i: number) {
  const inflow = i % 3 !== 2;
  return {
    payee: `Sample Customer ${i}`,
    count: 8 - (i % 4),
    totalAmountCents: String(40000 + i * 1375),
    currency: 'MYR',
    direction: inflow ? 'INFLOW' : 'OUTFLOW',
    suggestedCategory: 'Retained Earnings',
    suggestedAccountCode: '3999',
    averageConfidence: 45,
    minConfidence: 45,
    bulkSafe: false,
    bulkBlockReason:
      'Suggested category is not safe for group approve. Pick a real category first.',
    exceptionIds: [`exc-g${i}-1`, `exc-g${i}-2`],
  };
}

test.describe('Smart bulk approve', () => {
  const resolveCalls: Array<Record<string, unknown>> = [];

  test.beforeEach(async ({ page }) => {
    resolveCalls.length = 0;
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
      document.cookie = 'token=mock-token; path=/';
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
      if (url.includes('/banking/exceptions/resolve-groups')) {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        resolveCalls.push(body);
        const groups = (body.groups as Array<Record<string, unknown>>) || [];
        const ids = groups.flatMap((g) => (g.exceptionIds as string[]) || []);
        return json({
          resolvedCount: ids.length,
          failedCount: 0,
          resolvedExceptionIds: ids,
          ruleRemembered: true,
        });
      }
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

  test('select money-in groups, confirm totals, approve as Sales, Undo bar', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/exceptions');
    await expect(page.getByText('Approve same-name groups')).toBeVisible();

    // Two money-in groups: Customer 0 (8 rows) + Customer 1 (7 rows).
    await page.getByLabel('Select group Sample Customer 0').check();
    await page.getByLabel('Select group Sample Customer 1').check();
    await expect(page.getByText(/2 groups · 15 rows/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve as Sales' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve as Personal' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Approve as Expense/ })).toHaveCount(0);
    await page.screenshot({ path: `${SHOT_DIR}/smart-bulk-desktop-1440.png`, fullPage: true });

    await page.getByRole('button', { name: 'Approve as Sales' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm bulk approve' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/2 groups · 15 rows/)).toBeVisible();
    await expect(dialog.getByText(/Profit goes up/)).toBeVisible();
    await page.screenshot({ path: `${SHOT_DIR}/smart-bulk-confirm-1440.png`, fullPage: true });

    await dialog.getByRole('button', { name: /Confirm — approve 15 rows/ }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    // ONE server call for both groups (fast bulk, 23 Dec).
    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]!.rememberRule).toBe(true);
    const sentGroups = resolveCalls[0]!.groups as Array<Record<string, unknown>>;
    expect(sentGroups).toHaveLength(2);
    for (const group of sentGroups) {
      expect(group.accountCode).toBe('4010');
      expect(group.categoryChosenByUser).toBe(true);
    }
  });

  test('mixed money in + out: Personal only, no Sales/Expense', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto('/exceptions');
    await expect(page.getByText('Approve same-name groups')).toBeVisible();
    // Customer 0 money in, Customer 2 money out.
    await page.getByLabel('Select group Sample Customer 0').check();
    await page.getByLabel('Select group Sample Customer 2').check();
    await expect(page.getByText(/money in \+ out/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve as Personal' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve as Sales' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Approve as Expense/ })).toHaveCount(0);

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOT_DIR}/smart-bulk-mobile-${width}.png`, fullPage: true });
    }
  });

  test('money out only: Expense pick in confirm, never Sales', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/exceptions');
    await page.getByRole('button', { name: 'Money out' }).click();
    await page.getByLabel('Select group Sample Customer 2').check();
    await page.getByLabel('Select group Sample Customer 5').check();
    await expect(page.getByRole('button', { name: 'Approve as Sales' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Approve as Expense…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm bulk approve' });
    await expect(dialog).toBeVisible();
    // Confirm blocked until category picked.
    await expect(dialog.getByRole('button', { name: /Confirm — approve/ })).toBeDisabled();
    await dialog.getByLabel(/what was it for/i).selectOption('6030');
    await dialog.getByRole('button', { name: /Confirm — approve/ }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(resolveCalls).toHaveLength(1);
    const sentGroups = resolveCalls[0]!.groups as Array<Record<string, unknown>>;
    expect(sentGroups).toHaveLength(2);
    for (const group of sentGroups) expect(group.accountCode).toBe('6030');
  });
});
