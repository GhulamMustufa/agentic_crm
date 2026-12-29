import { test, expect } from '@playwright/test';

test('guest demo works with sample data and no login', async ({ page }) => {
  await page.goto('/demo');

  await expect(page.getByRole('heading', { name: 'Try the sample demo' })).toBeVisible();
  await expect(page.getByText('Sample data only')).toBeVisible();
  await expect(page.getByText('No login needed')).toBeVisible();
  await expect(page.getByText('Nothing is final until you say yes.')).toBeVisible();
  await expect(page.getByText('Waiting for your OK').first()).toBeVisible();

  await page.getByRole('button', { name: 'Approve Sample client payment', exact: true }).click();
  await expect(page.getByText('Approved by you')).toBeVisible();
  await expect(page.getByText('US$1,250.00').first()).toBeVisible();

  await page.getByRole('button', { name: 'Reject Sample office rent' }).click();
  await expect(page.getByText('Rejected by you')).toBeVisible();

  await page.getByRole('button', { name: 'Undo decision for Sample office rent' }).click();
  await expect(page.getByText('Rejected by you')).toHaveCount(0);
});

test('homepage links to the demo and drops unproven claims', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('link', { name: /Try sample demo/ })).toHaveAttribute(
    'href',
    '/demo',
  );
  await expect(page.getByText('MOST POPULAR')).toHaveCount(0);
  await expect(page.getByText(/mathematically guaranteed/i)).toHaveCount(0);
});

for (const width of [360, 390]) {
  test(`guest demo has no side overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/demo');
    await expect(page.getByRole('heading', { name: 'Try the sample demo' })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
}
