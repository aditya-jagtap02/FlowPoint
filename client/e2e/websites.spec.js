import { test, expect } from '@playwright/test';
import { createFixtureWebsiteUrl, createUniqueUser } from './fixtures/testData.js';
import { addWebsiteViaUi, registerThroughUi } from './helpers/authHelpers.js';

test.describe('Website Management, SSRF & Plan Quota E2E', () => {
  test('enforces invalid/SSRF URL rejection, CRUD, Free quota enforcement, pause/resume, and delete cleanup', async ({
    page,
  }) => {
    const user = createUniqueUser('websites');
    const primaryUrl = createFixtureWebsiteUrl('primary');
    const updatedUrl = createFixtureWebsiteUrl('primary-updated', '/docs/');

    await registerThroughUi(page, user);
    await page.goto('/websites');
    await expect(page.getByRole('heading', { name: 'Websites' })).toBeVisible();
    await expect(page.getByText('No websites added yet')).toBeVisible();

    // Reject invalid URL scheme and SSRF internal metadata/loopback targets
    await page.getByRole('button', { name: 'Add Website' }).first().click();
    const addDialog = page.getByRole('dialog');

    await addDialog.getByLabel('Website Name').fill('Blocked Loopback');
    await addDialog.getByLabel('Website URL').fill('http://127.0.0.1/secret');
    await addDialog.getByRole('button', { name: 'Add Website' }).click();
    await expect(addDialog.locator('form')).toContainText(/blocked|private|loopback|reserved/i);

    await addDialog.getByLabel('Website URL').fill('http://127.0.0.1:5005/secret');
    await addDialog.getByRole('button', { name: 'Add Website' }).click();
    await expect(addDialog.locator('form')).toContainText(/Port "5005" is not permitted/i);

    await addDialog.getByLabel('Website URL').fill('http://169.254.169.254/latest/meta-data/');
    await addDialog.getByRole('button', { name: 'Add Website' }).click();
    await expect(addDialog.locator('form')).toContainText(
      /not permitted|blocked|private|link-local|metadata|reserved/i
    );

    await addDialog.getByRole('button', { name: 'Cancel' }).click();

    // Create valid website
    await addWebsiteViaUi(page, { name: 'Primary Monitor', url: primaryUrl });

    // Free plan 1/1 quota limit reached disables adding additional websites with clear billing link
    await expect(
      page.getByText(/Website quota reached for the Free plan \(1\/1 used/i)
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Website' }).first()).toBeDisabled();

    // Edit website name and URL, then reload to confirm persistence
    await page.getByRole('button', { name: 'More actions for Primary Monitor' }).click();
    await page.getByRole('button', { name: 'Edit website' }).click();
    const editDialog = page.getByRole('dialog');
    await editDialog.getByLabel('Website Name').fill('Primary Monitor Edited');
    await editDialog.getByLabel('Website URL').fill(updatedUrl);
    await editDialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editDialog).toBeHidden();

    await page.reload();
    await expect(page.getByText('Primary Monitor Edited')).toBeVisible();

    // Pause website
    await page.getByRole('button', { name: 'More actions for Primary Monitor Edited' }).click();
    await page.getByRole('button', { name: 'Pause website' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Pause Website' }).click();
    await expect(page.getByText(/Paused monitoring for "Primary Monitor Edited"/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: 'Run Audit' })).toBeDisabled();

    // Resume website
    await page.getByRole('button', { name: 'More actions for Primary Monitor Edited' }).click();
    await page.getByRole('button', { name: 'Resume website' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Resume Website' }).click();
    await expect(page.getByText(/Resumed monitoring for "Primary Monitor Edited"/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: 'Run Audit' })).toBeEnabled();

    // Delete website and verify removal
    await page.getByRole('button', { name: 'More actions for Primary Monitor Edited' }).click();
    await page.getByRole('button', { name: 'Delete website' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Website' }).click();
    await expect(page.getByText('No websites added yet')).toBeVisible();
  });
});
