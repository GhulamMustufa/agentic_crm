import { test, expect } from '@playwright/test';

const SHOT_DIR = process.env.PATTERN_BULK_SHOTS || '../../agentic-crm-audit/pr32-screenshots';

/**
 * PR32 pattern bulk: first statement, many new names. Card at top of
 * Need your OK shows rows + total + profit effect per pattern; client
 * sends pattern + limit only, server selects rows. Mocked sample data.
 */
test.describe('Approve by pattern', () => {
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
      if (url.includes('/banking/exceptions/pattern-preview')) {
        const body = route.request().postDataJSON() as { maxAmountCents: number };
        const under50 = body.maxAmountCents === 5000;
        return json({
          maxAmountCents: body.maxAmountCents,
          ownNameKnown: true,
          maxRowsPerApprove: 5000,
          patterns: [
            {
              pattern: 'MONEY_IN_SALES',
              currency: 'MYR',
              count: under50 ? 300 : 412,
              totalAmountCents: under50 ? '900000' : '1824000',
              profitEffectCents: under50 ? '900000' : '1824000',
              batchCount: under50 ? 300 : 412,
              batchTotalAmountCents: under50 ? '900000' : '1824000',
            },
            {
              pattern: 'MONEY_OUT_EXPENSE',
              currency: 'MYR',
              count: 86,
              totalAmountCents: '430000',
              profitEffectCents: '-430000',
              batchCount: 86,
              batchTotalAmountCents: '430000',
            },
            {
              pattern: 'OWN_NAME_PERSONAL',
              currency: 'MYR',
              count: 12,
              totalAmountCents: '60000',
              profitEffectCents: '0',
              batchCount: 12,
              batchTotalAmountCents: '60000',
            },
          ],
        });
      }
      if (url.includes('/banking/exceptions/resolve-pattern')) {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        resolveCalls.push(body);
        return json({
          resolvedCount: 412,
          failedCount: 0,
          resolvedExceptionIds: ['exc-p1', 'exc-p2'],
          totalAmountCents: '1824000',
          remainingCount: 0,
          message: 'Approved 412 rows.',
        });
      }
      if (url.includes('/banking/exceptions/undo-batch')) {
        return json({ undoneCount: 2, failedCount: 0 });
      }
      if (url.includes('/banking/exceptions/clusters')) {
        return json([]);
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
            meta: { pagination: { totalCount: 510, page: 1, pageSize: 50, totalPages: 11 } },
          }),
        });
      }
      return json({});
    });
  });

  test('card shows counts, totals, profit words; threshold change updates', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/exceptions');
    await expect(page.getByText('Approve by pattern')).toBeVisible();
    await expect(page.getByText(/Money in, under RM100/)).toBeVisible();
    await expect(page.getByText(/412 rows/)).toBeVisible();
    await expect(page.getByText(/Profit goes up/)).toBeVisible();
    await expect(page.getByText(/Profit goes down/)).toBeVisible();
    await expect(page.getByText(/Profit does not change/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve all as Sales' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve all as Expense' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve all as Personal' })).toBeVisible();
    await page.screenshot({ path: `${SHOT_DIR}/pattern-bulk-desktop-1440.png`, fullPage: true });

    await page.getByRole('button', { name: 'Under RM50', exact: true }).click();
    await expect(page.getByText(/Money in, under RM50/)).toBeVisible();
    await expect(page.getByText(/300 rows/)).toBeVisible();
  });

  test('confirm modal, approve sends pattern not row ids, Undo bar', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/exceptions');
    await page.getByRole('button', { name: 'Approve all as Sales' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm pattern approve' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/412 rows ·/)).toBeVisible();
    await expect(dialog.getByText(/Profit goes up/)).toBeVisible();
    await page.screenshot({ path: `${SHOT_DIR}/pattern-bulk-confirm-1440.png`, fullPage: true });

    await dialog.getByRole('button', { name: /Confirm — approve 412 rows/ }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]!.pattern).toBe('MONEY_IN_SALES');
    expect(resolveCalls[0]!.maxAmountCents).toBe(10000);
    expect(resolveCalls[0]!.currency).toBe('MYR');
    // Server selects rows — no client row-id list is sent.
    expect(resolveCalls[0]!.exceptionIds).toBeUndefined();
  });

  test('expense confirm blocked until category picked', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto('/exceptions');
    await page.getByRole('button', { name: 'Approve all as Expense' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm pattern approve' });
    await expect(dialog.getByText(/Profit goes down/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Confirm — approve/ })).toBeDisabled();
    await dialog.getByLabel('Expense category').selectOption('6030');
    await expect(dialog.getByRole('button', { name: /Confirm — approve/ })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: `${SHOT_DIR}/pattern-bulk-mobile-${width}.png`,
        fullPage: true,
      });
    }
  });
});
