import { expect } from '@playwright/test';

export const registerThroughUi = async (page, user) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Create your FlowPilot account' })).toBeVisible();

  await page.getByLabel('Full Name').fill(user.name);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByLabel('Confirm Password').fill(user.password);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
};

export const loginThroughUi = async (page, user) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to FlowPilot' })).toBeVisible();

  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
};

export const logoutThroughUi = async (page) => {
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to FlowPilot' })).toBeVisible();
};

export const upgradeToProViaUi = async (page) => {
  await page.goto('/billing');
  await expect(page.getByRole('heading', { name: 'Subscription & Billing' })).toBeVisible();

  await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'FlowPilot Checkout' })).toBeVisible();

  await dialog.getByRole('tab', { name: /UPI/i }).click();
  await dialog.getByLabel(/UPI ID/i).fill('demo@upi');
  await dialog.getByRole('button', { name: /Verify & Continue/i }).click();
  await dialog.getByRole('button', { name: /Pay ₹1,999/i }).click();

  await expect(dialog.getByRole('heading', { name: 'Payment Successful' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status')).toContainText(/Simulated payment succeeded\. Pro access is active/i);
};

export const addWebsiteViaUi = async (page, { name, url }) => {
  if (!page.url().endsWith('/websites')) {
    await page.goto('/websites');
  }
  const addWebsiteBtn = page.getByRole('button', { name: 'Add Website' }).first();
  await expect(addWebsiteBtn).toBeEnabled({ timeout: 15_000 });
  await addWebsiteBtn.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Website Name').fill(name);
  await dialog.getByLabel('Website URL').fill(url);
  await dialog.getByRole('button', { name: 'Add Website' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name, exact: true }).first()).toBeVisible();
};
