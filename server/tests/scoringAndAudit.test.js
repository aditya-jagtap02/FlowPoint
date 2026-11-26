import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';

const { connectDB, disconnectDB } = await import('../config/db.js');
const { Audit } = await import('../models/Audit.js');
const { AuditPage } = await import('../models/AuditPage.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');
const { runWebsiteAudit } = await import('../services/audits/auditService.js');
const { calculateAuditScores } = await import('../services/scoring/scoreCalculator.js');
const { CATEGORY_WEIGHTS, CHECK_FAMILIES } = await import('../services/scoring/scoringConfig.js');

const PUBLIC_IPV4 = '93.184.216.34';
const makeDns = () => async () => [{ address: PUBLIC_IPV4, family: 4 }];

const HEALTHY_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>FlowPilot Verified Audit Platform Landing</title>
    <meta name="description" content="FlowPilot provides automated SEO, accessibility, and response performance diagnostics for websites.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta property="og:title" content="FlowPilot">
    <meta property="og:description" content="Website Audits">
    <meta property="og:image" content="https://example.com/og.png">
    <link rel="canonical" href="https://example.com/">
    <script type="application/ld+json">{"@context":"https://schema.org"}</script>
  </head>
  <body>
    <h1>FlowPilot Diagnostics</h1>
    <h2>Features</h2>
    <img src="/hero.png" alt="Dashboard preview" width="800" height="450">
    <a href="/pricing">View Pricing</a>
  </body>
