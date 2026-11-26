import { test, expect } from '@playwright/test';
import { createFixtureWebsiteUrl, createUniqueUser } from './fixtures/testData.js';
import { addWebsiteViaUi, registerThroughUi, upgradeToProViaUi } from './helpers/authHelpers.js';

test.describe('Session Persistence, 403 Isolation & Recovery E2E', () => {
  test('preserves valid authentication across reloads, redirects expired refresh, preserves session on 403, and recovers failed subscription checks', async ({
    page,
  }) => {
    const user = createUniqueUser('session');
    const siteUrl = createFixtureWebsiteUrl('session-site');

    await registerThroughUi(page, user);
    await upgradeToProViaUi(page);
    await addWebsiteViaUi(page, { name: 'Session Check Site', url: siteUrl });

    // Run audit so we have a completed audit report to test
    await page.getByRole('button', { name: 'Run Audit' }).click();
    const reportLink = page.getByRole('link', { name: 'Report', exact: true });
    await expect(reportLink).toBeVisible({ timeout: 20_000 });
    await reportLink.click();
    await expect(page).toHaveURL(/\/audits\/[0-9a-f]{24}$/);
    const reportUrl = page.url();

    // 1. Simulate a 403 error on a protected action — user must NOT be logged out
    await page.route('**/api/audits/*/recommendations', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            code: 'AI_ACCESS_DENIED',
            message: 'Simulated 403 entitlement failure.',
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Generate Recommendations' }).first().click();
    await expect(page.getByText('Pro & Business Feature')).toBeVisible();
    await expect(page).toHaveURL(reportUrl);
    await expect(page.getByText(user.name)).toBeVisible();
    await page.unroute('**/api/audits/*/recommendations');

    // 2. Failed subscription fetch on AuditReportPage must NOT show Free-plan upgrade prompt and must recover via Retry
    await page.route('**/api/billing/subscription', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          message: 'Subscription lookup temporarily unavailable.',
        }),
      });
    });

    await page.reload();
    await expect(page.getByText('Unable to Verify Subscription Status')).toBeVisible();
    await expect(page.getByText('Pro & Business Feature')).toHaveCount(0);

    await page.unroute('**/api/billing/subscription');
    await page.getByRole('button', { name: 'Retry Subscription Check' }).click();
    await expect(page.getByRole('button', { name: 'Generate Recommendations' }).first()).toBeVisible();

    // 3. Invalid/expired refresh session on cold reload redirects to /login
    await page.route('**/api/auth/refresh', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, message: 'Refresh token invalid' }),
      });
    });

    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
  });
});
