import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';
process.env.AI_PROVIDER = 'mock';

const { default: app } = await import('../app.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { env } = await import('../config/env.js');
const { default: User } = await import('../models/User.js');
const { default: RefreshToken } = await import('../models/RefreshToken.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: Payment } = await import('../models/Payment.js');
const { default: Website } = await import('../models/Website.js');
const { Audit } = await import('../models/Audit.js');
const { AuditPage } = await import('../models/AuditPage.js');
const { AiRecommendation } = await import('../models/AiRecommendation.js');
const { createAuditWorker } = await import('../workers/auditWorker.js');

const VALID_PASSWORD = 'Password123!';
const PUBLIC_IPV4 = '93.184.216.34';
const testDnsLookup = async () => [{ address: PUBLIC_IPV4, family: 4 }];

const FIXTURE_HOME_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Phase 5A.2 Integration Home</title>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <script src="/blocking.js"></script>
  </head>
  <body>
    <h1>Integration Target</h1>
    <img src="/hero.png">
    <a href="/pricing">Pricing</a>
  </body>
</html>`;

const FIXTURE_PRICING_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Phase 5A.2 Pricing Page</title>
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body>
    <h1>Pricing Plans</h1>
  </body>
</html>`;

const makeTransport = () => async ({ parsedUrl }) => {
  const url = parsedUrl.normalizedUrl;
  if (url.endsWith('/robots.txt')) {
    return {
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from('User-agent: *\nAllow: /\n'),
    };
  }
  if (url.endsWith('/sitemap.xml')) {
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }
  if (url.includes('/pricing')) {
    return {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from(FIXTURE_PRICING_HTML),
    };
  }
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(FIXTURE_HOME_HTML),
  };
};

const extractCookie = (setCookieHeaders, cookieName) => {
  const match = (setCookieHeaders || []).find((entry) => entry.startsWith(`${cookieName}=`));
  return match ? match.split(';')[0] : null;
};

describe('Phase 5A.2 — Cross-Module HTTP + Worker Integration & Readiness', () => {
  let mongod;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
    await Promise.all([
      User.init(),
      RefreshToken.init(),
      Subscription.init(),
      Payment.init(),
      Website.init(),
      Audit.init(),
      AuditPage.init(),
      AiRecommendation.init(),
    ]);
  });

  beforeEach(async () => {
    delete app.locals.ssrfDnsLookup;
    delete app.locals.aiProvider;
    await Promise.all([
      AiRecommendation.deleteMany({}),
      AuditPage.deleteMany({}),
      Audit.deleteMany({}),
      Website.deleteMany({}),
      Payment.deleteMany({}),
      Subscription.deleteMany({}),
      RefreshToken.deleteMany({}),
      User.deleteMany({}),
    ]);
  });

  after(async () => {
    delete app.locals.ssrfDnsLookup;
    delete app.locals.aiProvider;
    await disconnectDB();
    if (mongod) {
      await mongod.stop();
    }
  });

  it('rejects untrusted Origin and Referer headers via CSRF protection on refresh and logout', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'CSRF Guarded',
      email: 'csrf.origin@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(regRes.status, 201);
    const cookiePair = extractCookie(regRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);
    assert.ok(cookiePair);

    const untrustedOriginRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', cookiePair);
    assert.equal(untrustedOriginRefresh.status, 403);

    const untrustedRefererLogout = await request(app)
      .post('/api/auth/logout')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Referer', 'https://evil.example.com/attack')
      .set('Cookie', cookiePair);
    assert.equal(untrustedRefererLogout.status, 403);

    const validOriginRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookiePair);
    assert.equal(validOriginRefresh.status, 200);
    assert.ok(validOriginRefresh.body.accessToken);
  });

  it('executes complete user journey from registration, billing upgrade, website CRUD/SSRF, worker audit, report read, AI insights, to website delete cleanup', async () => {
    app.locals.ssrfDnsLookup = testDnsLookup;

    // 1. Register -> Free subscription
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Journey Owner',
      email: 'journey@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(regRes.status, 201);
    const token = regRes.body.accessToken;

    const initialSub = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${token}`);
    assert.equal(initialSub.status, 200);
    assert.equal(initialSub.body.subscription.plan, 'FREE');

    // 2. Upgrade to PRO via HTTP mock checkout flow
    const checkoutRes = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ plan: 'PRO' });
    assert.equal(checkoutRes.status, 201);

    const completeRes = await request(app)
      .post('/api/billing/mock/complete')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: checkoutRes.body.checkout.orderId, outcome: 'success' });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.body.subscription.plan, 'PRO');

    // 3. Create Website, verify positive PATCH update & SSRF protection preservation
    const createSiteRes = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Initial Site', url: 'https://e2e-target.example.com' });
    assert.equal(createSiteRes.status, 201);
    const websiteId = createSiteRes.body.website.id;

    const patchRes = await request(app)
      .patch(`/api/websites/${websiteId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Updated Target', url: 'https://e2e-target.example.com/start/' });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.website.name, 'Updated Target');
    assert.equal(patchRes.body.website.normalizedUrl, 'https://e2e-target.example.com/start');

    const unsafePatchRes = await request(app)
      .patch(`/api/websites/${websiteId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ url: 'http://169.254.169.254/latest/meta-data/' });
    assert.equal(unsafePatchRes.status, 400);

    // 4. Pause blocks manual audit; Resume allows manual audit; duplicate rejected with 409
    const pauseRes = await request(app)
      .patch(`/api/websites/${websiteId}/pause`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(pauseRes.status, 200);

    const pausedAuditRes = await request(app)
      .post(`/api/websites/${websiteId}/audits`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(pausedAuditRes.status, 409);
    assert.equal(pausedAuditRes.body.code, 'WEBSITE_PAUSED');

    const resumeRes = await request(app)
      .patch(`/api/websites/${websiteId}/resume`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(resumeRes.status, 200);

    const queueRes = await request(app)
      .post(`/api/websites/${websiteId}/audits`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(queueRes.status, 202);
    const auditId = queueRes.body.audit.id;

    const dupAuditRes = await request(app)
      .post(`/api/websites/${websiteId}/audits`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(dupAuditRes.status, 409);

    // 5. Incomplete audit rejects AI endpoints with 409 and code AUDIT_NOT_COMPLETED
    const incompleteAiRes = await request(app)
      .get(`/api/audits/${auditId}/recommendations`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(incompleteAiRes.status, 409);
    assert.equal(incompleteAiRes.body.code, 'AUDIT_NOT_COMPLETED');

    // 6. Execute worker cleanly
    const worker = createAuditWorker({
      workerId: 'phase5a2-worker',
      crawlDeps: { dnsLookup: testDnsLookup, transport: makeTransport() },
    });
    const runResult = await worker.runOnce();
    assert.equal(runResult.processed, true);
    assert.equal(runResult.status, 'completed');

    // 7. Read HTTP report, pages, and dashboard summary without leaked internal fields
    const detailRes = await request(app)
      .get(`/api/audits/${auditId}`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.audit.status, 'completed');
    assert.equal(typeof detailRes.body.audit.overallScore, 'number');
    assert.ok(detailRes.body.audit.findings.length > 0);
    assert.equal(detailRes.body.audit.winningExecutionId, undefined);
    assert.equal(detailRes.body.audit.executionId, undefined);

    const pagesRes = await request(app)
      .get(`/api/audits/${auditId}/pages?page=1&limit=10`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(pagesRes.status, 200);
    assert.ok(pagesRes.body.pages.length >= 1);

    const dashRes = await request(app)
      .get('/api/dashboard/summary')
      .set('Authorization', `Bearer ${token}`);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.summary.audits.completed, 1);
    assert.equal(dashRes.body.summary.websites.total, 1);

    // 8. Generate AI recommendations (MockAiProvider), test cache hit, regeneration cap (PRO=5), and error code
    const initialAiGet = await request(app)
      .get(`/api/audits/${auditId}/recommendations`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(initialAiGet.status, 200);
    assert.equal(initialAiGet.body.status, 'not_generated');

    const generateRes = await request(app)
      .post(`/api/audits/${auditId}/recommendations`)
      .set('Authorization', `Bearer ${token}`)
      .send({ regenerate: false });
    assert.equal(generateRes.status, 200);
    assert.equal(generateRes.body.cached, false);
    assert.equal(generateRes.body.recommendation.generationCount, 1);
    assert.ok(generateRes.body.recommendation.items.length > 0);

    const cachedPostRes = await request(app)
      .post(`/api/audits/${auditId}/recommendations`)
      .set('Authorization', `Bearer ${token}`)
      .send({ regenerate: false });
    assert.equal(cachedPostRes.status, 200);
    assert.equal(cachedPostRes.body.cached, true);
    assert.equal(cachedPostRes.body.recommendation.generationCount, 1);

    const validCheckIds = new Set(detailRes.body.audit.findings.map((f) => f.checkId));
    for (const item of generateRes.body.recommendation.items) {
      assert.equal(validCheckIds.has(item.checkId), true);
    }

    // Regenerate 4 more times up to Pro cap (5 total), then 6th request must return 429 AI_REGENERATION_LIMIT_EXCEEDED
    for (let regenNum = 2; regenNum <= 5; regenNum += 1) {
      const regenRes = await request(app)
        .post(`/api/audits/${auditId}/recommendations`)
        .set('Authorization', `Bearer ${token}`)
        .send({ regenerate: true });
      assert.equal(regenRes.status, 200);
      assert.equal(regenRes.body.recommendation.generationCount, regenNum);
    }

    const limitRes = await request(app)
      .post(`/api/audits/${auditId}/recommendations`)
      .set('Authorization', `Bearer ${token}`)
      .send({ regenerate: true });
    assert.equal(limitRes.status, 429);
    assert.equal(limitRes.body.code, 'AI_REGENERATION_LIMIT_EXCEEDED');

    // 9. Enqueue a follow-up active audit, then delete website and verify complete cleanup
    const secondQueue = await request(app)
      .post(`/api/websites/${websiteId}/audits`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(secondQueue.status, 202);

    const deleteRes = await request(app)
      .delete(`/api/websites/${websiteId}`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.body.deleted, true);

    assert.equal(await Website.countDocuments({ _id: websiteId }), 0);
    assert.equal(await Audit.countDocuments({ website: websiteId }), 0);
    assert.equal(await AuditPage.countDocuments({ audit: auditId }), 0);
    assert.equal(await AiRecommendation.countDocuments({ audit: auditId }), 0);
  });

  it('reports 200 ok when MongoDB is connected and 503 degraded when disconnected on GET /api/health', async () => {
    const okRes = await request(app).get('/api/health');
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.success, true);
    assert.equal(okRes.body.status, 'ok');
    assert.equal(okRes.body.database.connected, true);

    await disconnectDB();
    try {
      const degradedRes = await request(app).get('/api/health');
      assert.equal(degradedRes.status, 503);
      assert.equal(degradedRes.body.success, false);
      assert.equal(degradedRes.body.status, 'degraded');
      assert.equal(degradedRes.body.database.connected, false);
    } finally {
      await connectDB(mongod.getUri());
    }
  });
});
