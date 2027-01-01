import { test, expect } from '@playwright/test';

/**
 * Phase 2 Job Center gold case: heavy file (1,275 pages) working,
 * clear-all waiting, one done, one failed. Mock server truth only.
 */
const now = Date.now();
const JOBS = [
  {
    id: 'job-heavy',
    kind: 'statement',
    title: 'Reading maybank-1275-pages.pdf',
    status: 'working',
    percent: 25,
    detail: 'Page 325 of 1,275 · 3,400 rows found so far',
    canCancel: true,
    canRetry: false,
    createdAt: now - 120000,
    startedAt: now - 60000,
  },
  {
    id: 'job-clear',
    kind: 'clear',
    title: 'Deleting all company data',
    status: 'waiting',
    percent: null,
    canCancel: true,
    canRetry: false,
    createdAt: now - 30000,
  },
  {
    id: 'job-done',
    kind: 'statement',
    title: 'Reading april.pdf',
    status: 'done',
    percent: 100,
    resultText: '13,781 rows sorted. 12 need your OK.',
    canCancel: false,
    canRetry: false,
    createdAt: now - 3600000,
    finishedAt: now - 60000,
  },
  {
    // Round 4: waiting + cancelled maps to Stopped, not running:
    // no Cancel, no Retry, true words instead of a generic error.
    id: 'job-stopped',
    kind: 'statement',
    title: 'Reading june.pdf',
    status: 'stopped',
    percent: null,
    detail: 'Stopped before it starts — it will not run.',
    errorText: 'Stopped before it starts — it will not run.',
    canCancel: false,
    canRetry: false,
    createdAt: now - 90000,
  },
  {
    id: 'job-failed',
    kind: 'statement',
    title: 'Reading broken.pdf',
    status: 'failed',
    percent: null,
    errorText: 'Something went wrong on our side. Your data is safe. Try again.',
    canCancel: false,
    canRetry: true,
    createdAt: now - 7200000,
    finishedAt: now - 7000000,
  },
];

async function setup(page: import('@playwright/test').Page) {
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
  await page.route('**/api/v1/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    });
  });
  await page.route('**/api/v1/jobs', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { jobs: JOBS } }),
    });
  });
}

for (const width of [1280, 390, 360]) {
  test(`job center bell + panel at ${width}px, no overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await setup(page);
    await page.goto('/banking');
    const bell = page.getByRole('button', { name: /Background jobs/ });
    await expect(bell).toBeVisible();
    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Background jobs' });
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Working', { exact: true })).toBeVisible();
    await expect(panel.getByText('25%')).toBeVisible();
    await expect(panel.getByText(/Page 325 of 1,275/)).toBeVisible();
    await expect(panel.getByText('Waiting', { exact: true })).toBeVisible();
    await expect(panel.getByText('Done', { exact: true })).toBeVisible();
    await expect(panel.getByText(/13,781 rows sorted/)).toBeVisible();
    await expect(panel.getByText('Failed', { exact: true })).toBeVisible();
    await expect(panel.getByText('Stopped', { exact: true })).toBeVisible();
    await expect(panel.getByText(/Stopped before it starts — it will not run/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Cancel' })).toHaveCount(2);
    await expect(panel.getByRole('button', { name: 'Retry' })).toHaveCount(1);
    await expect(panel.getByRole('button', { name: 'View result' })).toHaveCount(1);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/job-center-${width}.png` });
  });
}
