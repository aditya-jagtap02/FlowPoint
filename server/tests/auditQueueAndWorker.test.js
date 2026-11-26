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
const { deleteWebsite } = await import('../services/websites/websiteService.js');
const {
  assertWorkerOwnsAudit,
  claimNextAuditJob,
  computeRetryDelayMs,
  enqueueAuditJob,
  renewAuditLease,
} = await import('../workers/auditQueueService.js');
const { createAuditWorker } = await import('../workers/auditWorker.js');

const PUBLIC_IPV4 = '93.184.216.34';
const makeDns = () => async () => [{ address: PUBLIC_IPV4, family: 4 }];

const HEALTHY_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Background Audit Worker Verified Page</title>
    <meta name="description" content="Valid page used for automated background audit queue and worker execution verification.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="canonical" href="https://example.com/">
  </head>
  <body>
    <h1>Audit Worker Target</h1>
    <img src="/logo.png" alt="Logo" width="120" height="40">
  </body>
</html>`;

const makeTransport = (overrides = {}) => async ({ parsedUrl }) => {
  const url = parsedUrl.normalizedUrl;
  if (overrides[url]) {
    return typeof overrides[url] === 'function' ? overrides[url]() : overrides[url];
  }
  if (url.endsWith('/robots.txt')) {
    return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('User-agent: *\nAllow: /\n') };
  }
  if (url.endsWith('/sitemap.xml')) {
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  }
  return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(HEALTHY_HTML) };
};

const createTestFixtures = async ({
  email = 'worker@example.com',
  plan = 'FREE',
  siteUrl = 'https://example.com',
  websiteStatus = 'active',
  isActiveUser = true,
} = {}) => {
  const user = await User.create({
    name: 'Worker Tester',
    email,
    password: 'Password123!',
    isActive: isActiveUser,
  });

  await Subscription.create({
    user: user._id,
    plan,
    status: 'active',
    billingProvider: plan === 'FREE' ? 'free' : 'mock',
    currentPeriodStart: new Date(),
    currentPeriodEnd: plan === 'FREE' ? null : new Date(Date.now() + 7 * 86400 * 1000),
  });

  const website = await Website.create({
    user: user._id,
    name: 'Test Site',
    url: siteUrl,
    normalizedUrl: `${siteUrl}/`,
    status: websiteStatus,
  });

  return { user, website };
};

describe('Phase 4D — Audit Queue, Workers, Leases, Retries & Shutdown', () => {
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

  it('prevents duplicate active audits, atomically claims across competing workers, and orders priority with fairness', async () => {
    const f1 = await createTestFixtures({ email: 'u1@example.com', plan: 'FREE', siteUrl: 'https://free-1.example.com' });
    const f2 = await createTestFixtures({ email: 'u2@example.com', plan: 'BUSINESS', siteUrl: 'https://biz-1.example.com' });
    const f3 = await createTestFixtures({ email: 'u3@example.com', plan: 'PRO', siteUrl: 'https://pro-1.example.com' });

    const firstEnqueue = await enqueueAuditJob({
      userId: f1.user._id,
      websiteId: f1.website._id,
      targetUrl: f1.website.url,
      priority: 'normal',
      priorityWeight: 1,
      nextRunAt: new Date(Date.now() - 10_000),
    });
    assert.equal(firstEnqueue.queued, true);

    const dupEnqueue = await enqueueAuditJob({
      userId: f1.user._id,
      websiteId: f1.website._id,
      targetUrl: f1.website.url,
    });
    assert.equal(dupEnqueue.queued, false);
    assert.equal(dupEnqueue.duplicate, true);

    // Enqueue higher-priority Business job AFTER normal job.
    await enqueueAuditJob({
      userId: f2.user._id,
      websiteId: f2.website._id,
      targetUrl: f2.website.url,
      priority: 'high',
      priorityWeight: 10,
      nextRunAt: new Date(),
    });

    // Competing claims on single top Business job + Free job: two concurrent claims must claim distinct docs.
    const [claimA, claimB] = await Promise.all([
      claimNextAuditJob({ workerId: 'worker-a', leaseDurationMs: 10_000 }),
      claimNextAuditJob({ workerId: 'worker-b', leaseDurationMs: 10_000 }),
    ]);

    const claimedIds = [claimA?._id.toString(), claimB?._id.toString()].filter(Boolean);
    assert.equal(claimedIds.length, 2);
    assert.notEqual(claimedIds[0], claimedIds[1]);
    // At least one got the Business high-priority job first (race could give A or B depending on scheduling, total set includes both).
    const priorities = [claimA.priority, claimB.priority].sort();
    assert.deepEqual(priorities, ['high', 'normal']);

    // Verify fairness rescue when highStreak >= limit for normal jobs.
    await enqueueAuditJob({
      userId: f3.user._id,
      websiteId: f3.website._id,
      targetUrl: f3.website.url,
      priority: 'normal',
      priorityWeight: 1,
    });
    const f4 = await createTestFixtures({ email: 'u4@example.com', plan: 'BUSINESS', siteUrl: 'https://biz-2.example.com' });
    await enqueueAuditJob({
      userId: f4.user._id,
      websiteId: f4.website._id,
      targetUrl: f4.website.url,
      priority: 'high',
      priorityWeight: 10,
    });

    const fairClaim = await claimNextAuditJob({
      workerId: 'worker-fair',
      highPriorityStreak: 3,
      fairnessHighStreakLimit: 3,
    });
    assert.equal(fairClaim.priority, 'normal');
  });

  it('recovers expired leases and prevents stale workers from renewing or overwriting newer worker results', async () => {
    const { user, website } = await createTestFixtures({ email: 'lease@example.com', plan: 'BUSINESS' });
    const now = new Date();

    const { audit } = await enqueueAuditJob({
      userId: user._id,
      websiteId: website._id,
      targetUrl: website.url,
      priority: 'high',
      priorityWeight: 10,
      nextRunAt: new Date(now.getTime() - 2_000),
    });

    // Worker A claims with an already-short lease and stalls.
    const claimA = await claimNextAuditJob({
      workerId: 'worker-stale',
      leaseDurationMs: 50,
      now: new Date(now.getTime() - 500),
    });
    assert.equal(claimA.workerId, 'worker-stale');
    assert.equal(claimA.attempts, 1);

    // Non-owner worker cannot renew worker-stale's lease.
    const invalidRenew = await renewAuditLease({
      auditId: audit._id,
      workerId: 'worker-other',
      leaseDurationMs: 5_000,
    });
    assert.equal(invalidRenew, null);

    // Worker B recovers expired lease and completes audit cleanly.
    const workerB = createAuditWorker({
      workerId: 'worker-fresh',
      crawlDeps: { dnsLookup: makeDns(), transport: makeTransport() },
    });
    const runB = await workerB.runOnce();
    assert.equal(runB.processed, true);
    assert.equal(runB.status, 'completed');

    // Stale worker check throws WORKER_OWNERSHIP_LOST and cannot renew or overwrite.
    await assert.rejects(
      () => assertWorkerOwnsAudit({ auditId: audit._id, workerId: 'worker-stale' }),
      (err) => err.code === 'WORKER_OWNERSHIP_LOST'
    );

    const savedAudit = await Audit.findById(audit._id).lean();
    assert.equal(savedAudit.status, 'completed');
    assert.equal(savedAudit.attempts, 2);
  });

  it('renews lease via periodic heartbeat during long-running audits and supports graceful shutdown', async () => {
    const { user, website } = await createTestFixtures({ email: 'hb@example.com', plan: 'PRO' });

    const { audit } = await enqueueAuditJob({
      userId: user._id,
      websiteId: website._id,
      targetUrl: website.url,
    });

    let sawRenewedLease = false;
    const worker = createAuditWorker({
      workerId: 'worker-hb',
      leaseDurationMs: 400,
      heartbeatIntervalMs: 50,
      pollIntervalMs: 30,
      crawlDeps: {
        dnsLookup: makeDns(),
        transport: async (opts) => {
          if (opts.parsedUrl.normalizedUrl === 'https://example.com/') {
            await new Promise((r) => setTimeout(r, 150));
            const currentDoc = await Audit.findById(audit._id).lean();
            if (currentDoc.heartbeatAt > currentDoc.lockedAt) {
              sawRenewedLease = true;
            }
          }
          return makeTransport()(opts);
        },
      },
    });

    const jobPromise = worker.runOnce();
    // Request graceful shutdown while job is still running: it must drain active job safely.
    await new Promise((r) => setTimeout(r, 25));
    const stopResult = await worker.stop({ graceMs: 2_000 });
    const runOutcome = await jobPromise;

    assert.equal(stopResult.drained, true);
    assert.equal(runOutcome.status, 'completed');
    assert.equal(sawRenewedLease, true);

    // Calling runOnce after stop rejects claiming new work.
    const postStop = await worker.runOnce();
    assert.equal(postStop.reason, 'shutting_down');
  });

  it('enforces subscription recheck, disabled users, paused websites, deleted websites, and retry/failure classification', async () => {
    // 1. Expired Business subscription syncs down to Free during worker recheck (paused excess site!).
    const expiredBiz = await createTestFixtures({ email: 'expired@example.com', plan: 'BUSINESS', siteUrl: 'https://site1.example.com' });
    const site2 = await Website.create({
      user: expiredBiz.user._id,
      name: 'Excess Site',
      url: 'https://site2.example.com',
      normalizedUrl: 'https://site2.example.com/',
      status: 'active',
    });
    await Subscription.updateOne(
      { user: expiredBiz.user._id },
      { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } }
    );
    await enqueueAuditJob({
      userId: expiredBiz.user._id,
      websiteId: site2._id,
      targetUrl: site2.url,
      priority: 'high',
      priorityWeight: 10,
    });

    const worker = createAuditWorker({
      workerId: 'worker-checks',
      backoffConfig: { baseBackoffMs: 10, maxBackoffMs: 50, jitterRatio: 0 },
      crawlDeps: { dnsLookup: makeDns(), transport: makeTransport() },
    });

    const resExpired = await worker.runOnce();
    assert.equal(resExpired.status, 'failed');
    assert.equal(resExpired.audit.error.code, 'WEBSITE_PAUSED');

    // 2. Disabled user fails non-retryably on attempt 1.
    const disabledFix = await createTestFixtures({
      email: 'disabled@example.com',
      isActiveUser: false,
      siteUrl: 'https://disabled.example.com',
    });
    await enqueueAuditJob({
      userId: disabledFix.user._id,
      websiteId: disabledFix.website._id,
      targetUrl: disabledFix.website.url,
    });
    const resDisabled = await worker.runOnce();
    assert.equal(resDisabled.status, 'failed');
    assert.equal(resDisabled.audit.error.code, 'USER_DISABLED');

    // 3. Deleted website fails cleanly without crashing worker + cascades audit deletion on deleteWebsite.
    const deletedFix = await createTestFixtures({ email: 'del@example.com', siteUrl: 'https://del.example.com' });
    await enqueueAuditJob({
      userId: deletedFix.user._id,
      websiteId: deletedFix.website._id,
      targetUrl: deletedFix.website.url,
    });
    await Website.deleteOne({ _id: deletedFix.website._id });
    const resDeleted = await worker.runOnce();
    assert.equal(resDeleted.status, 'failed');
    assert.equal(resDeleted.audit.error.code, 'WEBSITE_NOT_FOUND');

    // Verify deleteWebsite cascade removes Audit & AuditPage records.
    const cascadeFix = await createTestFixtures({ email: 'cascade@example.com', siteUrl: 'https://cascade.example.com' });
    await enqueueAuditJob({
      userId: cascadeFix.user._id,
      websiteId: cascadeFix.website._id,
      targetUrl: cascadeFix.website.url,
    });
    await worker.runOnce();
    assert.equal(await Audit.countDocuments({ website: cascadeFix.website._id }), 1);
    assert.equal(await AuditPage.countDocuments({ website: cascadeFix.website._id }), 1);
    await deleteWebsite({ userId: cascadeFix.user._id, websiteId: cascadeFix.website._id });
    assert.equal(await Audit.countDocuments({ website: cascadeFix.website._id }), 0);
    assert.equal(await AuditPage.countDocuments({ website: cascadeFix.website._id }), 0);

    // 4. Non-retryable HTTP 404 fails immediately without retries.
    const notFoundFix = await createTestFixtures({ email: '404@example.com', siteUrl: 'https://nf.example.com' });
    await enqueueAuditJob({
      userId: notFoundFix.user._id,
      websiteId: notFoundFix.website._id,
      targetUrl: notFoundFix.website.url,
    });
    const worker404 = createAuditWorker({
      workerId: 'worker-404',
      crawlDeps: {
        dnsLookup: makeDns(),
        transport: makeTransport({
          'https://nf.example.com/': { status: 404, headers: { 'content-type': 'text/html' }, body: 'Not found' },
        }),
      },
    });
    const res404 = await worker404.runOnce();
    assert.equal(res404.status, 'failed');
    assert.equal(res404.audit.attempts, 1);
    assert.equal(res404.audit.error.code, 'HTTP_404');

    // 5. Retryable HTTP 503 retries up to maxAttempts (3) with backoff and marks exhausted as failed.
    const retryFix = await createTestFixtures({ email: '503@example.com', siteUrl: 'https://retry.example.com' });
    await enqueueAuditJob({
      userId: retryFix.user._id,
      websiteId: retryFix.website._id,
      targetUrl: retryFix.website.url,
      maxAttempts: 3,
    });
    const worker503 = createAuditWorker({
      workerId: 'worker-503',
      backoffConfig: { baseBackoffMs: 1, maxBackoffMs: 5, jitterRatio: 0 },
      crawlDeps: {
        dnsLookup: makeDns(),
        transport: makeTransport({
          'https://retry.example.com/': { status: 503, headers: { 'content-type': 'text/html' }, body: 'Unavailable' },
        }),
      },
    });

    const attempt1 = await worker503.runOnce();
    assert.equal(attempt1.status, 'retried');
    assert.equal(attempt1.audit.status, 'queued');
    assert.equal(attempt1.audit.attempts, 1);

    await new Promise((r) => setTimeout(r, 15));
    const attempt2 = await worker503.runOnce();
    assert.equal(attempt2.status, 'retried');
    assert.equal(attempt2.audit.attempts, 2);

    await new Promise((r) => setTimeout(r, 15));
    const attempt3 = await worker503.runOnce();
    assert.equal(attempt3.status, 'failed');
    assert.equal(attempt3.audit.status, 'failed');
    assert.equal(attempt3.audit.attempts, 3);
    assert.equal(attempt3.audit.error.code, 'HTTP_503');

    // Exponential backoff calculation check.
    assert.equal(
      computeRetryDelayMs(2, { baseBackoffMs: 1000, maxBackoffMs: 10000, jitterRatio: 0 }),
      2000
    );
  });
});
