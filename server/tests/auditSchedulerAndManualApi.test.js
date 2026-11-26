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
const { createAuditScheduler } = await import('../jobs/auditScheduler.js');
const { Audit } = await import('../models/Audit.js');
const { SchedulerLock } = await import('../models/SchedulerLock.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');
const { startAuditRuntime, stopAuditRuntime, getAuditRuntimeState } = await import(
  '../services/audits/auditRuntime.js'
);

const VALID_PASSWORD = 'Password123!';

const registerUser = async (email, name = 'Scheduler Tester') => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: VALID_PASSWORD,
  });
  assert.equal(res.status, 201);
  return { user: res.body.user, accessToken: res.body.accessToken };
};

describe('Phase 4D — Audit Scheduler, Multi-Instance Lock, Runtime & Manual Trigger API', () => {
  let mongoServer;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await connectDB(mongoServer.getUri());
    await Audit.init();
    await SchedulerLock.init();
  });

  beforeEach(async () => {
    await stopAuditRuntime({ graceMs: 100 });
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
      Audit.deleteMany({}),
      SchedulerLock.deleteMany({}),
    ]);
  });

  after(async () => {
    await stopAuditRuntime({ graceMs: 100 });
    await disconnectDB();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  it('schedules Free (24h), Pro (1h), Business (15m + high priority) and excludes paused/disabled websites', async () => {
    const dueNow = new Date('2026-11-26T10:00:00.000Z');
    const pastDue = new Date(dueNow.getTime() - 60_000);

    const freeUser = await User.create({ name: 'Free', email: 'free-s@example.com', password: VALID_PASSWORD });
    const proUser = await User.create({ name: 'Pro', email: 'pro-s@example.com', password: VALID_PASSWORD });
    const bizUser = await User.create({ name: 'Biz', email: 'biz-s@example.com', password: VALID_PASSWORD });
    const disUser = await User.create({ name: 'Dis', email: 'dis-s@example.com', password: VALID_PASSWORD, isActive: false });

    await Subscription.insertMany([
      { user: freeUser._id, plan: 'FREE', status: 'active', billingProvider: 'free' },
      { user: proUser._id, plan: 'PRO', status: 'active', billingProvider: 'mock', currentPeriodEnd: new Date(dueNow.getTime() + 86400_000) },
      { user: bizUser._id, plan: 'BUSINESS', status: 'active', billingProvider: 'mock', currentPeriodEnd: new Date(dueNow.getTime() + 86400_000) },
      { user: disUser._id, plan: 'PRO', status: 'active', billingProvider: 'mock', currentPeriodEnd: new Date(dueNow.getTime() + 86400_000) },
    ]);

    const freeSite = await Website.create({ user: freeUser._id, name: 'Free Site', url: 'https://free.example.com', normalizedUrl: 'https://free.example.com/', status: 'active', nextAuditAt: pastDue });
    const proSite = await Website.create({ user: proUser._id, name: 'Pro Site', url: 'https://pro.example.com', normalizedUrl: 'https://pro.example.com/', status: 'active', nextAuditAt: pastDue });
    const bizSite = await Website.create({ user: bizUser._id, name: 'Biz Site', url: 'https://biz.example.com', normalizedUrl: 'https://biz.example.com/', status: 'active', nextAuditAt: pastDue });
    const pausedSite = await Website.create({ user: proUser._id, name: 'Paused', url: 'https://paused.example.com', normalizedUrl: 'https://paused.example.com/', status: 'paused', nextAuditAt: null });
    await Website.create({ user: disUser._id, name: 'Disabled', url: 'https://dis.example.com', normalizedUrl: 'https://dis.example.com/', status: 'active', nextAuditAt: pastDue });

    const scheduler = createAuditScheduler({ schedulerId: 'sched-1' });
    const cycleResult = await scheduler.runCycle({ now: dueNow });

    assert.equal(cycleResult.acquired, true);
    assert.equal(cycleResult.enqueued, 3);
    assert.equal(cycleResult.skipped, 1);

    const [aFree, aPro, aBiz, aPaused] = await Promise.all([
      Audit.findOne({ website: freeSite._id }).lean(),
      Audit.findOne({ website: proSite._id }).lean(),
      Audit.findOne({ website: bizSite._id }).lean(),
      Audit.findOne({ website: pausedSite._id }).lean(),
    ]);

    assert.equal(aFree.priority, 'normal');
    assert.equal(aPro.priority, 'normal');
    assert.equal(aBiz.priority, 'high');
    assert.equal(aBiz.priorityWeight, 10);
    assert.equal(aPaused, null);

    const [uFree, uPro, uBiz] = await Promise.all([
      Website.findById(freeSite._id).lean(),
      Website.findById(proSite._id).lean(),
      Website.findById(bizSite._id).lean(),
    ]);

    assert.equal(uFree.auditFrequencyMinutes, 1440);
    assert.ok(uFree.nextAuditAt.getTime() >= dueNow.getTime() + 1440 * 60_000);
    assert.ok(uFree.nextAuditAt.getTime() <= dueNow.getTime() + 1440 * 60_000 + 5_000);
    assert.equal(uPro.auditFrequencyMinutes, 60);
    assert.ok(uPro.nextAuditAt.getTime() >= dueNow.getTime() + 60 * 60_000);
    assert.ok(uPro.nextAuditAt.getTime() <= dueNow.getTime() + 60 * 60_000 + 5_000);
    assert.equal(uBiz.auditFrequencyMinutes, 15);
    assert.ok(uBiz.nextAuditAt.getTime() >= dueNow.getTime() + 15 * 60_000);
    assert.ok(uBiz.nextAuditAt.getTime() <= dueNow.getTime() + 15 * 60_000 + 5_000);
  });

  it('prevents concurrent duplicate scheduling across two scheduler instances and handles expired subscriptions & plan transitions', async () => {
    const dueNow = new Date('2026-11-26T12:00:00.000Z');
    const pastDue = new Date(dueNow.getTime() - 60_000);

    const user = await User.create({ name: 'Multi', email: 'multi@example.com', password: VALID_PASSWORD });
    await Subscription.create({
      user: user._id,
      plan: 'PRO',
      status: 'active',
      billingProvider: 'mock',
      currentPeriodEnd: new Date(dueNow.getTime() + 86400_000),
    });

    const site = await Website.create({
      user: user._id,
      name: 'Multi Site',
      url: 'https://multi.example.com',
      normalizedUrl: 'https://multi.example.com/',
      status: 'active',
      nextAuditAt: pastDue,
    });

    const schedA = createAuditScheduler({ schedulerId: 'sched-a', leaseDurationMs: 30_000 });
    const schedB = createAuditScheduler({ schedulerId: 'sched-b', leaseDurationMs: 30_000 });

    const [resA, resB] = await Promise.all([
      schedA.runCycle({ now: dueNow }),
      schedB.runCycle({ now: dueNow }),
    ]);

    const acquiredCount = [resA.acquired, resB.acquired].filter(Boolean).length;
    assert.equal(acquiredCount, 1);
    assert.equal(await Audit.countDocuments({ website: site._id }), 1);

    // Duplicate prevention: running again while active audit exists does not create a second Audit.
    await Website.updateOne({ _id: site._id }, { $set: { nextAuditAt: pastDue } });
    const dupCycle = await schedA.runCycle({ now: dueNow });
    assert.equal(dupCycle.duplicates, 1);
    assert.equal(dupCycle.enqueued, 0);
    assert.equal(await Audit.countDocuments({ website: site._id }), 1);

    // Clear active audit and test expired subscription transition + upgrade transition.
    await Audit.deleteMany({});
    await Subscription.updateOne(
      { user: user._id },
      { $set: { plan: 'BUSINESS', currentPeriodEnd: new Date(Date.now() - 10_000) } }
    );
    await Website.updateOne({ _id: site._id }, { $set: { nextAuditAt: pastDue, auditFrequencyMinutes: 15 } });
    await schedA.runCycle({ now: dueNow });

    const syncedSite = await Website.findById(site._id).lean();
    assert.equal(syncedSite.auditFrequencyMinutes, 1440);
    const expiredAudit = await Audit.findOne({ website: site._id }).lean();
    assert.equal(expiredAudit.priority, 'normal');
  });

  it('enforces auth, ownership, active status, conflict protection, and safe DTO on POST /api/websites/:id/audits', async () => {
    const owner = await registerUser('manual-owner@example.com', 'Manual Owner');
    const other = await registerUser('manual-other@example.com', 'Manual Other');

    const site = await Website.create({
      user: owner.user.id,
      name: 'Manual Target',
      url: 'https://manual.example.com',
      normalizedUrl: 'https://manual.example.com/',
      status: 'active',
    });

    // 1. Unauthenticated rejected.
    const unauthRes = await request(app).post(`/api/websites/${site._id}/audits`);
    assert.equal(unauthRes.status, 401);

    // 2. Non-owner rejected.
    const nonOwnerRes = await request(app)
      .post(`/api/websites/${site._id}/audits`)
      .set('Authorization', `Bearer ${other.accessToken}`);
    assert.equal(nonOwnerRes.status, 404);

    // 3. Valid trigger queues audit cleanly with 202 and hides worker-only fields.
    const triggerRes = await request(app)
      .post(`/api/websites/${site._id}/audits`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(triggerRes.status, 202);
    assert.equal(triggerRes.body.success, true);
    assert.equal(triggerRes.body.audit.status, 'queued');
    assert.equal(triggerRes.body.audit.triggerType, 'manual');
    assert.equal(triggerRes.body.audit.workerId, undefined);
    assert.equal(triggerRes.body.audit.lockedAt, undefined);
    assert.equal(triggerRes.body.audit.lockExpiresAt, undefined);
    assert.equal(triggerRes.body.audit.activeLock, undefined);

    // 4. Duplicate active audit returns 409.
    const dupRes = await request(app)
      .post(`/api/websites/${site._id}/audits`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(dupRes.status, 409);

    // 5. Paused website rejected cleanly.
    await Audit.deleteMany({ website: site._id });
    await Website.updateOne({ _id: site._id }, { $set: { status: 'paused', pausedReason: 'user_paused' } });
    const pausedRes = await request(app)
      .post(`/api/websites/${site._id}/audits`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    assert.equal(pausedRes.status, 409);
  });

  it('prevents duplicate runtime startup in same process and shuts down cleanly', async () => {
    const first = startAuditRuntime({
      workerOptions: { pollIntervalMs: 60_000 },
      schedulerOptions: { cronExpression: '0 0 * * *' },
    });
    assert.equal(first.alreadyRunning, false);
    assert.equal(getAuditRuntimeState().isRunning, true);

    const second = startAuditRuntime();
    assert.equal(second.alreadyRunning, true);

    const stopRes = await stopAuditRuntime({ graceMs: 500 });
    assert.equal(stopRes.stopped, true);
    assert.equal(getAuditRuntimeState().isRunning, false);
  });
});
