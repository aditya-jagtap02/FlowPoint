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
const { PLANS } = await import('../config/plans.js');
const { createAuditScheduler } = await import('../jobs/auditScheduler.js');
const { Audit } = await import('../models/Audit.js');
const { AuditPage } = await import('../models/AuditPage.js');
const { SchedulerLock } = await import('../models/SchedulerLock.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');
const {
  executeClaimedAudit,
  getWinningAuditPages,
  queueManualWebsiteAudit,
  reconcileWebsiteAuditMetadata,
} = await import('../services/audits/auditService.js');
const { cancelUserSubscription } = await import('../services/billing/SubscriptionService.js');
const { createWebsite, pauseWebsite } = await import('../services/websites/websiteService.js');
const { claimNextAuditJob, enqueueAuditJob } = await import('../workers/auditQueueService.js');
const { createAuditWorker } = await import('../workers/auditWorker.js');

const PUBLIC_IPV4 = '93.184.216.34';
const makeDns = () => async () => [{ address: PUBLIC_IPV4, family: 4 }];

const CLEAN_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Hardened FlowPilot Verification Page Title</title>
    <meta name="description" content="Clean HTML fixture used to verify execution-scoped fencing, crash recovery, and quotas.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="canonical" href="https://example.com/">
  </head>
  <body>
    <h1>Verification Heading</h1>
    <img src="/logo.png" alt="Logo" width="120" height="40">
  </body>
