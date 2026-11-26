import { test, expect } from '@playwright/test';
import { createFixtureWebsiteUrl, createUniqueUser } from './fixtures/testData.js';
import { addWebsiteViaUi, registerThroughUi, upgradeToProViaUi } from './helpers/authHelpers.js';

test.describe('Audit Execution & Report E2E', () => {
  test('triggers a manual audit, processes queued/running -> completed via fixture worker, renders full report, and persists across reload', async ({
    page,
  }) => {
    const user = createUniqueUser('audits');
    const siteUrl = createFixtureWebsiteUrl('audit-site');

    await registerThroughUi(page, user);
    await upgradeToProViaUi(page);
    await addWebsiteViaUi(page, { name: 'Audit Showcase', url: siteUrl });

    // Trigger manual audit from Websites table
    await page.getByRole('button', { name: 'Run Audit' }).click();
    await expect(page.getByText(/Manual audit queued for "Audit Showcase"/i)).toBeVisible();

    // Wait for auto-polling Websites table to expose completed Report link
    const reportLink = page.getByRole('link', { name: 'Report', exact: true });
    await expect(reportLink).toBeVisible({ timeout: 20_000 });
    await reportLink.click();

    await expect(page).toHaveURL(/\/audits\/[0-9a-f]{24}$/);
    await expect(page.getByRole('heading', { name: 'Audit Showcase' })).toBeVisible();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();

    // Verify Overall, SEO, Accessibility, and Performance score sections render
    await expect(page.getByText('Overall Score', { exact: true })).toBeVisible();
    await expect(page.getByText('45% of overall score')).toBeVisible();
    await expect(page.getByText('30% of overall score')).toBeVisible();
    await expect(page.getByText('25% of overall score')).toBeVisible();

    // Verify findings, affected URLs, and crawled Page-Level Results render
    await expect(page.getByRole('heading', { name: 'Findings by Severity' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Page-Level Results' })).toBeVisible();
    await expect(page.getByText(siteUrl.replace(/\/$/, '')).first()).toBeVisible();

    // Reload report and confirm persisted data
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Audit Showcase' })).toBeVisible();
    await expect(page.getByText('Overall Score', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Page-Level Results' })).toBeVisible();
  });
});
