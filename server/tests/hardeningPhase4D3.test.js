import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';

const { connectDB, disconnectDB } = await import('../config/db.js');
const { PLANS } = await import('../config/plans.js');
const { createAuditScheduler } = await import('../jobs/auditScheduler.js');
const { Audit } = await import('../models/Audit.js');
const { AuditPage } = await import('../models/AuditPage.js');
const { SchedulerLock } = await import('../models/SchedulerLock.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');
const { updateUserStatus } = await import('../services/adminService.js');
const {
  buildTerminalWebsiteMetadataFilter,
  executeClaimedAudit,
  getWinningAuditPages,
  queueManualWebsiteAudit,
  reconcileWebsiteAuditMetadata,
} = await import('../services/audits/auditService.js');
const { getBillingProvider } = await import('../services/billing/providerFactory.js');
const {
  changeSubscriptionPlan,
  completeMockCheckout,
  initiateCheckout,
  selectActiveWebsiteForUser,
} = await import('../services/billing/SubscriptionService.js');
const { resumeWebsite } = await import('../services/websites/websiteService.js');
const { claimNextAuditJob, enqueueAuditJob } = await import('../workers/auditQueueService.js');

const PUBLIC_IPV4 = '93.184.216.34';
const makeDns = () => async () => [{ address: PUBLIC_IPV4, family: 4 }];

const HTML_BODY = `<!doctype html>
<html lang="en">
  <head>
    <title>FlowPilot Phase 4D.3 Hardening Page</title>
    <meta name="description" content="Fixture page used to verify stale metadata fencing, automatic reconciliation, and manual quotas.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="canonical" href="https://example.com/">
  </head>
  <body>
    <h1>Phase 4D.3 Fixture</h1>
    <img src="/a.png" alt="A" width="10" height="10">
  </body>
</html>`;

const makeTransport = () => async ({ parsedUrl }) => {
  if (parsedUrl.normalizedUrl.endsWith('/robots.txt')) {
    return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nAllow: /\n') };
  }
  if (parsedUrl.normalizedUrl.endsWith('/sitemap.xml')) {
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }
  return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(HTML_BODY) };
};

