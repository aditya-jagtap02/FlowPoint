import { test, expect } from '@playwright/test';
import { createUniqueUser } from './fixtures/testData.js';
import { registerThroughUi } from './helpers/authHelpers.js';

test.describe('Subscription & Mock Billing E2E', () => {
  test('starts new user on Free plan, handles simulated failure, upgrades to Pro via mock billing, and persists across reload', async ({
    page,
  }) => {
    const user = createUniqueUser('billing');
    await registerThroughUi(page, user);

    await page.goto('/billing');
    await expect(page.getByRole('heading', { name: 'Subscription & Billing' })).toBeVisible();

    // Free plan limits & details visible
    await expect(page.getByText('Free', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('0 active / 1')).toBeVisible();
    await expect(page.getByText(/AI: Disabled/i)).toBeVisible();

    // Simulate failed mock payment keeps user on Free plan
    await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
    await expect(page.getByRole('heading', { name: /Mock Test Checkout — Pro Plan/i })).toBeVisible();
    await page.getByRole('button', { name: 'Simulate Payment Failure' }).click();
    await expect(page.getByRole('alert')).toContainText(/Payment failed:/i);
    await expect(page.getByRole('button', { name: 'Upgrade to Pro' })).toBeVisible();

    // Complete successful mock payment upgrade to Pro
    await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
    await page.getByRole('button', { name: 'Complete Test Payment (Success)' }).click();
    await expect(page.getByRole('status')).toContainText(/Test payment succeeded\. Pro access is active/i);
    await expect(page.getByText('0 active / 10')).toBeVisible();
    await expect(page.getByText(/AI: Enabled/i)).toBeVisible();

    // Reload verifies persisted Pro subscription and payment history
    await page.reload();
    await expect(page.getByText('0 active / 10')).toBeVisible();
    await expect(page.getByText(/AI: Enabled/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payment History' })).toBeVisible();
  });
});
