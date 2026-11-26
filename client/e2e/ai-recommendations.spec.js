import { test, expect } from '@playwright/test';
import { createFixtureWebsiteUrl, createUniqueUser } from './fixtures/testData.js';
import { addWebsiteViaUi, registerThroughUi, upgradeToProViaUi } from './helpers/authHelpers.js';

test.describe('AI Recommendations E2E (Mock Provider)', () => {
  test('shows upgrade prompt on Free plan, unlocks after Pro upgrade, handles failure + retry, generates/caches AI guidance, and filters affected pages', async ({
    page,
  }) => {
    const user = createUniqueUser('ai');
    const siteUrl = createFixtureWebsiteUrl('ai-site');

    await registerThroughUi(page, user);
    await addWebsiteViaUi(page, { name: 'AI Candidate', url: siteUrl });

    // Free user can still run up to 2 manual audits/day
    await page.getByRole('button', { name: 'Run Audit' }).click();
    const reportLink = page.getByRole('link', { name: 'Report', exact: true });
    await expect(reportLink).toBeVisible({ timeout: 20_000 });
    await reportLink.click();

    await expect(page).toHaveURL(/\/audits\/[0-9a-f]{24}$/);
    const reportUrl = page.url();

    // 1. Free user sees Pro & Business Feature upgrade prompt linking to /billing
    await expect(page.getByRole('heading', { name: 'AI Insights' })).toBeVisible();
    await expect(page.getByText('Pro & Business Feature')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Upgrade Plan' })).toHaveAttribute('href', '/billing');

    // 2. Upgrade user to Pro via Mock Checkout and return to completed audit report
    await upgradeToProViaUi(page);
    await page.goto(reportUrl);

    await expect(page.getByRole('button', { name: 'Generate Recommendations' }).first()).toBeVisible();

    // 3. Simulate one safe transient 503 failure, verify visible error + Retry Generation recovery
    await page.route('**/api/audits/*/recommendations', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            message: 'Simulated temporary AI outage during E2E test.',
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Generate Recommendations' }).first().click();
    await expect(page.getByRole('alert')).toContainText(/Simulated temporary AI outage/i);
    await expect(page.getByRole('button', { name: 'Retry Generation' })).toBeVisible();

    // Unroute fault injection so Retry hits real Express + MockAiProvider
    await page.unroute('**/api/audits/*/recommendations');

    await page.getByRole('button', { name: 'Retry Generation' }).click();

    // 4. Verify recommendations, priority pills, guidance accordion, and affected-page navigation
    await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Regenerate' })).toBeVisible();
    await expect(page.getByText(/High Priority|Medium Priority|Low Priority/).first()).toBeVisible();

    const firstGuidanceToggle = page
      .getByRole('button', { name: /Implementation Guidance/i })
      .first();
    await expect(firstGuidanceToggle).toHaveAttribute('aria-expanded', 'false');
    await firstGuidanceToggle.click();
    await expect(firstGuidanceToggle).toHaveAttribute('aria-expanded', 'true');

    // Click an affected page pill and confirm Page-Level Results URL input updates cleanly
    const affectedPageBtn = page
      .getByRole('button', { name: new RegExp('^' + siteUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/$/, '')) })
      .first();
    const clickedUrl = await affectedPageBtn.textContent();
    await affectedPageBtn.click();
    await expect(page.getByPlaceholder(/Filter by page URL/i)).toHaveValue(clickedUrl.trim());

    // 5. Reload and verify cached recommendations appear immediately
    await page.reload();
    await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Regenerate' })).toBeVisible();
    await expect(page.getByText(/Runs on this audit: 1/)).toBeVisible();
  });
});
