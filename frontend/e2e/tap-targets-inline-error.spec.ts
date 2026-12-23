import { test, expect, type Locator } from '@playwright/test';

async function expectTapSize(locator: Locator, minHeight = 44, minWidth = 44) {
  const box = await locator.boundingBox();
  expect(box, 'element should have a bounding box').not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(minHeight);
  expect(box!.width).toBeGreaterThanOrEqual(minWidth);
}

test.describe('Tap size 44px + inline errors that stay', () => {
  test('login: wrong password shows an inline error that stays, button is 48px', async ({
    page,
  }) => {
    await page.route('**/api/v1/auth/login', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Invalid credentials' }),
      });
    });

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: /welcome back/i })).toBeVisible();

    const signIn = page.getByRole('button', { name: /^sign in$/i });
    await expectTapSize(signIn, 48);
    await expectTapSize(page.locator('#email'), 44, 44);
    await expectTapSize(page.locator('#password'), 44, 44);

    await page.locator('#email').fill('demo@example.com');
    await page.locator('#password').fill('wrong-password');
    await signIn.click();

    const alert = page.getByRole('alert').filter({ hasText: /email or password is wrong/i });
    await expect(alert).toBeVisible();
    // Still on screen after a toast would have disappeared.
    await page.waitForTimeout(1500);
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('register: email already used shows an inline error, button is 48px', async ({ page }) => {
    await page.route('**/api/v1/auth/register', async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'User with this email already exists' }),
      });
    });

    await page.goto('/register');
    await expect(page.getByRole('heading', { name: /create an account/i })).toBeVisible();

    const signUp = page.getByRole('button', { name: /^sign up$/i });
    await expectTapSize(signUp, 48);

    await page.locator('#firstName').fill('Demo');
    await page.locator('#lastName').fill('User');
    await page.locator('#email').fill('demo@example.com');
    await page.locator('#password').fill('Password123!');
    await signUp.click();

    const alert = page.getByRole('alert').filter({ hasText: /already has an account/i });
    await expect(alert).toBeVisible();
  });

  test('landing: main buttons, nav and preview chips are at least 44px', async ({ page }) => {
    await page.route('**/public/settings', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: {} }),
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    await expectTapSize(page.getByRole('button', { name: /start early access/i }).first(), 48);
    await expectTapSize(page.getByRole('button', { name: /try a sample statement/i }).first(), 48);
    // Icon-only menu button: 44x44 and labelled for screen readers.
    await expectTapSize(page.getByRole('button', { name: /toggle navigation menu/i }));
    await expectTapSize(page.getByRole('button', { name: /toggle theme/i }).first());

    // Preview tab chips.
    for (const name of [/1\. upload/i, /2\. sort rows/i, /3\. profit report/i]) {
      await expectTapSize(page.getByRole('button', { name }).first());
    }
  });
});
