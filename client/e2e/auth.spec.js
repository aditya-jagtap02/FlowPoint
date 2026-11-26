import { test, expect } from '@playwright/test';
import { createUniqueUser } from './fixtures/testData.js';
import { loginThroughUi, logoutThroughUi, registerThroughUi } from './helpers/authHelpers.js';

test.describe('Authentication & Protected Route E2E', () => {
  test('validates registration errors, registers, preserves session on reload, enforces protection, logs out, and logs back in', async ({
    page,
    browser,
  }) => {
    const user = createUniqueUser('auth');

    // Verify unauthenticated context cannot access protected pages
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto('/websites');
    await expect(guestPage).toHaveURL(/\/login$/);
    await guestPage.goto('/billing');
    await expect(guestPage).toHaveURL(/\/login$/);
    await guestContext.close();

    // Invalid registration submission displays accessible validation alert
    await page.goto('/register');
    await page.getByLabel('Full Name').fill('A');
    await page.getByLabel('Email').fill('bad-email');
    await page.getByLabel('Password', { exact: true }).fill('weak');
    await page.getByLabel('Confirm Password').fill('mismatch');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toContainText(/Name must be at least 2 characters/i);

    // Valid registration navigates into authenticated workspace
    await registerThroughUi(page, user);
    await expect(page.getByText(user.name)).toBeVisible();

    // Reloading browser restores authenticated session via HttpOnly refresh cookie
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText(user.name)).toBeVisible();

    // Logout clears session and revokes protected access
    await logoutThroughUi(page);
    await page.goto('/websites');
    await expect(page).toHaveURL(/\/login$/);

    // Invalid login credentials surface error cleanly
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill('WrongPassword999!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText(/Invalid email or password/i);

    // Valid login succeeds
    await loginThroughUi(page, user);
    await expect(page.getByText(user.name)).toBeVisible();
  });
});
