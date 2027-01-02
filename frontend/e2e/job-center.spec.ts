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
    // Waiting + cancelled maps to Stopped, not running: no Cancel,
    // Retry works (retest), true words instead of a generic error.
    id: 'job-stopped',
    kind: 'statement',
    title: 'Reading june.pdf',
    status: 'stopped',
    percent: null,
    detail: 'Stopped before it starts — it will not run.',
    errorText: 'Stopped before it starts — it will not run.',
    canCancel: false,
    canRetry: true,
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
    await expect(panel.getByRole('button', { name: 'Retry' })).toHaveCount(2);
    await expect(panel.getByRole('button', { name: 'View result' })).toHaveCount(1);
    // Non-blocking panel (retest): Escape closes, reopen, then a
    // tap outside the panel closes it and lands on the page.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await bell.click();
    await expect(panel).toBeVisible();
    await page.mouse.click(5, 780);
    await expect(panel).toBeHidden();
    await bell.click();
    await expect(panel).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/job-center-${width}.png` });
  });
}

test('panel focus moves in on open and returns to bell on Escape (round 2 LOW)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setup(page);
  await page.goto('/banking');
  const bell = page.getByRole('button', { name: /Background jobs/ });
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Background jobs' });
  await expect(panel).toBeVisible();
  await expect(panel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();
});

test('bell polling recovers after 3 failed fetches, never dies (round 2)', async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 390, height: 800 });
  await setup(page);
  let calls = 0;
  await page.route('**/api/v1/jobs', async (route) => {
    calls += 1;
    if (calls <= 3) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { jobs: JOBS } }),
    });
  });
  await page.goto('/banking');
  const bell = page.getByRole('button', { name: /Background jobs/ });
  await expect(bell).toBeVisible();
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Background jobs' });
  await expect(panel.getByText('Working', { exact: true })).toBeVisible({ timeout: 30000 });
  expect(calls).toBeGreaterThanOrEqual(4);
});

test('banking failure toast shows once even when bell missed it (round 2)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setup(page);
  // Bell never sees a running->failed change (empty list): the
  // banking card itself must still toast the failure, once.
  await page.route('**/api/v1/jobs', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { jobs: [] } }),
    });
  });
  await page.route('**/banking/statements/presigned-url', (route) =>
    route.fulfill({
      json: { data: { url: 'http://localhost:3099/test-upload', objectKey: 'sample-key' } },
    }),
  );
  await page.route('**/test-upload', (route) => route.fulfill({ status: 200 }));
  await page.route('**/banking/statements/queue-upload', (route) =>
    route.fulfill({ json: { data: { jobId: 'sample-job', status: 'QUEUED' } } }),
  );
  await page.route('**/banking/statements/jobs/sample-job', (route) =>
    route.fulfill({
      json: {
        data: {
          state: 'failed',
          failedReason:
            'This statement was already uploaded and needs a bank account assigned. Check Statement History.',
        },
      },
    }),
  );
  await page.goto('/banking');
  await page.getByRole('heading', { name: /click or drag bank statements/i }).waitFor();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'needs-account.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Date,Description,Amount\n2026-11-08,Studio rent,-650.00'),
  });
  // Actionable failure: Failed card, never calm already-uploaded.
  await expect(page.getByText('Failed', { exact: true }).first()).toBeVisible();
  const failureToasts = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: /needs a bank account/i });
  await expect(failureToasts).toHaveCount(1);
});

test('needs-account job is Failed with Open it and no Retry (round 3 B1)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setup(page);
  await page.route('**/api/v1/jobs', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          jobs: [
            {
              id: 'job-needs-account',
              kind: 'statement',
              title: 'Reading unassigned.csv',
              status: 'failed',
              percent: null,
              errorText:
                'This statement needs a bank account, and no rows were added. Delete the Needs Review copy in Statement History, choose the bank account on the upload screen, then upload it again.',
              canCancel: false,
              canRetry: false,
              createdAt: now - 60000,
              finishedAt: now - 30000,
            },
          ],
        },
      }),
    });
  });
  await page.goto('/banking');
  const bell = page.getByRole('button', { name: /Background jobs/ });
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Background jobs' });
  await expect(panel.getByText('Failed', { exact: true })).toBeVisible();
  await expect(panel.getByText(/no rows were added/i)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open it' })).toHaveCount(1);
  await expect(panel.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
