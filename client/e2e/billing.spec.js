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

    // Simulate failed mock payment keeps user on Free plan and supports retry inside checkout modal
    await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'FlowPilot Checkout' })).toBeVisible();
    await expect(dialog.getByText('₹1,999').first()).toBeVisible();

    await dialog.getByRole('tab', { name: /UPI/i }).click();
    await dialog.getByLabel(/UPI ID/i).fill('fail@upi');
    await dialog.getByRole('button', { name: /Verify & Continue/i }).click();
    await dialog.getByRole('button', { name: /Pay ₹1,999/i }).click();

    await expect(dialog.getByRole('heading', { name: 'Simulated Payment Unsuccessful' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Upgrade to Pro' })).toBeVisible();

    // Complete successful mock payment upgrade to Pro via Card tab
    await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Cardholder Name').fill('Billing E2E User');
    await dialog.getByLabel('Card Number').fill('4111111111111111');
    await dialog.getByLabel('Expiry Date (MM/YY)').fill('1229');
    await dialog.getByLabel('CVV').fill('123');
    await dialog.getByRole('button', { name: /Pay ₹1,999/i }).click();

    await expect(dialog.getByRole('heading', { name: 'Payment Successful' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('status')).toContainText(/Simulated payment succeeded\. Pro access is active/i);
    await expect(page.getByText('0 active / 10')).toBeVisible();
    await expect(page.getByText(/AI: Enabled/i)).toBeVisible();

    // Reload verifies persisted Pro subscription and payment history
    await page.reload();
    await expect(page.getByText('0 active / 10')).toBeVisible();
    await expect(page.getByText(/AI: Enabled/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payment History' })).toBeVisible();
  });
});
