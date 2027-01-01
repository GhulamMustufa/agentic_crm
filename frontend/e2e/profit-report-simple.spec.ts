import { test, expect, type Page } from '@playwright/test';

const SHOT_DIR = process.env.PROFIT_SHOTS || '../../agentic-crm-audit/pr33-screenshots';

type Mode = 'november' | 'empty' | 'loss' | 'error';

async function mockApi(page: Page, mode: Mode) {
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
    if (mode === 'error' && url.includes('/ledger/reports/')) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Server error' }),
      });
    }
    if (url.includes('/ledger/periods')) {
      return json([
        { id: 'p-nov', periodName: 'November 2026', startDate: '2026-11-01' },
        { id: 'p-oct', periodName: 'October 2026', startDate: '2026-10-01' },
      ]);
    }
    if (url.includes('/organizations')) {
      return json({ id: 'org-1', name: 'Demo Co', baseCurrency: 'MYR' });
    }
    if (url.includes('/ledger/reports/profit-and-loss')) {
      if (mode === 'empty') {
        return json({
          periodName: 'November 2026',
          baseCurrency: 'MYR',
          revenues: [],
          expenses: [],
          totalRevenueCents: '0',
          totalExpenseCents: '0',
          netIncomeCents: '0',
        });
      }
      if (mode === 'loss') {
        return json({
          periodName: 'November 2026',
          baseCurrency: 'MYR',
          revenues: [
            { accountId: 'a1', accountCode: '4010', accountName: 'Sales', amountCents: '100000' },
          ],
          expenses: [
            { accountId: 'a2', accountCode: '5010', accountName: 'Rent', amountCents: '150000' },
          ],
          totalRevenueCents: '100000',
          totalExpenseCents: '150000',
          netIncomeCents: '-50000',
        });
      }
      const isOctober = url.includes('periodId=p-oct');
      return json({
        periodName: isOctober ? 'October 2026' : 'November 2026',
        baseCurrency: 'MYR',
        revenues: [
          {
            accountId: 'a1',
            accountCode: '4010',
            accountName: 'Sales',
            amountCents: isOctober ? '200000' : '430000',
          },
        ],
        expenses: [
          {
            accountId: 'a2',
            accountCode: '5010',
            accountName: 'Rent and bills',
            amountCents: isOctober ? '50000' : '94650',
          },
        ],
        totalRevenueCents: isOctober ? '200000' : '430000',
        totalExpenseCents: isOctober ? '50000' : '94650',
        netIncomeCents: isOctober ? '150000' : '335350',
      });
    }
    if (url.includes('/ledger/reports/balance-sheet')) {
      const empty = mode === 'empty';
      return json({
        periodName: 'November 2026',
        baseCurrency: 'MYR',
        assets: empty
          ? []
          : [{ accountId: 'b1', accountCode: '1010', accountName: 'Bank', amountCents: '335350' }],
        liabilities: [],
        equity: empty
          ? []
          : [
              {
                accountId: 'b2',
                accountCode: '3010',
                accountName: 'Owner money',
                amountCents: '335350',
              },
            ],
        totalAssetsCents: empty ? '0' : '335350',
        totalLiabilitiesCents: '0',
        totalEquityCents: empty ? '0' : '335350',
        isBalanced: true,
      });
    }
    if (url.includes('/ledger/reports/trial-balance')) {
      const empty = mode === 'empty';
      return json({
        periodName: 'November 2026',
        rows: empty
          ? []
          : [
              {
                accountCode: '1010',
                accountName: 'Bank',
                classification: 'ASSET',
                debitCents: '335350',
                creditCents: '0',
              },
              {
                accountCode: '4010',
                accountName: 'Sales',
                classification: 'REVENUE',
                debitCents: '0',
                creditCents: '335350',
              },
            ],
        totalDebitCents: empty ? '0' : '335350',
        totalCreditCents: empty ? '0' : '335350',
        isBalanced: true,
      });
    }
    return json({});
  });
}

test.describe('Profit report simple top', () => {
  test('3 big numbers exact, easy words, accountant closed then opens one at a time', async ({
    page,
  }) => {
    await mockApi(page, 'november');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/reports');

    await expect(page.getByRole('heading', { name: '4 · Reports' })).toBeVisible();
    await expect(page.getByTestId('profit-month')).toContainText('November 2026');
    await expect(page.getByTestId('money-in')).toContainText(/RM\s*4,300\.00/);
    await expect(page.getByTestId('money-out')).toContainText(/RM\s*946\.50/);
    await expect(page.getByTestId('profit-result')).toContainText('Profit');
    await expect(page.getByTestId('profit-result')).toContainText(/RM\s*3,353\.50/);
    await expect(page.getByText('Profit = money in − money out')).toBeVisible();
    await expect(page.getByText('Books balance ✓')).toBeVisible();
    await expect(page.getByText('Executive Financial Summary')).toHaveCount(0);
    await expect(page.getByText(/Double-Entry Balance Verified/)).toHaveCount(0);

    // Accountant detail closed by default.
    await expect(page.getByText('For your accountant')).toBeVisible();
    await expect(page.getByTestId('accountant-balance-sheet')).toBeHidden();
    await expect(page.getByTestId('accountant-trial-balance')).toBeHidden();

    await page.screenshot({ path: `${SHOT_DIR}/profit-desktop-1440.png`, fullPage: true });

    // Open balance sheet, then trial balance closes it (exclusive).
    await page.getByRole('button', { name: /balance sheet/i }).click();
    await expect(page.getByTestId('accountant-balance-sheet')).toBeVisible();
    await page.getByRole('button', { name: /trial balance/i }).click();
    await expect(page.getByTestId('accountant-trial-balance')).toBeVisible();
    await expect(page.getByTestId('accountant-balance-sheet')).toBeHidden();

    // Month picker updates numbers.
    await page.getByLabel('Choose month').selectOption('p-oct');
    await expect(page.getByTestId('profit-month')).toContainText('October 2026');
    await expect(page.getByTestId('money-in')).toContainText(/RM\s*2,000\.00/);
    await expect(page.getByTestId('profit-result')).toContainText(/RM\s*1,500\.00/);
  });

  test('mobile 390 and 360: no overflow, numbers visible, dark screenshot', async ({ page }) => {
    await mockApi(page, 'november');
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/reports');
      await expect(page.getByTestId('money-in')).toContainText(/RM\s*4,300\.00/);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOT_DIR}/profit-mobile-${width}.png`, fullPage: true });
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({ path: `${SHOT_DIR}/profit-mobile-390-dark.png`, fullPage: true });
  });

  test('empty state: plain message + Upload statement / Try sample', async ({ page }) => {
    await mockApi(page, 'empty');
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto('/reports');
    await expect(page.getByText(/No money recorded yet/)).toBeVisible();
    await expect(page.getByRole('link', { name: /Upload statement/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Try sample/ })).toBeVisible();
    await page.screenshot({ path: `${SHOT_DIR}/profit-empty-390.png`, fullPage: true });
  });

  test('loss month shows plain red Loss', async ({ page }) => {
    await mockApi(page, 'loss');
    await page.goto('/reports');
    await expect(page.getByTestId('profit-result')).toContainText('Loss');
    await expect(page.getByTestId('profit-result')).toContainText(/RM\s*500\.00/);
  });

  test('load error stays on screen with Try again', async ({ page }) => {
    await mockApi(page, 'error');
    await page.goto('/reports');
    await expect(page.getByRole('alert').filter({ hasText: /could not load/i })).toBeVisible();
    // Inline button in main (the friendly toast also has Try again).
    await expect(page.locator('main').getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
