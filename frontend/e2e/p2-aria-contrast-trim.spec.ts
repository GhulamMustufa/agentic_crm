import { test, expect, type Page } from '@playwright/test';

// P2: aria labels, stronger muted text, shorter landing, print, easy words.
// Screenshots only when P2_SHOTS is set (local proof, not CI noise).
const SHOT_DIR = process.env.P2_SHOTS;

async function shot(page: Page, name: string) {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage: false });
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
}

// Every button a screen reader meets must have a name.
async function expectAllButtonsNamed(page: Page) {
  const unnamed = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => {
        const name = (b.getAttribute('aria-label') || b.textContent || '').trim();
        return name.length === 0;
      })
      .map((b) => b.outerHTML.slice(0, 120)),
  );
  expect(unnamed, `icon-only buttons without a label: ${unnamed.join(' | ')}`).toEqual([]);
}

async function mockSignedIn(page: Page) {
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
    const json = (data: unknown, extra: Record<string, unknown> = {}) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data, ...extra }),
      });
    if (url.includes('/banking/transactions')) {
      return json(
        [
          {
            id: 'tx-1',
            amountCents: '250000',
            transactionDate: '2026-11-05',
            normalizedPayee: 'Ahmad Store',
            rawDescription: 'TRANSFER AHMAD STORE',
            status: 'RECONCILED',
            currency: 'MYR',
          },
          {
            id: 'tx-2',
            amountCents: '-45000',
            transactionDate: '2026-11-06',
            normalizedPayee: 'Office Rent',
            rawDescription: 'RENT NOV',
            status: 'MATCHED',
            currency: 'MYR',
          },
        ],
        { meta: { pagination: { totalCount: 2, page: 1, pageSize: 50, totalPages: 1 } } },
      );
    }
    if (url.includes('/ledger/periods')) {
      return json([{ id: 'p-nov', periodName: 'November 2026', startDate: '2026-11-01' }]);
    }
    if (url.includes('/ledger/reports/profit-and-loss')) {
      return json({
        periodName: 'November 2026',
        baseCurrency: 'MYR',
        revenues: [
          { accountId: 'a1', accountCode: '4010', accountName: 'Sales', amountCents: '430000' },
        ],
        expenses: [
          { accountId: 'a2', accountCode: '5010', accountName: 'Rent', amountCents: '94650' },
        ],
        totalRevenueCents: '430000',
        totalExpenseCents: '94650',
        netIncomeCents: '335350',
      });
    }
    if (url.includes('/ledger/reports/balance-sheet')) {
      return json({
        periodName: 'November 2026',
        baseCurrency: 'MYR',
        assets: [
          { accountId: 'b1', accountCode: '1010', accountName: 'Bank', amountCents: '335350' },
        ],
        liabilities: [],
        equity: [
          {
            accountId: 'b2',
            accountCode: '3010',
            accountName: 'Owner money',
            amountCents: '335350',
          },
        ],
        totalAssetsCents: '335350',
        totalLiabilitiesCents: '0',
        totalEquityCents: '335350',
        isBalanced: true,
      });
    }
    if (url.includes('/ledger/reports/trial-balance')) {
      return json({ rows: [], totalDebitCents: '0', totalCreditCents: '0', isBalanced: true });
    }
    if (url.includes('/organizations')) {
      return json({ id: 'org-1', name: 'Demo Co', baseCurrency: 'MYR' });
    }
    return json([]);
  });
}

