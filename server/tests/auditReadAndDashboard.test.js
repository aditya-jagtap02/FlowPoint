import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';

const { default: app } = await import('../app.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { Audit } = await import('../models/Audit.js');
const { AuditPage } = await import('../models/AuditPage.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');

const VALID_PASSWORD = 'Password123!';

const registerUser = async (email, name = 'Read Tester') => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: VALID_PASSWORD,
  });
  assert.equal(res.status, 201);
  return { user: res.body.user, accessToken: res.body.accessToken };
};

describe('Phase 4E — Audit History, Reports, Pages & Dashboard Summary API', () => {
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

  it('rejects unauthenticated access, invalid ObjectIds, invalid filters, and cross-user IDOR attempts', async () => {
    const owner = await registerUser('owner-e@example.com', 'Owner E');
    const intruder = await registerUser('intruder-e@example.com', 'Intruder E');

    const site = await Website.create({
      user: owner.user.id,
      name: 'Owner Site',
      url: 'https://owner-e.example.com',
      normalizedUrl: 'https://owner-e.example.com/',
      status: 'active',
    });

    const audit = await Audit.create({
      user: owner.user.id,
      website: site._id,
      targetUrl: site.url,
      status: 'completed',
      winningExecutionId: 'exec-win',
      overallScore: 88,
      categoryScores: { seo: 90, accessibility: 85, performance: 88 },
    });

    assert.equal((await request(app).get('/api/audits')).status, 401);
    assert.equal((await request(app).get('/api/dashboard/summary')).status, 401);
    assert.equal((await request(app).get(`/api/audits/${audit._id}`)).status, 401);

    // Invalid ObjectId and query bounds.
    const badIdRes = await request(app)
      .get('/api/audits/not-an-object-id')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(badIdRes.status, 400);

    const badDateRangeRes = await request(app)
      .get('/api/audits?startDate=2026-12-10&endDate=2026-12-01')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(badDateRangeRes.status, 400);

    // Cross-user read denial (IDOR returns 404).
    const otherDetailRes = await request(app)
      .get(`/api/audits/${audit._id}`)
      .set('Authorization', `Bearer ${intruder.accessToken}`);
    assert.equal(otherDetailRes.status, 404);

    const otherPagesRes = await request(app)
      .get(`/api/audits/${audit._id}/pages`)
      .set('Authorization', `Bearer ${intruder.accessToken}`);
    assert.equal(otherPagesRes.status, 404);

    // Intruder history must be empty and never leak owner's audit.
    const intruderListRes = await request(app)
      .get('/api/audits')
      .set('Authorization', `Bearer ${intruder.accessToken}`);
    assert.equal(intruderListRes.status, 200);
    assert.equal(intruderListRes.body.audits.length, 0);
  });

  it('supports paginated, filtered, sorted audit history and omits internal worker/execution fields', async () => {
    const owner = await registerUser('hist-owner@example.com', 'Hist Owner');
    const other = await registerUser('hist-other@example.com', 'Hist Other');

    const siteA = await Website.create({
      user: owner.user.id,
      name: 'Marketing App',
      url: 'https://marketing.example.com',
      normalizedUrl: 'https://marketing.example.com/',
      status: 'active',
    });
    const siteB = await Website.create({
      user: owner.user.id,
      name: 'Docs Portal',
      url: 'https://docs.example.com',
      normalizedUrl: 'https://docs.example.com/',
      status: 'active',
    });
    const otherSite = await Website.create({
      user: other.user.id,
      name: 'Other App',
      url: 'https://other.example.com',
      normalizedUrl: 'https://other.example.com/',
      status: 'active',
    });

    const d1 = new Date('2026-11-10T10:00:00.000Z');
    const d2 = new Date('2026-11-15T10:00:00.000Z');
    const d3 = new Date('2026-11-20T10:00:00.000Z');

    await Audit.insertMany([
      {
        user: owner.user.id,
        website: siteA._id,
        targetUrl: siteA.url,
        status: 'completed',
        triggerType: 'manual',
        overallScore: 91,
        categoryScores: { seo: 95, accessibility: 88, performance: 89 },
        winningExecutionId: 'exec-1',
        createdAt: d1,
        updatedAt: d1,
      },
      {
        user: owner.user.id,
        website: siteB._id,
        targetUrl: siteB.url,
        status: 'failed',
        triggerType: 'scheduled',
        createdAt: d2,
        updatedAt: d2,
      },
      {
        user: owner.user.id,
        website: siteA._id,
        targetUrl: siteA.url,
        status: 'completed',
        triggerType: 'scheduled',
        overallScore: 76,
        categoryScores: { seo: 80, accessibility: 75, performance: 70 },
        winningExecutionId: 'exec-3',
        workerId: 'secret-worker-9',
        executionId: null,
        priorityWeight: 10,
        createdAt: d3,
        updatedAt: d3,
      },
      {
        user: other.user.id,
        website: otherSite._id,
        targetUrl: otherSite.url,
        status: 'completed',
        overallScore: 55,
        createdAt: d3,
        updatedAt: d3,
      },
    ]);

    // Default newest-first pagination (limit 2).
    const page1Res = await request(app)
      .get('/api/audits?page=1&limit=2')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(page1Res.status, 200);
    assert.equal(page1Res.body.pagination.total, 3);
    assert.equal(page1Res.body.pagination.pages, 2);
    assert.equal(page1Res.body.audits.length, 2);
    assert.equal(page1Res.body.audits[0].website.name, 'Marketing App');
    assert.equal(page1Res.body.audits[0].overallScore, 76);

    // Ensure no internal lock/worker fields leak.
    assert.equal(page1Res.body.audits[0].workerId, undefined);
    assert.equal(page1Res.body.audits[0].executionId, undefined);
    assert.equal(page1Res.body.audits[0].winningExecutionId, undefined);
    assert.equal(page1Res.body.audits[0].priorityWeight, undefined);

    // Filter by websiteId, status, and date range + ascending order.
    const filteredRes = await request(app)
      .get(`/api/audits?websiteId=${siteA._id}&status=completed&startDate=2026-11-01&endDate=2026-11-16&sortOrder=asc`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(filteredRes.status, 200);
    assert.equal(filteredRes.body.audits.length, 1);
    assert.equal(filteredRes.body.audits[0].overallScore, 91);
  });

  it('enforces winningExecutionId page isolation and supports paginated filtered audit page findings', async () => {
    const owner = await registerUser('win-owner@example.com', 'Win Owner');
    const site = await Website.create({
      user: owner.user.id,
      name: 'Fenced Portal',
      url: 'https://fenced.example.com',
      normalizedUrl: 'https://fenced.example.com/',
      status: 'active',
    });

    const audit = await Audit.create({
      user: owner.user.id,
      website: site._id,
      targetUrl: site.url,
      status: 'completed',
      winningExecutionId: 'exec-winner',
      overallScore: 72,
      categoryScores: { seo: 70, accessibility: 75, performance: 72 },
      summary: { totalIssues: 3, criticalCount: 1, warningCount: 1, infoCount: 1 },
      findings: [
        {
          checkId: 'perf_slow_response',
          category: 'performance',
          severity: 'warning',
          title: 'Slow HTML response time',
          description: 'Took 1800ms',
          affectedUrl: 'https://fenced.example.com/pricing',
          recommendation: 'Cache responses',
        },
      ],
    });

    // Seed leftover stale executionId pages + winning executionId pages.
    await AuditPage.insertMany([
      {
        audit: audit._id,
        executionId: 'exec-stale-leftover',
        website: site._id,
        user: owner.user.id,
        url: 'https://fenced.example.com/',
        title: 'STALE LEFTOVER SHOULD NOT BE EXPOSED',
        crawlDepth: 0,
      },
      {
        audit: audit._id,
        executionId: 'exec-winner',
        website: site._id,
        user: owner.user.id,
        url: 'https://fenced.example.com/',
        finalUrl: 'https://fenced.example.com/',
        httpStatus: 200,
        title: 'Winning Home Page',
        crawlDepth: 0,
        seoFindings: [
          {
            checkId: 'seo_missing_meta_description',
            category: 'seo',
            severity: 'critical',
            title: 'Missing meta description',
            description: 'Add meta description',
            affectedUrl: 'https://fenced.example.com/',
            recommendation: 'Add <meta name="description">',
          },
        ],
        accessibilityFindings: [],
      },
      {
        audit: audit._id,
        executionId: 'exec-winner',
        website: site._id,
        user: owner.user.id,
        url: 'https://fenced.example.com/pricing',
        finalUrl: 'https://fenced.example.com/pricing',
        httpStatus: 200,
        title: 'Winning Pricing Page',
        crawlDepth: 1,
        seoFindings: [],
        accessibilityFindings: [
          {
            checkId: 'a11y_link_missing_name',
            category: 'accessibility',
            severity: 'info',
            title: 'Unlabeled link',
            description: 'Add text',
            affectedUrl: 'https://fenced.example.com/pricing',
            recommendation: 'Provide accessible link text',
          },
        ],
      },
    ]);

    const detailRes = await request(app)
      .get(`/api/audits/${audit._id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.audit.pages.length, 2);
    assert.ok(detailRes.body.audit.pages.every((p) => !p.title.includes('STALE LEFTOVER')));
    assert.equal(detailRes.body.audit.winningExecutionId, undefined);

    // Filter pages by URL + category + severity on /pages endpoint.
    const seoCritPages = await request(app)
      .get(`/api/audits/${audit._id}/pages?category=seo&severity=critical`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(seoCritPages.status, 200);
    assert.equal(seoCritPages.body.pages.length, 1);
    assert.equal(seoCritPages.body.pages[0].url, 'https://fenced.example.com/');

    const perfPages = await request(app)
      .get(`/api/audits/${audit._id}/pages?url=pricing&category=performance&severity=warning`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(perfPages.status, 200);
    assert.equal(perfPages.body.pages.length, 1);
    assert.equal(perfPages.body.pages[0].performanceFindings.length, 1);
  });

  it('computes real dashboard summary, handles empty history, and triggers opportunistic reconciliation', async () => {
    const owner = await registerUser('dash-owner@example.com', 'Dash Owner');

    // 1. Empty account dashboard state.
    const emptyDash = await request(app)
      .get('/api/dashboard/summary')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(emptyDash.status, 200);
    assert.equal(emptyDash.body.summary.websites.total, 0);
    assert.equal(emptyDash.body.summary.audits.total, 0);
    assert.equal(emptyDash.body.summary.scores.averageOverallScore, null);
    assert.equal(emptyDash.body.summary.issues.totalIssuesDetected, 0);
    assert.deepEqual(emptyDash.body.summary.recentAudits, []);
    assert.deepEqual(emptyDash.body.summary.websitesNeedingAttention, []);

    // 2. Populate websites & audits including a stuck 'running' website whose Audit already completed!
    const siteHealthy = await Website.create({
      user: owner.user.id,
      name: 'Healthy Site',
      url: 'https://healthy.example.com',
      normalizedUrl: 'https://healthy.example.com/',
      status: 'active',
    });
    const siteLow = await Website.create({
      user: owner.user.id,
      name: 'Needs Attention Site',
      url: 'https://low.example.com',
      normalizedUrl: 'https://low.example.com/',
      status: 'active',
    });
    await Website.create({
      user: owner.user.id,
      name: 'Paused Site',
      url: 'https://paused-d.example.com',
      normalizedUrl: 'https://paused-d.example.com/',
      status: 'paused',
      pausedReason: 'user_paused',
    });

    const t1 = new Date('2026-11-24T10:00:00.000Z');
    const t2 = new Date('2026-11-25T10:00:00.000Z');

    const auditHealthy = await Audit.create({
      user: owner.user.id,
      website: siteHealthy._id,
      targetUrl: siteHealthy.url,
      status: 'completed',
      winningExecutionId: 'exec-h',
      overallScore: 90,
      categoryScores: { seo: 92, accessibility: 88, performance: 90 },
      summary: { totalIssues: 2, criticalCount: 0, warningCount: 1, infoCount: 1 },
      queuedAt: t1,
      completedAt: t1,
    });
    // Simulate crash where siteHealthy metadata remained 'running'.
    await Website.updateOne(
      { _id: siteHealthy._id },
      { $set: { latestAudit: auditHealthy._id, latestAuditStatus: 'running', latestScore: null } }
    );

    const auditLow = await Audit.create({
      user: owner.user.id,
      website: siteLow._id,
      targetUrl: siteLow.url,
      status: 'completed',
      winningExecutionId: 'exec-l',
      overallScore: 50,
      categoryScores: { seo: 52, accessibility: 48, performance: 50 },
      summary: { totalIssues: 7, criticalCount: 3, warningCount: 4, infoCount: 0 },
      queuedAt: t2,
      completedAt: t2,
    });
    await Website.updateOne(
      { _id: siteLow._id },
      {
        $set: {
          latestAudit: auditLow._id,
          latestAuditStatus: 'completed',
          latestScore: 50,
          latestAuditQueuedAt: t2,
          lastAuditedAt: t2,
        },
      }
    );

    await Audit.create({
      user: owner.user.id,
      website: siteLow._id,
      targetUrl: siteLow.url,
      status: 'failed',
      queuedAt: new Date(t2.getTime() - 60_000),
      completedAt: new Date(t2.getTime() - 50_000),
    });

    const dashRes = await request(app)
      .get('/api/dashboard/summary')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(dashRes.status, 200);

    const { summary } = dashRes.body;
    assert.deepEqual(summary.websites, { total: 3, active: 2, paused: 1 });
    assert.deepEqual(summary.audits, { total: 3, completed: 2, failed: 1, active: 0 });
    assert.equal(summary.scores.averageOverallScore, 70); // avg(90, 50)
    assert.deepEqual(summary.scores.categoryAverages, {
      seo: 72,
      accessibility: 68,
      performance: 70,
    });
    assert.equal(summary.issues.totalIssuesDetected, 9); // 2 + 7
    assert.equal(summary.issues.criticalIssuesDetected, 3);
    assert.equal(summary.recentAudits.length, 3);
    assert.equal(summary.websitesNeedingAttention.length, 1);
    assert.equal(summary.websitesNeedingAttention[0].name, 'Needs Attention Site');

    // Confirm dashboard summary triggered opportunistic reconciliation on siteHealthy!
    const reconciledHealthy = await Website.findById(siteHealthy._id).lean();
    assert.equal(reconciledHealthy.latestAuditStatus, 'completed');
    assert.equal(reconciledHealthy.latestScore, 90);
  });
});