</html>`;

const makeTransport = (customHtmlByUrl = {}) => async ({ parsedUrl }) => {
  const url = parsedUrl.normalizedUrl;
  if (url.endsWith('/robots.txt')) {
    return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nAllow: /\n') };
  }
  if (url.endsWith('/sitemap.xml')) {
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }
  return {
    status: 200,
    headers: { 'content-type': 'text/html' },
    body: Buffer.from(customHtmlByUrl[url] || CLEAN_HTML),
  };
};

describe('Phase 4D.2 — Persistence Fencing, Scheduler Fairness, Manual Quotas & Quota-Lock Hardening', () => {
  let mongoServer;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await connectDB(mongoServer.getUri());
    await Audit.init();
    await AuditPage.init();
    await SchedulerLock.init();
    await Website.init();
    await Subscription.init();
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
      Audit.deleteMany({}),
      AuditPage.deleteMany({}),
      SchedulerLock.deleteMany({}),
    ]);
  });

  after(async () => {
    await disconnectDB();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  it('prevents stale Worker A from deleting or corrupting Worker B AuditPage results after lease expiry', async () => {
    const user = await User.create({ name: 'Fence', email: 'fence@example.com', password: 'Password123!' });
    await Subscription.create({ user: user._id, plan: 'PRO', status: 'active', billingProvider: 'mock', currentPeriodEnd: new Date(Date.now() + 86400_000) });
    const site = await Website.create({ user: user._id, name: 'Fence Site', url: 'https://example.com', normalizedUrl: 'https://example.com/', status: 'active' });

    const { audit } = await enqueueAuditJob({
      userId: user._id,
      websiteId: site._id,
      targetUrl: site.url,
      nextRunAt: new Date(Date.now() - 2_000),
    });

    // Worker A claims with valid short lease (600ms), stages pages, then pauses while lease expires.
    const claimA = await claimNextAuditJob({
      workerId: 'worker-a',
      leaseDurationMs: 600,
      now: new Date(),
    });
    assert.ok(claimA.executionId);

    const staleHtml = CLEAN_HTML.replace('Hardened FlowPilot Verification Page Title', 'STALE WORKER A PAGE');
    const winningHtml = CLEAN_HTML.replace('Hardened FlowPilot Verification Page Title', 'WINNING WORKER B PAGE');

    let resumeStaleCommit;
    const staleGate = new Promise((resolve) => {
      resumeStaleCommit = resolve;
    });
    let staleReachedStage;
    const staleStagedPromise = new Promise((resolve) => {
      staleReachedStage = resolve;
    });

    // Worker A passes pre-stage ownership check, inserts its isolated AuditPages, and pauses before Audit finalize.
    const workerAPromise = executeClaimedAudit(
      {
        audit: claimA,
        workerId: 'worker-a',
        executionId: claimA.executionId,
      },
      {
        dnsLookup: makeDns(),
        transport: makeTransport({ 'https://example.com/': staleHtml }),
        onAfterStagePages: async () => {
          staleReachedStage();
          await staleGate;
        },
      }
    );

    await staleStagedPromise;
    // Wait for Worker A's 600ms lease to expire naturally after staging pages.
    await new Promise((r) => setTimeout(r, 650));

    // Worker B now reclaims expired audit and completes cleanly with Worker B's executionId.
    const claimB = await claimNextAuditJob({ workerId: 'worker-b', leaseDurationMs: 30_000 });
    assert.notEqual(claimB.executionId, claimA.executionId);

    const completedB = await executeClaimedAudit(
      {
        audit: claimB,
        workerId: 'worker-b',
        executionId: claimB.executionId,
      },
      {
        dnsLookup: makeDns(),
        transport: makeTransport({ 'https://example.com/': winningHtml }),
      }
    );
    assert.equal(completedB.status, 'completed');
    assert.equal(completedB.winningExecutionId, claimB.executionId);

    // Resume stale Worker A -> it MUST fail with WORKER_OWNERSHIP_LOST and MUST NOT delete Worker B's pages!
    resumeStaleCommit();
    await assert.rejects(() => workerAPromise, (err) => err.code === 'WORKER_OWNERSHIP_LOST');

    const winningPages = await getWinningAuditPages({ auditId: audit._id });
    assert.equal(winningPages.length, 1);
    assert.equal(winningPages[0].executionId, claimB.executionId);
    assert.equal(winningPages[0].title, 'WINNING WORKER B PAGE');

    // Only Worker B's winning page should remain in AuditPage.
    assert.equal(await AuditPage.countDocuments({ audit: audit._id }), 1);
  });

  it('recovers from crashes after staging pages or after Audit commit via reconcileWebsiteAuditMetadata and prevents duplicate single-job claims', async () => {
    const user = await User.create({ name: 'Crash', email: 'crash@example.com', password: 'Password123!' });
    await Subscription.create({ user: user._id, plan: 'PRO', status: 'active', billingProvider: 'mock', currentPeriodEnd: new Date(Date.now() + 86400_000) });
    const site = await Website.create({ user: user._id, name: 'Crash Site', url: 'https://example.com', normalizedUrl: 'https://example.com/', status: 'active' });

    const { audit } = await enqueueAuditJob({
      userId: user._id,
      websiteId: site._id,
      targetUrl: site.url,
      nextRunAt: new Date(Date.now() - 2_000),
    });

    // Three concurrent workers race to claim 1 single job -> strictly 1 succeeds.
    const claims = await Promise.all([
      claimNextAuditJob({ workerId: 'race-1', leaseDurationMs: 600 }),
      claimNextAuditJob({ workerId: 'race-2', leaseDurationMs: 600 }),
      claimNextAuditJob({ workerId: 'race-3', leaseDurationMs: 600 }),
    ]);
    const winners = claims.filter(Boolean);
    assert.equal(winners.length, 1);

    // Scenario A: Worker 1 crashes right AFTER staging AuditPages and BEFORE finalizing Audit.
    await assert.rejects(
      () =>
        executeClaimedAudit(
          {
            audit: winners[0],
            workerId: winners[0].workerId,
            executionId: winners[0].executionId,
          },
          {
            dnsLookup: makeDns(),
            transport: makeTransport(),
            onAfterStagePages: async () => {
              throw new Error('ECONNRESET');
            },
          }
        ),
      /ECONNRESET/
    );

    assert.equal(await AuditPage.countDocuments({ audit: audit._id }), 1);

    // Wait for short 600ms lease to expire, then Worker 2 reclaims and crashes AFTER Audit commit BEFORE Website update.
    await new Promise((r) => setTimeout(r, 650));
    const claim2 = await claimNextAuditJob({ workerId: 'race-reconcile', leaseDurationMs: 30_000 });
    assert.ok(claim2);

    await assert.rejects(
      () =>
        executeClaimedAudit(
          { audit: claim2, workerId: 'race-reconcile', executionId: claim2.executionId },
          {
            dnsLookup: makeDns(),
            transport: makeTransport(),
            onAfterAuditFinalize: async () => {
              throw new Error('CRASH_BEFORE_WEBSITE_UPDATE');
            },
          }
        ),
      /CRASH_BEFORE_WEBSITE_UPDATE/
    );

    // Audit is completed with winning pages (and attempt 1 pages cleaned up!), while Website is still 'running'.
    const committedAudit = await Audit.findById(audit._id).lean();
    assert.equal(committedAudit.status, 'completed');
    assert.equal(committedAudit.winningExecutionId, claim2.executionId);
    assert.equal(await AuditPage.countDocuments({ audit: audit._id }), 1);

    const staleWebsite = await Website.findById(site._id).lean();
    assert.equal(staleWebsite.latestAuditStatus, 'running');
    assert.equal(staleWebsite.latestScore, null);

    // Idempotent reconciliation restores Website metadata cleanly.
    const reconciled = await reconcileWebsiteAuditMetadata({ websiteId: site._id });
    assert.equal(reconciled.latestAuditStatus, 'completed');
    assert.equal(reconciled.latestScore, committedAudit.overallScore);
  });

  it('aborts commit safely when website is paused, deleted, or user disabled mid-crawl', async () => {
    const worker = createAuditWorker({
      workerId: 'worker-midcrawl',
      backoffConfig: { baseBackoffMs: 1, maxBackoffMs: 5, jitterRatio: 0 },
    });
    assert.ok(worker);

    // 1. Website paused mid-crawl -> fails non-retryably & does NOT overwrite paused Website.latestScore.
    const u1 = await User.create({ name: 'PauseMid', email: 'pausemid@example.com', password: 'Password123!' });
    const s1 = await Website.create({ user: u1._id, name: 'Pause Mid', url: 'https://example.com', normalizedUrl: 'https://example.com/', status: 'active' });
    await enqueueAuditJob({ userId: u1._id, websiteId: s1._id, targetUrl: s1.url });
    const claim1 = await claimNextAuditJob({ workerId: 'w-pause', leaseDurationMs: 30_000 });

    await assert.rejects(
      () =>
        executeClaimedAudit(
          { audit: claim1, workerId: 'w-pause', executionId: claim1.executionId },
          {
            dnsLookup: makeDns(),
            transport: async (opts) => {
              if (opts.parsedUrl.normalizedUrl === 'https://example.com/') {
                await Website.updateOne({ _id: s1._id }, { $set: { status: 'paused', pausedReason: 'user_paused' } });
              }
              return makeTransport()(opts);
            },
          }
        ),
      (err) => err.code === 'WEBSITE_PAUSED'
    );
    const s1After = await Website.findById(s1._id).lean();
    assert.equal(s1After.status, 'paused');
    assert.equal(s1After.latestScore, null);

    // 2. Website deleted mid-crawl -> fails cleanly without orphaned AuditPage docs.
    const s2 = await Website.create({ user: u1._id, name: 'Del Mid', url: 'https://delmid.example.com', normalizedUrl: 'https://delmid.example.com/', status: 'active' });
    await enqueueAuditJob({ userId: u1._id, websiteId: s2._id, targetUrl: s2.url });
    const claim2 = await claimNextAuditJob({ workerId: 'w-del', leaseDurationMs: 30_000 });

    await assert.rejects(
      () =>
        executeClaimedAudit(
          { audit: claim2, workerId: 'w-del', executionId: claim2.executionId },
          {
            dnsLookup: makeDns(),
            transport: async (opts) => {
              if (opts.parsedUrl.normalizedUrl === 'https://delmid.example.com/') {
                await Website.deleteOne({ _id: s2._id });
              }
              return makeTransport()(opts);
            },
          }
        ),
      (err) => err.code === 'WEBSITE_NOT_FOUND'
    );
    assert.equal(await AuditPage.countDocuments({ audit: claim2._id }), 0);

    // 3. User disabled mid-crawl -> rejects completion commit with USER_DISABLED.
    const u3 = await User.create({ name: 'DisMid', email: 'dismid@example.com', password: 'Password123!' });
    const s3 = await Website.create({ user: u3._id, name: 'Dis Mid', url: 'https://dismid.example.com', normalizedUrl: 'https://dismid.example.com/', status: 'active' });
    await enqueueAuditJob({ userId: u3._id, websiteId: s3._id, targetUrl: s3.url });
    const claim3 = await claimNextAuditJob({ workerId: 'w-dis', leaseDurationMs: 30_000 });

    await assert.rejects(
      () =>
        executeClaimedAudit(
          { audit: claim3, workerId: 'w-dis', executionId: claim3.executionId },
          {
            dnsLookup: makeDns(),
            transport: async (opts) => {
              if (opts.parsedUrl.normalizedUrl === 'https://dismid.example.com/') {
                await User.updateOne({ _id: u3._id }, { $set: { isActive: false } });
              }
              return makeTransport()(opts);
            },
          }
        ),
      (err) => err.code === 'USER_DISABLED'
    );
  });

  it('prevents >50 disabled/ineligible websites from starving healthy sites and recovers expired scheduler leases', async () => {
    const dueNow = new Date('2026-11-26T14:00:00.000Z');
    const olderDue = new Date(dueNow.getTime() - 120_000);
    const slightlyNewerDue = new Date(dueNow.getTime() - 30_000);

    // Create 55 disabled-user websites due earlier than 3 healthy active websites.
    const disabledUsers = [];
    for (let i = 0; i < 55; i += 1) {
      disabledUsers.push({
        name: `Dis${i}`,
        email: `dis-starve-${i}@example.com`,
        password: 'Password123!',
        isActive: false,
      });
    }
    const insertedDisabled = await User.insertMany(disabledUsers);
    await Website.insertMany(
      insertedDisabled.map((u, idx) => ({
        user: u._id,
        name: `Disabled Site ${idx}`,
        url: `https://disabled-${idx}.example.com`,
        normalizedUrl: `https://disabled-${idx}.example.com/`,
        status: 'active',
        nextAuditAt: olderDue,
      }))
    );

    const healthyUser = await User.create({ name: 'Healthy', email: 'healthy@example.com', password: 'Password123!' });
    await Subscription.create({
      user: healthyUser._id,
      plan: 'BUSINESS',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(dueNow.getTime() + 86400_000),
    });

    const healthySites = await Website.insertMany([
      { user: healthyUser._id, name: 'Healthy 1', url: 'https://h1.example.com', normalizedUrl: 'https://h1.example.com/', status: 'active', nextAuditAt: slightlyNewerDue },
      { user: healthyUser._id, name: 'Healthy 2', url: 'https://h2.example.com', normalizedUrl: 'https://h2.example.com/', status: 'active', nextAuditAt: slightlyNewerDue },
      { user: healthyUser._id, name: 'Healthy 3', url: 'https://h3.example.com', normalizedUrl: 'https://h3.example.com/', status: 'active', nextAuditAt: slightlyNewerDue },
    ]);

    const scheduler = createAuditScheduler({ schedulerId: 'sched-fair', batchLimit: 50, skipBackoffMinutes: 30 });
    // Cycle 1 processes 50 disabled sites and pushes them forward cleanly.
    const cycle1 = await scheduler.runCycle({ now: dueNow });
    assert.equal(cycle1.skipped, 50);

    // Cycle 2 processes remaining 5 disabled sites PLUS all 3 healthy Business websites!
    const cycle2 = await scheduler.runCycle({ now: new Date(dueNow.getTime() + 60_000) });
    assert.equal(cycle2.skipped, 5);
    assert.equal(cycle2.enqueued, 3);
    assert.equal(
      await Audit.countDocuments({ website: { $in: healthySites.map((s) => s._id) } }),
      3
    );

    // Verify expired scheduler lease stops stale scheduler A after Scheduler B takes lock.
    await Audit.deleteMany({});
    const realPastDue = new Date(Date.now() - 60_000);
    await Website.updateMany(
      { _id: { $in: healthySites.map((s) => s._id) } },
      { $set: { nextAuditAt: realPastDue } }
    );

    const schedSlow = createAuditScheduler({ schedulerId: 'sched-slow', leaseDurationMs: 60 });
    const schedTakeover = createAuditScheduler({ schedulerId: 'sched-takeover', leaseDurationMs: 5_000 });

    let takeoverOutcome = null;
    const slowOutcome = await schedSlow.runCycle({
      onBeforeWebsiteProcess: async () => {
        if (!takeoverOutcome) {
          await new Promise((r) => setTimeout(r, 90));
          takeoverOutcome = await schedTakeover.runCycle();
        }
      },
    });

    assert.equal(slowOutcome.ownershipLost, true);
    assert.equal(slowOutcome.enqueued, 0);
    assert.equal(takeoverOutcome.acquired, true);
    assert.equal(takeoverOutcome.enqueued, 3);
  });

  it('enforces per-plan manual audit daily quotas concurrently and refunds duplicate/failed quota checks', async () => {
    // 1. Free plan (manualAuditsPerDay = 2): 2 allowed, 3rd returns 429, duplicate 409 does NOT consume quota.
    const freeReg = await request(app).post('/api/auth/register').send({
      name: 'Free Manual',
      email: 'free-man@example.com',
      password: 'Password123!',
    });
    assert.equal(freeReg.status, 201);
    const freeSite = await Website.create({
      user: freeReg.body.user.id,
      name: 'Free Target',
      url: 'https://free-manual.example.com',
      normalizedUrl: 'https://free-manual.example.com/',
      status: 'active',
    });

    // Request 1 succeeds (count -> 1).
    const r1 = await request(app)
      .post(`/api/websites/${freeSite._id}/audits`)
      .set('Authorization', `Bearer ${freeReg.body.accessToken}`);
    assert.equal(r1.status, 202);

    // Duplicate while active returns 409 and MUST NOT increment manualAuditUsage.count.
    const rDup = await request(app)
      .post(`/api/websites/${freeSite._id}/audits`)
      .set('Authorization', `Bearer ${freeReg.body.accessToken}`);
    assert.equal(rDup.status, 409);
    const freeSubAfterDup = await Subscription.findOne({ user: freeReg.body.user.id }).lean();
    assert.equal(freeSubAfterDup.manualAuditUsage.count, 1);

    // Finish #1 cleanly, trigger #2 (succeeds, count -> 2), then trigger #3 (429 quota exceeded!).
    await Audit.updateOne({ _id: r1.body.audit.id }, { $set: { status: 'completed', activeLock: null } });
    const r2 = await request(app)
      .post(`/api/websites/${freeSite._id}/audits`)
      .set('Authorization', `Bearer ${freeReg.body.accessToken}`);
    assert.equal(r2.status, 202);

    await Audit.updateOne({ _id: r2.body.audit.id }, { $set: { status: 'completed', activeLock: null } });
    const r3 = await request(app)
      .post(`/api/websites/${freeSite._id}/audits`)
      .set('Authorization', `Bearer ${freeReg.body.accessToken}`);
    assert.equal(r3.status, 429);

    // 2. Concurrent enforcement on Pro (limit 20) & Business (limit 100) quotas:
    const proUser = await User.create({ name: 'ProMan', email: 'proman@example.com', password: 'Password123!' });
    await Subscription.create({
      user: proUser._id,
      plan: 'PRO',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(Date.now() + 86400_000),
      manualAuditUsage: { windowStart: new Date(), count: PLANS.PRO.manualAuditsPerDay - 1 },
    });

    const proSites = await Website.insertMany([
      { user: proUser._id, name: 'Pro 1', url: 'https://p1.example.com', normalizedUrl: 'https://p1.example.com/', status: 'active' },
      { user: proUser._id, name: 'Pro 2', url: 'https://p2.example.com', normalizedUrl: 'https://p2.example.com/', status: 'active' },
      { user: proUser._id, name: 'Pro 3', url: 'https://p3.example.com', normalizedUrl: 'https://p3.example.com/', status: 'active' },
    ]);

    const concurrentPro = await Promise.allSettled(
      proSites.map((s) => queueManualWebsiteAudit({ userId: proUser._id, websiteId: s._id }))
    );
    const proSucceeded = concurrentPro.filter((r) => r.status === 'fulfilled');
    const proRateLimited = concurrentPro.filter(
      (r) => r.status === 'rejected' && r.reason?.statusCode === 429
    );
    assert.equal(proSucceeded.length, 1);
    assert.equal(proRateLimited.length, 2);

    const bizUser = await User.create({ name: 'BizMan', email: 'bizman@example.com', password: 'Password123!' });
    await Subscription.create({
      user: bizUser._id,
      plan: 'BUSINESS',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(Date.now() + 86400_000),
      manualAuditUsage: { windowStart: new Date(), count: PLANS.BUSINESS.manualAuditsPerDay },
    });
    const bizSite = await Website.create({ user: bizUser._id, name: 'Biz', url: 'https://b1.example.com', normalizedUrl: 'https://b1.example.com/', status: 'active' });
    await assert.rejects(
      () => queueManualWebsiteAudit({ userId: bizUser._id, websiteId: bizSite._id }),
      (err) => err.statusCode === 429
    );
  });

  it('runs DNS outside quota lock, rolls back creation on expired quota lock, and serializes pause + cancel', async () => {
    const user = await User.create({ name: 'Quota', email: 'quota-hard@example.com', password: 'Password123!' });
    await Subscription.create({
      user: user._id,
      plan: 'PRO',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(Date.now() + 86400_000),
    });

    // 1. Verify DNS lookup runs BEFORE quota lock is acquired.
    let lockWasHeldDuringDns = true;
    const site1 = await createWebsite(
      { userId: user._id, name: 'DNS Order', url: 'https://dns-order.example.com' },
      {
        dnsLookup: async () => {
          const sub = await Subscription.findOne({ user: user._id }).lean();
          lockWasHeldDuringDns = Boolean(sub.websiteQuotaLock?.token);
          return [{ address: PUBLIC_IPV4, family: 4 }];
        },
      }
    );
    assert.equal(lockWasHeldDuringDns, false);

    // 2. Simulate quota lock expiring between assertQuotaLockHeld and Website.create -> MUST roll back website!
    await assert.rejects(
      () =>
        createWebsite(
          { userId: user._id, name: 'Expired Lock', url: 'https://expired-lock.example.com' },
          {
            dnsLookup: makeDns(),
            lockOptions: { leaseTtlMs: 40 },
            beforeWebsiteWrite: async () => {
              await new Promise((r) => setTimeout(r, 70));
            },
          }
        ),
      (err) => err.statusCode === 409
    );
    assert.equal(await Website.countDocuments({ user: user._id }), 1);

    // 3. Concurrent pauseWebsite + cancelUserSubscription serializes cleanly without errors or lock leaks.
    const [pauseRes, cancelRes] = await Promise.all([
      pauseWebsite({ userId: user._id, websiteId: site1.id }),
      cancelUserSubscription(user._id),
    ]);
    assert.equal(pauseRes.status, 'paused');
    assert.equal(cancelRes.subscription.status, 'cancelled');

    const finalSub = await Subscription.findOne({ user: user._id }).lean();
    assert.equal(finalSub.websiteQuotaLock.token, null);
  });
});