test.describe('P2 aria, contrast, trim, print, easy words', () => {
  test('landing: tabs are named, headings/schema/CTA kept, no overflow light+dark', async ({
    page,
  }) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: /bank statement in/i })).toBeVisible();
      await expect(
        page.getByRole('heading', { name: /from statement to sorted books/i }),
      ).toBeVisible();
      await expect(page.getByRole('heading', { name: /how it works/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /start early access/i }).first()).toBeVisible();
      const schema = await page.locator('script[type="application/ld+json"]').first().textContent();
      expect(schema).toContain('SoftwareApplication');
      expect(schema).toContain('FAQPage');
      // Preview switcher is a real tab list for screen readers.
      await expect(page.getByRole('tab', { name: /1\. upload/i })).toBeVisible();
      await expect(page.getByRole('tab', { name: /2\. sort rows/i })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await page.getByRole('tab', { name: /3\. profit report/i }).click();
      await expect(page.getByRole('tab', { name: /3\. profit report/i })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expectAllButtonsNamed(page);
      await expectNoOverflow(page);
      await shot(page, `landing-mobile390-${scheme}`);
      await page.setViewportSize({ width: 360, height: 800 });
      await expectNoOverflow(page);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expectNoOverflow(page);
    await shot(page, 'landing-desktop-light');
  });

  test('muted small text token is stronger in light and dark', async ({ page }) => {
    await page.goto('/');
    const light = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--muted-foreground').trim(),
    );
    expect(light).toMatch(/0\.38|38%/);
    const dark = await page.evaluate(() => {
      document.documentElement.classList.add('dark');
      return getComputedStyle(document.documentElement)
        .getPropertyValue('--muted-foreground')
        .trim();
    });
    expect(dark).toMatch(/0\.8|80%/);
  });

  test('register: one Your name field, password eye, same backend shape', async ({ page }) => {
    let payload: Record<string, unknown> | null = null;
    await page.route('**/api/v1/auth/register', async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            tokens: { accessToken: 'mock', refreshToken: 'mock' },
            user: { id: 'usr-1', email: 'demo@example.com', fullName: 'Demo User' },
          },
        }),
      });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/register');
    await expect(page.getByLabel(/your name/i)).toBeVisible();
    await expect(page.locator('#firstName')).toHaveCount(0);
    await expect(page.locator('#lastName')).toHaveCount(0);
    const eye = page.getByRole('button', { name: /show password/i });
    await expect(eye).toBeVisible();
    const box = await eye.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await page.getByLabel(/your name/i).fill('  Demo   User  ');
    await page.locator('#email').fill('demo@example.com');
    await page.locator('#password').fill('Password123!');
    await expect(page.locator('#password')).toHaveAttribute('type', 'password');
    await eye.click();
    await expect(page.locator('#password')).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: /hide password/i })).toBeVisible();
    await expectAllButtonsNamed(page);
    await expectNoOverflow(page);
    await shot(page, 'register-mobile390-light');
    await page.getByRole('button', { name: /^sign up$/i }).click();
    await expect(page).toHaveURL(/\/setup/);
    expect(payload).toMatchObject({ fullName: 'Demo User', email: 'demo@example.com' });
  });

  test('all rows: easy words, named search and sort, mobile list, no overflow', async ({
    page,
  }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/transactions');
    await expect(page.getByRole('heading', { name: /^all rows$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /download csv/i })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /^name/i })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /money in/i })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /money out/i })).toBeVisible();
    await expect(page.getByLabel(/search rows/i)).toBeVisible();
    await expect(page.getByText('Ahmad Store').first()).toBeVisible();
    await expectAllButtonsNamed(page);
    await shot(page, 'all-rows-desktop-light');

    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/transactions');
      await expect(page.locator('text=Ahmad Store >> visible=true').first()).toBeVisible();
      await expectNoOverflow(page);
      await shot(page, `all-rows-mobile390-${scheme}`);
      await page.setViewportSize({ width: 360, height: 800 });
      await expectNoOverflow(page);
    }
  });

  test('profit report: Download CSV + Print, print view hides app chrome', async ({ page }) => {
    await mockSignedIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: /profit report/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /download csv/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /print \/ pdf/i })).toBeVisible();
    await expectAllButtonsNamed(page);
    await shot(page, 'profit-desktop-light');
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByRole('button', { name: /print \/ pdf/i })).toBeHidden();
    await expect(page.getByRole('heading', { name: /profit report/i })).toBeVisible();
    const sidebarVisible = await page.evaluate(() => {
      const aside = document.querySelector('aside');
      return aside ? getComputedStyle(aside).display !== 'none' : false;
    });
    expect(sidebarVisible, 'sidebar must not print').toBe(false);
    await shot(page, 'profit-print');
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/reports');
    await expectNoOverflow(page);
    await shot(page, 'profit-mobile390-light');
  });

  test('discovery page: short answer and CTA kept, no overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/bank-statement-to-profit-report');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText(/short answer/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /start early access/i }).first()).toBeVisible();
    await expectAllButtonsNamed(page);
    await expectNoOverflow(page);
    await shot(page, 'discovery-mobile390-light');
  });
});