</html>`;

describe('Phase 4C — Weighted Scoring Engine & Audit Orchestration', () => {
  let mongoServer;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await connectDB(mongoServer.getUri());
    await Audit.init();
    await AuditPage.init();
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
      Audit.deleteMany({}),
      AuditPage.deleteMany({}),
    ]);
  });

  after(async () => {
    await disconnectDB();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  it('normalizes check family weights to 100 per category and overall weights to 1.00', () => {
    const overallSum = Object.values(CATEGORY_WEIGHTS).reduce((acc, w) => acc + w, 0);
    assert.equal(Math.round(overallSum * 100), 100);
    assert.deepEqual(CATEGORY_WEIGHTS, { seo: 0.45, accessibility: 0.3, performance: 0.25 });

    for (const category of ['seo', 'accessibility', 'performance']) {
      const sum = CHECK_FAMILIES[category].reduce((acc, item) => acc + item.weight, 0);
      assert.equal(sum, 100, `Expected ${category} family weights to sum to 100, got ${sum}`);
    }
  });

  it('excludes unavailable performance metrics from passing baseline and handles 0 analyzable pages', () => {
    // Missing responseTimeStatus must NOT inflate performance score when htmlSize fails.
    const measuredBaseline = calculateAuditScores({
      analyzedPages: [
        {
          url: 'https://example.com/',
          seoFindings: [],
          accessibilityFindings: [],
          performanceFindings: [{ checkId: 'perf_large_html', category: 'performance', severity: 'critical' }],
          performanceMeasurements: { responseTimeStatus: 'measured', htmlSizeStatus: 'measured' },
        },
      ],
      siteFindings: [],
    });

    const unavailableResponseTime = calculateAuditScores({
      analyzedPages: [
        {
          url: 'https://example.com/',
          seoFindings: [],
          accessibilityFindings: [],
          performanceFindings: [{ checkId: 'perf_large_html', category: 'performance', severity: 'critical' }],
          performanceMeasurements: { responseTimeStatus: 'unavailable', htmlSizeStatus: 'measured' },
        },
      ],
      siteFindings: [],
    });

    assert.equal(measuredBaseline.categoryScores.performance, 75);
    assert.equal(unavailableResponseTime.categoryScores.performance, 62);
    assert.deepEqual(unavailableResponseTime.deductions.performance.unavailableFamilies, [
      'response_time',
    ]);

    const noHtmlResult = calculateAuditScores({ analyzedPages: [], siteFindings: [], failedPagesCount: 2 });
    assert.equal(noHtmlResult.analyzable, false);
    assert.equal(noHtmlResult.overallScore, 0);
    assert.deepEqual(noHtmlResult.categoryScores, { seo: 0, accessibility: 0, performance: 0 });

    // Deterministic output & duplicate finding protection across identical check families.
    const dupInput = {
      analyzedPages: [
        {
          url: 'https://example.com/',
          seoFindings: [
            { checkId: 'seo_missing_title', category: 'seo', severity: 'critical' },
            { checkId: 'seo_missing_title', category: 'seo', severity: 'critical' },
            { checkId: 'seo_title_length', category: 'seo', severity: 'warning' },
          ],
          accessibilityFindings: [],
          performanceFindings: [],
          performanceMeasurements: { responseTimeStatus: 'measured', htmlSizeStatus: 'measured' },
        },
      ],
      siteFindings: [],
    };
    const runA = calculateAuditScores(dupInput);
    const runB = calculateAuditScores(dupInput);
    assert.deepEqual(runA, runB);
    // Title check family max weight is 15, so duplicates within that family still cap at 15 (85 SEO score).
    assert.equal(runA.categoryScores.seo, 85);
  });

  it('executes full website audit via service, persists Audit & AuditPages without raw HTML, and updates Website', async () => {
    const user = await User.create({
      name: 'Audit Owner',
      email: 'audit-owner@example.com',
      password: 'Password123!',
    });

    await Subscription.create({
      user: user._id,
      plan: 'BUSINESS',
      status: 'active',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 7 * 86400 * 1000),
    });

    const website = await Website.create({
      user: user._id,
      name: 'Example Marketing Site',
      url: 'https://example.com',
      normalizedUrl: 'https://example.com/',
      hostname: 'example.com',
      auditFrequencyMinutes: 60,
    });

    const pricingHtml = HEALTHY_HTML.replace(
      'FlowPilot Verified Audit Platform Landing',
      'FlowPilot Pricing Plans for Teams and Businesses'
    ).replace(
      'https://example.com/',
      'https://example.com/pricing'
    ).replace(
      'FlowPilot provides automated SEO, accessibility, and response performance diagnostics for websites.',
      'Compare Free, Pro, and Business website auditing plans with flexible monitoring intervals.'
    );

    const transport = async ({ parsedUrl }) => {
      const target = parsedUrl.normalizedUrl;
      if (target === 'https://example.com/robots.txt') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nAllow: /\n') };
      }
      if (target === 'https://example.com/sitemap.xml') {
        return {
          status: 200,
          headers: { 'content-type': 'application/xml' },
          body: Buffer.from('<urlset><url><loc>https://example.com/pricing</loc></url></urlset>'),
        };
      }
      if (target === 'https://example.com/pricing') {
        return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(pricingHtml) };
      }
      return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(HEALTHY_HTML) };
    };

    const audit = await runWebsiteAudit(
      { userId: user._id, websiteId: website._id, triggerType: 'manual' },
      { dnsLookup: makeDns(), transport }
    );

    assert.equal(audit.status, 'completed');
    assert.equal(audit.priority, 'high');
    assert.equal(audit.priorityWeight, 10);
    assert.ok(audit.overallScore >= 90 && audit.overallScore <= 100);
    assert.equal(audit.crawlStats.pagesAnalyzed, 2);

    const savedPages = await AuditPage.find({ audit: audit._id }).lean();
    assert.equal(savedPages.length, 2);
    assert.equal(savedPages[0].bodyText, undefined);
    assert.ok(savedPages[0].performanceMeasurements);

    const updatedWebsite = await Website.findById(website._id).lean();
    assert.equal(updatedWebsite.latestAudit.toString(), audit._id.toString());
    assert.equal(updatedWebsite.latestScore, audit.overallScore);
    assert.equal(updatedWebsite.latestAuditStatus, 'completed');
    assert.ok(updatedWebsite.lastAuditedAt);
  });

  it('prevents duplicate concurrent active audits via partial unique index and handles failed target gracefully', async () => {
    const user = await User.create({
      name: 'Edge Owner',
      email: 'edge-owner@example.com',
      password: 'Password123!',
    });

    const website = await Website.create({
      user: user._id,
      name: 'Broken Site',
      url: 'https://down.example.com',
      normalizedUrl: 'https://down.example.com/',
      hostname: 'down.example.com',
    });

    // Simulate already-running audit for this website.
    const existingActive = await Audit.create({
      user: user._id,
      website: website._id,
      targetUrl: website.url,
      status: 'running',
    });

    await assert.rejects(
      () =>
        runWebsiteAudit(
          { userId: user._id, websiteId: website._id },
          { dnsLookup: makeDns(), transport: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(HEALTHY_HTML) }) }
        ),
      (err) => err.statusCode === 409
    );

    await Audit.deleteOne({ _id: existingActive._id });

    // Now test failing target site returning HTTP 500 across root.
    const failedAudit = await runWebsiteAudit(
      { userId: user._id, websiteId: website._id },
      {
        dnsLookup: makeDns(),
        transport: async () => ({
          status: 500,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('Internal Error'),
        }),
      }
    );

    assert.equal(failedAudit.status, 'failed');
    assert.equal(failedAudit.error.code, 'NO_ANALYZABLE_HTML_PAGES');
    assert.equal(failedAudit.overallScore, null);

    const updatedWebsite = await Website.findById(website._id).lean();
    assert.equal(updatedWebsite.latestAuditStatus, 'failed');
    assert.equal(updatedWebsite.latestScore, null);
  });

  it('completes audit with partial valid pages when an internal page exceeds MAX_HTML_RESPONSE_BYTES and classifies root SSRF_RESPONSE_TOO_LARGE as non-retryable', async () => {
    const { classifyAuditError } = await import('../workers/auditQueueService.js');
    const user = await User.create({
      name: 'Size Auditor',
      email: 'size-audit@example.com',
      password: 'Password123!',
    });

    const partialSite = await Website.create({
      user: user._id,
      name: 'Partial Overflow Site',
      url: 'https://partial-size.example.com',
      normalizedUrl: 'https://partial-size.example.com/',
      hostname: 'partial-size.example.com',
    });

    const largeValidHtml = `<html><head><title>Large Homepage</title></head><body><h1>Main</h1><a href="/huge">Huge</a><a href="/about">About</a><p>${'x'.repeat(2_550_000)}</p></body></html>`;
    const hugeOverflowHtml = `<html><body>${'z'.repeat(5 * 1024 * 1024 + 256)}</body></html>`;

    const partialAudit = await runWebsiteAudit(
      { userId: user._id, websiteId: partialSite._id },
      {
        dnsLookup: makeDns(),
        transport: async ({ parsedUrl }) => {
          if (parsedUrl.normalizedUrl.endsWith('/robots.txt')) {
            return { status: 404, headers: {}, body: Buffer.alloc(0) };
          }
          if (parsedUrl.normalizedUrl.endsWith('/sitemap.xml')) {
            return { status: 404, headers: {}, body: Buffer.alloc(0) };
          }
          if (parsedUrl.normalizedUrl === 'https://partial-size.example.com/huge') {
            return {
              status: 200,
              headers: { 'content-type': 'text/html' },
              body: Buffer.from(hugeOverflowHtml),
            };
          }
          if (parsedUrl.normalizedUrl === 'https://partial-size.example.com/about') {
            return {
              status: 200,
              headers: { 'content-type': 'text/html' },
              body: Buffer.from('<html><head><title>About</title></head><body><h1>About</h1></body></html>'),
            };
          }
          return {
            status: 200,
            headers: { 'content-type': 'text/html' },
            body: Buffer.from(largeValidHtml),
          };
        },
      }
    );

    assert.equal(partialAudit.status, 'completed');
    assert.ok(typeof partialAudit.overallScore === 'number');
    assert.equal(partialAudit.crawlStats.pagesSucceeded, 2);
    assert.equal(partialAudit.crawlStats.pagesFailed, 1);

    const persistedPages = await AuditPage.find({ audit: partialAudit._id }).lean();
    const skippedHugePage = persistedPages.find(
      (p) => p.url === 'https://partial-size.example.com/huge'
    );
    assert.ok(skippedHugePage);
    assert.equal(skippedHugePage.error?.code, 'SSRF_RESPONSE_TOO_LARGE');
    assert.equal(skippedHugePage.pageScore, null);

    // Root > 5 MB overflow cleanly marks audit failed and non-retryable.
    const rootHugeAudit = await runWebsiteAudit(
      { userId: user._id, websiteId: partialSite._id },
      {
        dnsLookup: makeDns(),
        transport: async () => ({
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from(hugeOverflowHtml),
        }),
      }
    );
    assert.equal(rootHugeAudit.status, 'failed');
    assert.equal(rootHugeAudit.error.code, 'NO_ANALYZABLE_HTML_PAGES');

    const directClass = classifyAuditError({ code: 'SSRF_RESPONSE_TOO_LARGE' });
    assert.equal(directClass.retryable, false);
    const wrappedClass = classifyAuditError(
      { code: 'NO_ANALYZABLE_HTML_PAGES' },
      'SSRF_RESPONSE_TOO_LARGE'
    );
    assert.equal(wrappedClass.reasonCode, 'SSRF_RESPONSE_TOO_LARGE');
    assert.equal(wrappedClass.retryable, false);
  });
});
