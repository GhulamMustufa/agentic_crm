import { test, expect } from '@playwright/test';

test('every homepage anchor link points to a section that exists', async ({ page }) => {
  await page.goto('/');
  const anchors = await page.$$eval('a[href^="#"]', (els) =>
    els.map((e) => e.getAttribute('href') as string),
  );
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of new Set(anchors)) {
    const exists = await page.evaluate((id) => !!document.getElementById(id), anchor.slice(1));
    expect(exists, `anchor ${anchor} target missing`).toBe(true);
  }
});
