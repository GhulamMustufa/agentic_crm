import { test, expect, type Page } from '@playwright/test';

const SHOT_DIR = process.env.PR35_SHOTS || '';

async function mockAuth(page: Page) {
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
}

async function mockSettings(page: Page) {
  await mockAuth(page);
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    const json = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data }),
      });
    if (url.includes('/settings'))
      return json({
        allowAiAutoPosting: true,
        autoPostMinConfidence: 0.95,
        maxAutoPostAmountCents: 500000,
        requireReceiptAboveCents: 7500,
      });
    if (url.includes('/members'))
      return json([
        {
          id: 'm1',
          userId: 'usr-1',
          roleCode: 'OWNER',
          status: 'ACTIVE',
          createdAt: '2026-12-01',
          user: { id: 'usr-1', email: 'demo@example.com', fullName: 'Demo Owner' },
        },
        {
          id: 'm2',
          userId: 'usr-2',
          roleCode: 'BOOKKEEPER',
          status: 'ACTIVE',
          createdAt: '2026-12-02',
          user: { id: 'usr-2', email: 'books@example.com', fullName: 'Books Person' },
        },
      ]);
    if (url.includes('/invitations')) return json([]);
    if (url.includes('/ledger/periods'))
      return json([
        {
          id: 'p1',
          fiscalYearId: 'fy1',
          periodNumber: 12,
          periodName: 'December 2026',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          status: 'OPEN',
        },
      ]);
    if (url.includes('/organizations'))
      return json({
        id: 'org-1',
        slug: 'demo-co',
        legalName: 'Demo Co Sdn Bhd',
        baseCurrency: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        roleCode: 'OWNER',
      });
    return json([]);
  });
}

function invoice(i: number) {
  return {
    id: `inv-${i}`,
    invoiceNumber: `INV-${1000 + i}`,
    invoiceType: 'INVOICE',
    counterparty: { legalName: `Customer ${i}` },
    issueDate: '2026-12-01',
    dueDate: '2027-01-15',
    totalCents: String(10000 + i * 100),
    amountDueCents: '0',
    currency: 'MYR',
    status: i % 2 === 0 ? 'PAID' : 'POSTED',
  };
}

async function mockInvoices(page: Page, count: number) {
  await mockAuth(page);
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    const json = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data }),
      });
    if (url.includes('/invoices'))
      return json(Array.from({ length: count }, (_, i) => invoice(i + 1)));
    if (url.includes('/ledger/accounts'))
      return json([{ id: 'acc-1', accountCode: '4010', name: 'Sales', classification: 'REVENUE' }]);
    if (url.includes('/banking/transactions')) return json({ items: [] });
    return json([]);
  });
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe('P1 shared parts: Settings + Invoices simple', () => {
  test('settings: 4 easy tabs, one open, easy roles, accountant hidden, Saved near save', async ({
    page,
  }) => {
    await mockSettings(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: /^settings$/i })).toBeVisible();

    for (const name of [/^company$/i, /^people/i, /^my account$/i, /^safety$/i]) {
      const tab = page.getByRole('tab', { name });
      await expect(tab).toBeVisible();
      const box = await tab.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    // One open: Company first, People content hidden.
    await expect(page.getByLabel(/company name/i)).toBeVisible();
    await expect(page.getByText('Demo Owner').filter({ visible: true })).toHaveCount(0);
    // Accountant hard words collapsed.
    await expect(page.getByText(/Accrual-Basis/i)).toBeHidden();
    await page
      .getByText(/for your accountant/i)
      .first()
      .click();
    await expect(page.getByText(/Accrual-Basis/i)).toBeVisible();

    // Save -> Saved ✓ stays near the button.
    await page.getByRole('button', { name: /save company/i }).click();
    await expect(page.getByText(/saved ✓/i)).toBeVisible();

    await page.getByRole('tab', { name: /^people/i }).click();
    await expect(page.getByText('Demo Owner').filter({ visible: true }).first()).toBeVisible();
    await expect(
      page
        .getByText(/can do everything/i)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await expect(
      page
        .getByText(/adds invoices and bills/i)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await expect(page.getByLabel(/company name/i)).toBeHidden();

    await page.getByRole('tab', { name: /^safety$/i }).click();
    await expect(page.getByText(/record automatically/i).first()).toBeVisible();
    await expect(page.getByText(/fiscal months|accounting fiscal/i)).toBeHidden();

    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoOverflow(page);
    if (SHOT_DIR)
      await page.screenshot({ path: `${SHOT_DIR}/settings-mobile-390.png`, fullPage: true });
  });

  test('invoices empty: one Create invoice button only', async ({ page }) => {
    await mockInvoices(page, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/invoices');
    await expect(page.getByText(/no invoices yet/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /create invoice/i })).toHaveCount(1);
    await expectNoOverflow(page);
  });

  test('invoices list: name, money, paid/not paid, show 10 then See more', async ({ page }) => {
    await mockInvoices(page, 15);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/invoices');
    await expect(page.getByText('Customer 1').filter({ visible: true }).first()).toBeVisible();
    await expect(
      page
        .getByText(/^paid$/i)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await expect(
      page
        .getByText(/^not paid$/i)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await expect(page.getByText('Customer 11')).toHaveCount(0);
    const chip = page.getByRole('button', { name: /^all/i }).first();
    const box = await chip.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: /see more/i }).click();
    await expect(page.getByText('Customer 15').filter({ visible: true }).first()).toBeVisible();
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoOverflow(page);
    if (SHOT_DIR)
      await page.screenshot({ path: `${SHOT_DIR}/invoices-mobile-390.png`, fullPage: true });
  });

  test('invoices create: 4 fields first, More shows the rest', async ({ page }) => {
    await mockInvoices(page, 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/invoices');
    await page
      .getByRole('button', { name: /create invoice/i })
      .first()
      .click();
    await expect(page.locator('#counterpartyInput')).toBeVisible();
    await expect(page.locator('#dueDate')).toBeVisible();
    await expect(page.getByPlaceholder(/consulting services/i)).toBeVisible();
    await expect(page.locator('#invoiceNumber')).toBeHidden();
    await expect(page.locator('#issueDate')).toBeHidden();
    await expect(page.locator('#formCurrency')).toBeHidden();
    await page.getByRole('button', { name: /more options/i }).click();
    await expect(page.locator('#invoiceNumber')).toBeVisible();
    await expect(page.locator('#formCurrency')).toBeVisible();
    await expectNoOverflow(page);
    if (SHOT_DIR)
      await page.screenshot({ path: `${SHOT_DIR}/invoices-create-mobile-390.png`, fullPage: true });
  });

  test('desktop screenshots + no overflow', async ({ page }) => {
    await mockInvoices(page, 12);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/invoices');
    await expect(page.getByText('Customer 1').filter({ visible: true }).first()).toBeVisible();
    await expectNoOverflow(page);
    if (SHOT_DIR)
      await page.screenshot({ path: `${SHOT_DIR}/invoices-desktop.png`, fullPage: true });
  });
});

test('invoices cancel: shared confirm box, Escape keeps invoice', async ({ page }) => {
  await mockInvoices(page, 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/invoices');
  await page
    .getByRole('button', { name: /^cancel$/i })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: /cancel invoice/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /yes, cancel invoice/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: /cancel invoice/i })).toBeHidden();
});