describe('Phase 4D.3 — Resume Rollback Fencing, Auto Reconciliation, Audit Ordering & Manual Quotas', () => {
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

  it('prevents stale resumeWebsite compensating rollback from overwriting Process B activation on expired lock', async () => {
    const user = await User.create({ name: 'ResumeRace', email: 'resume-race@example.com', password: 'Password123!' });
    await Subscription.create({ user: user._id, plan: 'FREE', status: 'active', billingProvider: 'free' });

    const site = await Website.create({
      user: user._id,
      name: 'Raced Site',
      url: 'https://raced.example.com',
      normalizedUrl: 'https://raced.example.com/',
      status: 'paused',
      pausedReason: 'plan_downgrade_limit',
      quotaRevision: 1,
    });

    // Case 1: Process A acquires lock (40ms TTL), writes forward activation, stalls BEFORE checking lock,
    // lock expires, Process B acquires lock and executes selectActiveWebsiteForUser(site) (newer revision+token).
    // Process A's conditional rollback MUST NOT pause Process B's activated website.
    await assert.rejects(
      () =>
        resumeWebsite(
          { userId: user._id, websiteId: site._id },
          {
            lockOptions: { leaseTtlMs: 300 },
            afterWebsiteSave: async () => {
              await new Promise((r) => setTimeout(r, 350));
              await selectActiveWebsiteForUser({ userId: user._id, websiteId: site._id });
            },
          }
        ),
      (err) => err.statusCode === 409
    );

    const siteAfterCase1 = await Website.findById(site._id).lean();
    assert.equal(siteAfterCase1.status, 'active');
    assert.equal(siteAfterCase1.pausedReason, null);
    assert.match(siteAfterCase1.lastQuotaTransitionToken, /^select-active-/);

    // Case 2: Reset to paused; Process A stalls BEFORE forward write while Process B already resumed site -> A's forward write fails with 409.
    await Website.updateOne(
      { _id: site._id },
      { $set: { status: 'paused', pausedReason: 'user_paused', quotaRevision: 10 } }
    );

    await assert.rejects(
      () =>
        resumeWebsite(
          { userId: user._id, websiteId: site._id },
          {
            lockOptions: { leaseTtlMs: 300 },
            beforeWebsiteSave: async () => {
              await new Promise((r) => setTimeout(r, 350));
              await selectActiveWebsiteForUser({ userId: user._id, websiteId: site._id });
            },
          }
        ),
      (err) => err.statusCode === 409
    );

    const siteAfterCase2 = await Website.findById(site._id).lean();
    assert.equal(siteAfterCase2.status, 'active');
  });

  it('automatically reconciles stale Website metadata via scheduler and prevents older audit_1 from overwriting newer audit_2', async () => {
    const user = await User.create({ name: 'MetaFence', email: 'metafence@example.com', password: 'Password123!' });
    await Subscription.create({
      user: user._id,
      plan: 'BUSINESS',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(Date.now() + 86400_000),
    });

    const site = await Website.create({
      user: user._id,
      name: 'Fence Site',
      url: 'https://example.com',
      normalizedUrl: 'https://example.com/',
      status: 'active',
      nextAuditAt: new Date(Date.now() + 3600_000),
    });

    const t1 = new Date(Date.now() - 20_000);
    const t2 = new Date(Date.now() - 5_000);

    // 1. Audit 1 completes cleanly at T1.
    await enqueueAuditJob({
      userId: user._id,
      websiteId: site._id,
      targetUrl: site.url,
      priority: 'high',
      priorityWeight: 10,
      nextRunAt: t1,
    });
    await Audit.updateOne({ website: site._id }, { $set: { queuedAt: t1 } });
    const claim1 = await claimNextAuditJob({ workerId: 'w1', leaseDurationMs: 30_000 });
    const audit1 = await executeClaimedAudit(
      { audit: claim1, workerId: 'w1', executionId: claim1.executionId },
      { dnsLookup: makeDns(), transport: makeTransport() }
    );

    // 2. Audit 2 (newer T2) completes AFTER Audit finalize but crashes BEFORE Website metadata update!
    await enqueueAuditJob({
      userId: user._id,
      websiteId: site._id,
      targetUrl: site.url,
      priority: 'high',
      priorityWeight: 10,
      nextRunAt: t2,
    });
    await Audit.updateOne({ website: site._id, status: 'queued' }, { $set: { queuedAt: t2 } });
    const claim2 = await claimNextAuditJob({ workerId: 'w2', leaseDurationMs: 30_000 });

    await assert.rejects(
      () =>
        executeClaimedAudit(
          { audit: claim2, workerId: 'w2', executionId: claim2.executionId },
          {
            dnsLookup: makeDns(),
            transport: makeTransport(),
            onAfterAuditFinalize: async () => {
              throw new Error('CRASH_BEFORE_WEBSITE_SYNC');
            },
          }
        ),
      /CRASH_BEFORE_WEBSITE_SYNC/
    );

    // Website metadata is stuck at latestAuditStatus: 'running' for claim2!
    const stuckSite = await Website.findById(site._id).lean();
    assert.equal(stuckSite.latestAuditStatus, 'running');

    // Scheduler cycle automatically runs bounded reconciliation and repairs Website to audit_2 cleanly.
    const scheduler = createAuditScheduler({ schedulerId: 'sched-reconcile' });
    await scheduler.runCycle();

    const repairedSite = await Website.findById(site._id).lean();
    assert.equal(repairedSite.latestAudit.toString(), claim2._id.toString());
    assert.equal(repairedSite.latestAuditStatus, 'completed');
    assert.equal(repairedSite.latestScore, (await Audit.findById(claim2._id).lean()).overallScore);

    // Reconciling repeatedly is idempotent.
    const repeated = await reconcileWebsiteAuditMetadata({ websiteId: site._id });
    assert.equal(repeated.latestAudit.toString(), claim2._id.toString());

    // Delayed audit_1 MUST NOT overwrite audit_2 metadata (even with a direct filter write).
    const staleWriteRes = await Website.updateOne(
      buildTerminalWebsiteMetadataFilter({ websiteId: site._id, audit: audit1 }),
      {
        $set: {
          latestAudit: audit1._id,
          latestAuditStatus: 'running',
          latestAuditQueuedAt: t1,
        },
      }
    );
    assert.equal(staleWriteRes.modifiedCount, 0);

    // Delayed executeClaimedAudit running update check from audit_1 cannot revert audit_2!
    await Audit.updateOne(
      { _id: audit1._id },
      { $set: { status: 'running', workerId: 'stale-w1', executionId: 'stale-exec1', lockExpiresAt: new Date(Date.now() + 10_000) } }
    );
    await Website.updateOne(
      {
        _id: site._id,
        status: 'active',
        $and: [
          { $nor: [{ latestAudit: audit1._id, latestAuditStatus: { $in: ['completed', 'failed'] } }] },
          {
            $or: [
              { latestAudit: null },
              { latestAudit: audit1._id },
              { latestAuditQueuedAt: null },
              { latestAuditQueuedAt: { $lte: t1 } },
            ],
          },
        ],
      },
      { $set: { latestAudit: audit1._id, latestAuditStatus: 'running', latestAuditQueuedAt: t1 } }
    );

    const finalSite = await Website.findById(site._id).lean();
    assert.equal(finalSite.latestAudit.toString(), claim2._id.toString());
    assert.equal(finalSite.latestAuditStatus, 'completed');

    // Only winning execution pages returned for audit2.
    const winningPages = await getWinningAuditPages({ auditId: claim2._id });
    assert.equal(winningPages.length, 1);
    assert.equal(winningPages[0].executionId, claim2.executionId);
  });

  it('enforces exact 24h fixed manual audit windows, upgrades, downgrades, boundaries, and refunds safely', async () => {
    const t0 = new Date('2026-11-26T00:00:00.000Z');
    const DAY_MS = 24 * 60 * 60 * 1000;

    // 1. Free plan (2/24h): window expiration, 24h-1ms boundary block, exact 24h boundary reset, and upgrade.
    const user = await User.create({ name: 'QuotaBoundary', email: 'qb@example.com', password: 'Password123!' });
    const sub = await Subscription.create({ user: user._id, plan: 'FREE', status: 'active', billingProvider: 'free' });
    const site = await Website.create({
      user: user._id,
      name: 'Quota Site',
      url: 'https://quota.example.com',
      normalizedUrl: 'https://quota.example.com/',
      status: 'active',
    });

    const a1 = await queueManualWebsiteAudit({ userId: user._id, websiteId: site._id }, { now: t0 });
    await Audit.updateOne({ _id: a1.id }, { $set: { status: 'completed', activeLock: null } });

    const a2 = await queueManualWebsiteAudit(
      { userId: user._id, websiteId: site._id },
      { now: new Date(t0.getTime() + 60_000) }
    );
    await Audit.updateOne({ _id: a2.id }, { $set: { status: 'completed', activeLock: null } });

    // At 24h - 1ms -> still within fixed window -> 429!
    await assert.rejects(
      () =>
        queueManualWebsiteAudit(
          { userId: user._id, websiteId: site._id },
          { now: new Date(t0.getTime() + DAY_MS - 1) }
        ),
      (err) => err.statusCode === 429
    );

    // Upgrade from Free (2/2 consumed) to Pro (limit 20) inside the active window -> immediately allows more!
    await Subscription.updateOne(
      { _id: sub._id },
      { $set: { plan: 'PRO', billingProvider: 'mock', currentPeriodEnd: new Date(t0.getTime() + 10 * DAY_MS) } }
    );
    const a3Pro = await queueManualWebsiteAudit(
      { userId: user._id, websiteId: site._id },
      { now: new Date(t0.getTime() + 120_000) }
    );
    assert.equal(a3Pro.status, 'queued');
    await Audit.updateOne({ _id: a3Pro.id }, { $set: { status: 'completed', activeLock: null } });

    // At exact 24h boundary (t0 + DAY_MS) -> fixed window resets cleanly to count = 1!
    const aReset = await queueManualWebsiteAudit(
      { userId: user._id, websiteId: site._id },
      { now: new Date(t0.getTime() + DAY_MS) }
    );
    assert.equal(aReset.status, 'queued');
    const subAfterReset = await Subscription.findById(sub._id).lean();
    assert.equal(subAfterReset.manualAuditUsage.count, 1);
    assert.equal(subAfterReset.manualAuditUsage.windowStart.getTime(), t0.getTime() + DAY_MS);
    await Audit.updateOne({ _id: aReset.id }, { $set: { status: 'completed', activeLock: null } });

    // 2. Downgrade during existing window: count = 25 on Business -> downgrade to Pro (limit 20) blocks with 429.
    const bizUser = await User.create({ name: 'DowngradeMan', email: 'dg-man@example.com', password: 'Password123!' });
    const windowNow = new Date();
    const bizSub = await Subscription.create({
      user: bizUser._id,
      plan: 'BUSINESS',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(windowNow.getTime() + 7 * DAY_MS),
      manualAuditUsage: { windowStart: windowNow, count: 25 },
    });
    const bizSite = await Website.create({
      user: bizUser._id,
      name: 'DG Site',
      url: 'https://dg.example.com',
      normalizedUrl: 'https://dg.example.com/',
      status: 'active',
    });
    // Verify Business (limit 100) still allows at count=25, then test limit=100 block + downgrade block.
    const allowedOnBiz = await queueManualWebsiteAudit(
      { userId: bizUser._id, websiteId: bizSite._id },
      { now: new Date(windowNow.getTime() + 1_000) }
    );
    assert.equal(allowedOnBiz.status, 'queued');
    await Audit.updateOne({ _id: allowedOnBiz.id }, { $set: { status: 'completed', activeLock: null } });

    await changeSubscriptionPlan({ userId: bizUser._id, targetPlanId: 'PRO' });
    await assert.rejects(
      () =>
        queueManualWebsiteAudit(
          { userId: bizUser._id, websiteId: bizSite._id },
          { now: new Date(windowNow.getTime() + 2_000) }
        ),
      (err) => err.statusCode === 429
    );

    // Confirm Business full cap 100 hits 429 at 100.
    await Subscription.updateOne(
      { _id: bizSub._id },
      { $set: { plan: 'BUSINESS', 'manualAuditUsage.count': PLANS.BUSINESS.manualAuditsPerDay } }
    );
    await assert.rejects(
      () => queueManualWebsiteAudit({ userId: bizUser._id, websiteId: bizSite._id }, { now: windowNow }),
      (err) => err.statusCode === 429
    );

    // 3. Refund on 11000 duplicate AND enqueue throw + protection against decrementing newer window!
    const refUser = await User.create({ name: 'Refund', email: 'refund@example.com', password: 'Password123!' });
    const refSub = await Subscription.create({
      user: refUser._id,
      plan: 'PRO',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(windowNow.getTime() + 7 * DAY_MS),
    });
    const refSite = await Website.create({
      user: refUser._id,
      name: 'Ref Site',
      url: 'https://ref.example.com',
      normalizedUrl: 'https://ref.example.com/',
      status: 'active',
    });

    // Refund on duplicate returned by enqueueFn -> count returns to 0!
    await assert.rejects(
      () =>
        queueManualWebsiteAudit(
          { userId: refUser._id, websiteId: refSite._id },
          {
            now: windowNow,
            enqueueFn: async () => ({ queued: false, duplicate: true, audit: null }),
          }
        ),
      (err) => err.statusCode === 409
    );
    assert.equal((await Subscription.findById(refSub._id).lean()).manualAuditUsage.count, 0);

    // Refund on enqueue throw -> count returns to 0, AND if window rolled during failure, newer window count is NOT decremented!
    const newerWindowTime = new Date(windowNow.getTime() + DAY_MS + 10_000);
    await assert.rejects(
      () =>
        queueManualWebsiteAudit(
          { userId: refUser._id, websiteId: refSite._id },
          {
            now: windowNow,
            enqueueFn: async () => {
              // Simulate a newer window already initialized concurrently before refund runs.
              await Subscription.updateOne(
                { _id: refSub._id },
                { $set: { 'manualAuditUsage.windowStart': newerWindowTime, 'manualAuditUsage.count': 1 } }
              );
              throw new Error('DB_WRITE_FAILED');
            },
          }
        ),
      /DB_WRITE_FAILED/
    );
    const newerCheck = await Subscription.findById(refSub._id).lean();
    assert.equal(newerCheck.manualAuditUsage.windowStart.getTime(), newerWindowTime.getTime());
    assert.equal(newerCheck.manualAuditUsage.count, 1);
  });

  it('immediately restores scheduler eligibility when disabled user is re-enabled or past_due subscription recovers', async () => {
    const baseNow = new Date('2026-11-26T16:00:00.000Z');

    // 1. Disabled user skipped by scheduler (+30m backoff), then admin re-enables user -> next cycle schedules immediately!
    const admin = await User.create({ name: 'Admin', email: 'admin-r@example.com', password: 'Password123!', role: 'admin' });
    const disabledUser = await User.create({ name: 'DisR', email: 'dis-r@example.com', password: 'Password123!', isActive: false });
    await Subscription.create({
      user: disabledUser._id,
      plan: 'PRO',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(baseNow.getTime() + 10 * 86400_000),
    });
    const disSite = await Website.create({
      user: disabledUser._id,
      name: 'Reactivate User Site',
      url: 'https://reactivate-u.example.com',
      normalizedUrl: 'https://reactivate-u.example.com/',
      status: 'active',
      nextAuditAt: new Date(baseNow.getTime() - 5_000),
    });

    const scheduler = createAuditScheduler({ schedulerId: 'sched-reactivate', skipBackoffMinutes: 30 });
    const skipCycle = await scheduler.runCycle({ now: baseNow });
    assert.equal(skipCycle.skipped, 1);

    const backedOffSite = await Website.findById(disSite._id).lean();
    assert.ok(backedOffSite.schedulerSkippedAt);
    assert.ok(backedOffSite.nextAuditAt.getTime() > baseNow.getTime() + 25 * 60_000);

    // Admin re-enables user -> clears schedulerSkippedAt & makes site immediately due!
    await updateUserStatus({ targetUserId: disabledUser._id.toString(), isActive: true, actingAdminId: admin._id.toString() });
    const reactivatedCycle = await scheduler.runCycle({ now: new Date(Date.now() + 2_000) });
    assert.equal(reactivatedCycle.enqueued, 1);
    assert.equal(await Audit.countDocuments({ website: disSite._id, status: 'queued' }), 1);

    // 2. past_due subscription skipped by scheduler -> user completes Business checkout -> immediately eligible!
    await Audit.deleteMany({});
    const pastDueUser = await User.create({ name: 'PastDue', email: 'pastdue@example.com', password: 'Password123!' });
    await Subscription.create({
      user: pastDueUser._id,
      plan: 'PRO',
      status: 'past_due',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(Date.now() + 5 * 86400_000),
    });
    const pdSite = await Website.create({
      user: pastDueUser._id,
      name: 'Past Due Site',
      url: 'https://pastdue.example.com',
      normalizedUrl: 'https://pastdue.example.com/',
      status: 'active',
      nextAuditAt: new Date(baseNow.getTime() - 5_000),
    });

    const skipSubCycle = await scheduler.runCycle({ now: baseNow });
    assert.equal(skipSubCycle.skipped, 1);
    const pdBackedOff = await Website.findById(pdSite._id).lean();
    assert.ok(pdBackedOff.schedulerSkippedAt);

    // Recover subscription via verified payment activation (Business upgrade).
    const provider = getBillingProvider();
    assert.ok(provider);
    const checkout = await initiateCheckout({ userId: pastDueUser._id, planId: 'BUSINESS' });
    await completeMockCheckout({ userId: pastDueUser._id, orderId: checkout.orderId, outcome: 'success' });

    const pdReady = await Website.findById(pdSite._id).lean();
    assert.equal(pdReady.schedulerSkippedAt, null);
    assert.equal(pdReady.auditFrequencyMinutes, 15);

    const recoveredCycle = await scheduler.runCycle({ now: new Date(Date.now() + 5_000) });
    assert.equal(recoveredCycle.enqueued, 1);
    const createdBizAudit = await Audit.findOne({ website: pdSite._id }).lean();
    assert.equal(createdBizAudit.priority, 'high');
    assert.equal(createdBizAudit.priorityWeight, 10);
  });
});
