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
const { getBillingProvider } = await import('../services/billing/providerFactory.js');
const {
  acquireUserQuotaLock,
  releaseUserQuotaLock,
} = await import('../utils/quotaLock.js');
const { default: User } = await import('../models/User.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: Payment } = await import('../models/Payment.js');
const { default: Website } = await import('../models/Website.js');

const VALID_PASSWORD = 'Password123!';
const PUBLIC_IPV4 = '93.184.216.34';

// Controlled DNS fixture with tiny async delay to widen concurrent scheduling windows in tests.
const testDnsLookup = async (hostname) => {
  await new Promise((resolve) => setTimeout(resolve, 15));
  if (hostname === 'private-dns.example.com') {
    return [{ address: '10.0.0.25', family: 4 }];
  }
  if (hostname === 'nat64-public.example.com') {
    return [
      { address: '64:ff9b::ac42:308', family: 6 },
      { address: '64:ff9b::a29f:8f0c', family: 6 },
      { address: '162.159.143.12', family: 4 },
      { address: '172.66.3.8', family: 4 },
    ];
  }
  if (hostname === 'nat64-private.example.com') {
    return [
      { address: '162.159.143.12', family: 4 },
      { address: '64:ff9b::10.0.0.5', family: 6 },
    ];
  }
  return [{ address: PUBLIC_IPV4, family: 4 }];
};

const registerUser = async (email, name = 'Website Tester') => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: VALID_PASSWORD,
  });
  assert.equal(res.status, 201);
  return {
    user: res.body.user,
    accessToken: res.body.accessToken,
  };
};

const upgradeUserPlan = async (accessToken, plan, paymentId) => {
  const provider = getBillingProvider();
  const checkoutRes = await request(app)
    .post('/api/billing/checkout')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ plan });
  assert.equal(checkoutRes.status, 201);
  const { orderId } = checkoutRes.body.checkout;

  const verifyRes = await request(app)
    .post('/api/billing/verify')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({
      orderId,
      paymentId,
      signature: provider.signPayment({ orderId, paymentId }),
    });
  assert.equal(verifyRes.status, 200);
};

describe('Phase 4B — Website Models & Management API', () => {
  let mongod;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
    app.locals.ssrfDnsLookup = testDnsLookup;
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Payment.deleteMany({}),
      Website.deleteMany({}),
    ]);
  });

  after(async () => {
    delete app.locals.ssrfDnsLookup;
    await disconnectDB();
    if (mongod) {
      await mongod.stop();
    }
  });

  it('rejects unauthenticated requests and invalid website ObjectId parameters', async () => {
    const fakeId = '507f1f77bcf86cd799439011';
    const unauthChecks = await Promise.all([
      request(app).get('/api/websites'),
      request(app).post('/api/websites').send({ name: 'Test', url: 'https://example.com' }),
      request(app).get(`/api/websites/${fakeId}`),
      request(app).patch(`/api/websites/${fakeId}`).send({ name: 'Renamed' }),
      request(app).patch(`/api/websites/${fakeId}/pause`),
      request(app).patch(`/api/websites/${fakeId}/resume`),
      request(app).delete(`/api/websites/${fakeId}`),
    ]);
    for (const res of unauthChecks) {
      assert.equal(res.status, 401);
    }

    const { accessToken } = await registerUser('badid@example.com');
    const badId = 'not-an-object-id';
    const badIdChecks = await Promise.all([
      request(app).get(`/api/websites/${badId}`).set('Authorization', `Bearer ${accessToken}`),
      request(app)
        .patch(`/api/websites/${badId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Renamed' }),
      request(app)
        .patch(`/api/websites/${badId}/pause`)
        .set('Authorization', `Bearer ${accessToken}`),
      request(app)
        .patch(`/api/websites/${badId}/resume`)
        .set('Authorization', `Bearer ${accessToken}`),
      request(app).delete(`/api/websites/${badId}`).set('Authorization', `Bearer ${accessToken}`),
    ]);
    for (const res of badIdChecks) {
      assert.equal(res.status, 400);
    }
  });

  it('validates website name, SSRF-unsafe URLs, and rejects protected fields on create/update', async () => {
    const { accessToken } = await registerUser('validate@example.com');

    const shortNameRes = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'A', url: 'https://valid.example.com' });
    assert.equal(shortNameRes.status, 400);

    for (const badUrl of [
      'file:///etc/passwd',
      'http://localhost/',
      'http://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'https://private-dns.example.com/',
      'https://nat64-private.example.com/',
      'https://user:pass@valid.example.com/',
    ]) {
      const ssrfRes = await request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Blocked Site', url: badUrl });
      assert.equal(ssrfRes.status, 400, `Expected 400 for ${badUrl}`);
    }

    for (const protectedPayload of [
      { name: 'Tampered', url: 'https://a.example.com', user: '507f1f77bcf86cd799439011' },
      { name: 'Tampered', url: 'https://a.example.com', auditFrequencyMinutes: 15 },
      { name: 'Tampered', url: 'https://a.example.com', nextAuditAt: new Date().toISOString() },
      { name: 'Tampered', url: 'https://a.example.com', latestScore: 100 },
      { name: 'Tampered', url: 'https://a.example.com', latestAudit: '507f1f77bcf86cd799439011' },
      { name: 'Tampered', url: 'https://a.example.com', crawlConfig: { maxPages: 50 } },
      { name: 'Tampered', url: 'https://a.example.com', subscription: 'BUSINESS' },
      { name: 'Tampered', url: 'https://a.example.com', plan: 'BUSINESS' },
    ]) {
      const res = await request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(protectedPayload);
      assert.equal(res.status, 400);
    }

    const created = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Valid Site', url: 'https://valid.example.com' });
    assert.equal(created.status, 201);

    const proUser = await registerUser('nat64@example.com', 'NAT64 User');
    await upgradeUserPlan(proUser.accessToken, 'PRO', 'pay_nat64_pro');
    const nat64Created = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${proUser.accessToken}`)
      .send({ name: 'NAT64 Public Site', url: 'https://nat64-public.example.com/' });
    assert.equal(nat64Created.status, 201);
    assert.equal(nat64Created.body.website.url, 'https://nat64-public.example.com/');

    const patchTamper = await request(app)
      .patch(`/api/websites/${created.body.website.id}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Updated', auditFrequencyMinutes: 15 });
    assert.equal(patchTamper.status, 400);
  });

  it('normalizes URLs for duplicate detection while preserving meaningful paths, queries, and cross-user isolation', async () => {
    const user1 = await registerUser('norm1@example.com', 'User One');
    const user2 = await registerUser('norm2@example.com', 'User Two');
    await upgradeUserPlan(user1.accessToken, 'PRO', 'pay_norm_pro');

    const site1 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({ name: 'Blog Trailing', url: 'HTTPS://Example.COM:443/blog/?page=1#top' });
    assert.equal(site1.status, 201);
    assert.equal(site1.body.website.url, 'https://example.com/blog?page=1');

    const dupRes = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({ name: 'Blog Dup', url: 'https://example.com/blog/?page=1#other' });
    assert.equal(dupRes.status, 409);

    const diffQuery = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({ name: 'Blog Page 2', url: 'https://example.com/blog?page=2' });
    assert.equal(diffQuery.status, 201);

    const diffPath = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({ name: 'Docs', url: 'https://example.com/docs' });
    assert.equal(diffPath.status, 201);

    const crossUserSameUrl = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${user2.accessToken}`)
      .send({ name: 'User 2 Blog', url: 'https://example.com/blog?page=1' });
    assert.equal(crossUserSameUrl.status, 201);
  });

  it('enforces Free, Pro, and Business limits and derives plan audit frequencies', async () => {
    const freeUser = await registerUser('free.limit@example.com');
    const freeSite1 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${freeUser.accessToken}`)
      .send({ name: 'Free Site', url: 'https://free1.example.com' });
    assert.equal(freeSite1.status, 201);
    assert.equal(freeSite1.body.website.auditFrequencyMinutes, 1440);
    assert.ok(freeSite1.body.website.nextAuditAt);

    await request(app)
      .patch(`/api/websites/${freeSite1.body.website.id}/pause`)
      .set('Authorization', `Bearer ${freeUser.accessToken}`);

    const freeSite2 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${freeUser.accessToken}`)
      .send({ name: 'Free Blocked', url: 'https://free2.example.com' });
    assert.equal(freeSite2.status, 403);

    const proUser = await registerUser('pro.limit@example.com');
    await upgradeUserPlan(proUser.accessToken, 'PRO', 'pay_pro_10');

    for (let i = 1; i <= 10; i += 1) {
      const res = await request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${proUser.accessToken}`)
        .send({ name: `Pro Site ${i}`, url: `https://pro${i}.example.com` });
      assert.equal(res.status, 201);
      assert.equal(res.body.website.auditFrequencyMinutes, 60);
    }

    const proSite11 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${proUser.accessToken}`)
      .send({ name: 'Pro Blocked 11', url: 'https://pro11.example.com' });
    assert.equal(proSite11.status, 403);

    const bizUser = await registerUser('biz.limit@example.com');
    await upgradeUserPlan(bizUser.accessToken, 'BUSINESS', 'pay_biz_unlim');

    for (let i = 1; i <= 12; i += 1) {
      const res = await request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${bizUser.accessToken}`)
        .send({ name: `Biz Site ${i}`, url: `https://biz${i}.example.com` });
      assert.equal(res.status, 201);
      assert.equal(res.body.website.auditFrequencyMinutes, 15);
    }
  });

  it('prevents concurrent Free and Pro website creation races and releases lock on failed creation', async () => {
    // 1. Concurrent Free-plan creation with different URLs -> strictly 1 succeeds in DB.
    const freeUser = await registerUser('concurrent.free@example.com');
    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${freeUser.accessToken}`)
        .send({ name: 'Race A', url: 'https://race-a.example.com' }),
      request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${freeUser.accessToken}`)
        .send({ name: 'Race B', url: 'https://race-b.example.com' }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 403]);
    assert.equal(await Website.countDocuments({ user: freeUser.user.id }), 1);

    // 2. Concurrent Pro-plan creation at quota boundary (9 existing + 3 concurrent requests -> 10 total).
    const proUser = await registerUser('concurrent.pro@example.com');
    await upgradeUserPlan(proUser.accessToken, 'PRO', 'pay_conc_pro');

    await Website.insertMany(
      Array.from({ length: 9 }, (_, i) => ({
        user: proUser.user.id,
        name: `Existing ${i + 1}`,
        url: `https://existing${i + 1}.example.com`,
        status: 'active',
        auditFrequencyMinutes: 60,
      }))
    );

    const boundaryResults = await Promise.all([
      request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${proUser.accessToken}`)
        .send({ name: 'Boundary 10', url: 'https://boundary1.example.com' }),
      request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${proUser.accessToken}`)
        .send({ name: 'Boundary 11', url: 'https://boundary2.example.com' }),
      request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${proUser.accessToken}`)
        .send({ name: 'Boundary 12', url: 'https://boundary3.example.com' }),
    ]);

    const boundaryStatuses = boundaryResults.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(boundaryStatuses, [201, 403, 403]);
    assert.equal(await Website.countDocuments({ user: proUser.user.id }), 10);

    // 3. Failed URL validation releases lock cleanly so subsequent valid request succeeds.
    const cleanUser = await registerUser('lock.release@example.com');
    const failedCreate = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${cleanUser.accessToken}`)
      .send({ name: 'Bad DNS', url: 'https://private-dns.example.com' });
    assert.equal(failedCreate.status, 400);
    assert.equal(await Website.countDocuments({ user: cleanUser.user.id }), 0);

    const subDoc = await Subscription.findOne({ user: cleanUser.user.id });
    assert.equal(subDoc.websiteQuotaLock?.token || null, null);

    const retryValid = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${cleanUser.accessToken}`)
      .send({ name: 'Valid After Failure', url: 'https://valid-after.example.com' });
    assert.equal(retryValid.status, 201);
    assert.equal(await Website.countDocuments({ user: cleanUser.user.id }), 1);
  });

  it('prevents concurrent Free-plan resume races and blocks disabled users from resuming', async () => {
    const { user, accessToken } = await registerUser('concurrent.resume@example.com');

    // Seed 2 paused websites on a Free account (simulating downgraded paused sites).
    const [site1, site2] = await Website.insertMany([
      {
        user: user.id,
        name: 'Paused 1',
        url: 'https://paused1.example.com',
        status: 'paused',
        pausedReason: 'plan_downgrade_limit',
        auditFrequencyMinutes: 1440,
        nextAuditAt: null,
      },
      {
        user: user.id,
        name: 'Paused 2',
        url: 'https://paused2.example.com',
        status: 'paused',
        pausedReason: 'plan_downgrade_limit',
        auditFrequencyMinutes: 1440,
        nextAuditAt: null,
      },
    ]);

    const [resumeA, resumeB] = await Promise.all([
      request(app)
        .patch(`/api/websites/${site1._id}/resume`)
        .set('Authorization', `Bearer ${accessToken}`),
      request(app)
        .patch(`/api/websites/${site2._id}/resume`)
        .set('Authorization', `Bearer ${accessToken}`),
    ]);

    const resumeStatuses = [resumeA.status, resumeB.status].sort((a, b) => a - b);
    assert.deepEqual(resumeStatuses, [200, 403]);
    assert.equal(await Website.countDocuments({ user: user.id, status: 'active' }), 1);
    assert.equal(await Website.countDocuments({ user: user.id, status: 'paused' }), 1);

    // Failed resume leaves paused website paused with nextAuditAt: null.
    const stillPausedSite = resumeA.status === 403 ? site1 : site2;
    const stillPausedDoc = await Website.findById(stillPausedSite._id);
    assert.equal(stillPausedDoc.status, 'paused');
    assert.equal(stillPausedDoc.nextAuditAt, null);

    // Disabled user cannot resume a paused website.
    await User.updateOne({ _id: user.id }, { $set: { isActive: false } });
    const disabledResume = await request(app)
      .patch(`/api/websites/${stillPausedSite._id}/resume`)
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(disabledResume.status, 403);
    assert.equal((await Website.findById(stillPausedSite._id)).status, 'paused');
  });

  it('prevents stale expired lock owner from releasing a newer owner lock', async () => {
    const { user } = await registerUser('lock.owner@example.com');

    // Acquire a short-lived lock that expires immediately.
    const staleLock = await acquireUserQuotaLock(user.id, { leaseTtlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Newer owner legitimately takes over expired lease.
    const freshLock = await acquireUserQuotaLock(user.id, { leaseTtlMs: 10_000 });
    assert.notEqual(staleLock.token, freshLock.token);

    // Stale owner attempts release -> must NOT clear freshLock!
    await releaseUserQuotaLock(staleLock);
    const subDuringFresh = await Subscription.findOne({ user: user.id });
    assert.equal(subDuringFresh.websiteQuotaLock.token, freshLock.token);

    await releaseUserQuotaLock(freshLock);
    const subAfterFresh = await Subscription.findOne({ user: user.id });
    assert.equal(subAfterFresh.websiteQuotaLock.token, null);
  });

  it('prevents cross-user read, update, pause, resume, and delete operations', async () => {
    const owner = await registerUser('owner@example.com', 'Owner');
    const attacker = await registerUser('attacker@example.com', 'Attacker');

    const created = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Owner Site', url: 'https://owner.example.com' });
    const siteId = created.body.website.id;

    for (const reqCall of [
      request(app).get(`/api/websites/${siteId}`).set('Authorization', `Bearer ${attacker.accessToken}`),
      request(app)
        .patch(`/api/websites/${siteId}`)
        .set('Authorization', `Bearer ${attacker.accessToken}`)
        .send({ name: 'Hijacked' }),
      request(app)
        .patch(`/api/websites/${siteId}/pause`)
        .set('Authorization', `Bearer ${attacker.accessToken}`),
      request(app)
        .patch(`/api/websites/${siteId}/resume`)
        .set('Authorization', `Bearer ${attacker.accessToken}`),
      request(app).delete(`/api/websites/${siteId}`).set('Authorization', `Bearer ${attacker.accessToken}`),
    ]) {
      const res = await reqCall;
      assert.equal(res.status, 404);
    }
  });

  it('supports pagination, filtering, safe sorting, and rejects invalid query params', async () => {
    const { accessToken } = await registerUser('paging@example.com');
    await upgradeUserPlan(accessToken, 'PRO', 'pay_paging');

    const sites = [];
    for (const name of ['Charlie', 'Alpha', 'Bravo', 'Delta']) {
      const res = await request(app)
        .post('/api/websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name, url: `https://${name.toLowerCase()}.example.com` });
      sites.push(res.body.website);
    }

    await request(app)
      .patch(`/api/websites/${sites[1].id}/pause`)
      .set('Authorization', `Bearer ${accessToken}`);

    const page1 = await request(app)
      .get('/api/websites?page=1&limit=2&sortBy=name&sortOrder=asc')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(page1.status, 200);
    assert.deepEqual(
      page1.body.websites.map((w) => w.name),
      ['Alpha', 'Bravo']
    );
    assert.deepEqual(page1.body.pagination, { page: 1, limit: 2, total: 4, pages: 2 });
    assert.deepEqual(page1.body.counts, { total: 4, active: 3, paused: 1 });

    const pausedOnly = await request(app)
      .get('/api/websites?status=paused')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(pausedOnly.status, 200);
    assert.equal(pausedOnly.body.websites.length, 1);
    assert.equal(pausedOnly.body.websites[0].nextAuditAt, null);

    const searchByName = await request(app)
      .get('/api/websites?search=bravo')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(searchByName.status, 200);
    assert.equal(searchByName.body.websites.length, 1);
    assert.equal(searchByName.body.websites[0].name, 'Bravo');
    assert.deepEqual(searchByName.body.counts, { total: 4, active: 3, paused: 1 });

    const searchByUrl = await request(app)
      .get('/api/websites?search=charlie.example.com')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(searchByUrl.status, 200);
    assert.equal(searchByUrl.body.websites.length, 1);
    assert.equal(searchByUrl.body.websites[0].name, 'Charlie');

    for (const badQuery of [
      '/api/websites?page=0',
      '/api/websites?limit=51',
      '/api/websites?limit=abc',
      '/api/websites?sortBy=user',
      '/api/websites?sortOrder=random',
      '/api/websites?unknown=1',
    ]) {
      const res = await request(app).get(badQuery).set('Authorization', `Bearer ${accessToken}`);
      assert.equal(res.status, 400, `Expected 400 for ${badQuery}`);
    }
  });

  it('synchronizes website intervals, nextAuditAt, and pause states across upgrade, downgrade, active selection, expiry, and deletion', async () => {
    const { user, accessToken } = await registerUser('sync@example.com');

    // 1. Free user creates 1 active website (1440m), then upgrades to Pro -> interval becomes 60m, valid future schedule kept.
    const freeSite = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Primary Site', url: 'https://primary.example.com' });
    const primaryId = freeSite.body.website.id;
    const originalNextAudit = new Date(freeSite.body.website.nextAuditAt).getTime();

    await upgradeUserPlan(accessToken, 'PRO', 'pay_sync_pro1');
    const primaryAfterUpgrade = await Website.findById(primaryId);
    assert.equal(primaryAfterUpgrade.auditFrequencyMinutes, 60);
    assert.equal(primaryAfterUpgrade.nextAuditAt.getTime(), originalNextAudit);

    // Add 2 more Pro sites (1 active, 1 user_paused).
    const proSite2 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Secondary Site', url: 'https://secondary.example.com' });
    const secondaryId = proSite2.body.website.id;

    const proSite3 = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'User Paused Site', url: 'https://userpaused.example.com' });
    const userPausedId = proSite3.body.website.id;
    await request(app)
      .patch(`/api/websites/${userPausedId}/pause`)
      .set('Authorization', `Bearer ${accessToken}`);

    // 2. Pro -> Free downgrade: Primary stays active (1440m), Secondary paused (nextAuditAt: null, 1440m).
    const downgradeRes = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'FREE' });
    assert.equal(downgradeRes.status, 200);

    const primaryDowngraded = await Website.findById(primaryId);
    const secondaryDowngraded = await Website.findById(secondaryId);
    const userPausedDowngraded = await Website.findById(userPausedId);
    assert.equal(primaryDowngraded.status, 'active');
    assert.equal(primaryDowngraded.auditFrequencyMinutes, 1440);
    assert.equal(secondaryDowngraded.status, 'paused');
    assert.equal(secondaryDowngraded.pausedReason, 'plan_downgrade_limit');
    assert.equal(secondaryDowngraded.nextAuditAt, null);
    assert.equal(secondaryDowngraded.auditFrequencyMinutes, 1440);
    assert.equal(userPausedDowngraded.pausedReason, 'user_paused');
    assert.equal(userPausedDowngraded.nextAuditAt, null);

    // 3. selectActiveWebsiteForUser swaps active site -> Primary gets nextAuditAt: null, Secondary gets valid nextAuditAt.
    await request(app)
      .post('/api/billing/websites/select-active')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ websiteId: secondaryId });

    const primaryAfterSelect = await Website.findById(primaryId);
    const secondaryAfterSelect = await Website.findById(secondaryId);
    assert.equal(primaryAfterSelect.status, 'paused');
    assert.equal(primaryAfterSelect.nextAuditAt, null);
    assert.equal(secondaryAfterSelect.status, 'active');
    assert.equal(secondaryAfterSelect.auditFrequencyMinutes, 1440);
    assert.ok(secondaryAfterSelect.nextAuditAt instanceof Date);

    // 4. Upgrade back to Pro -> Primary (downgrade-paused) reactivates with 60m + valid nextAuditAt; User Paused stays paused!
    await upgradeUserPlan(accessToken, 'PRO', 'pay_sync_pro2');
    const primaryReactivated = await Website.findById(primaryId);
    const secondaryUpgraded = await Website.findById(secondaryId);
    const userPausedStillPaused = await Website.findById(userPausedId);

    assert.equal(primaryReactivated.status, 'active');
    assert.equal(primaryReactivated.pausedReason, null);
    assert.equal(primaryReactivated.auditFrequencyMinutes, 60);
    assert.ok(primaryReactivated.nextAuditAt instanceof Date);
    assert.equal(secondaryUpgraded.auditFrequencyMinutes, 60);
    assert.equal(userPausedStillPaused.status, 'paused');
    assert.equal(userPausedStillPaused.pausedReason, 'user_paused');
    assert.equal(userPausedStillPaused.nextAuditAt, null);

    // 5. Subscription expiration synchronizes website status, pausedReason, interval (1440), and nextAuditAt, idempotently.
    await Subscription.updateOne(
      { user: user.id },
      { $set: { currentPeriodEnd: new Date(Date.now() - 10_000) } }
    );

    const sync1 = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(sync1.status, 200);
    assert.equal(sync1.body.subscription.plan, 'FREE');

    const activeAfterExp = await Website.find({ user: user.id, status: 'active' });
    const pausedAfterExp = await Website.find({ user: user.id, status: 'paused' });
    assert.equal(activeAfterExp.length, 1);
    assert.equal(activeAfterExp[0].auditFrequencyMinutes, 1440);
    assert.equal(pausedAfterExp.length, 2);
    for (const p of pausedAfterExp) {
      assert.equal(p.nextAuditAt, null);
      assert.equal(p.auditFrequencyMinutes, 1440);
    }

    // Repeated sync keeps exact same active site idempotently.
    const sync2 = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(sync2.status, 200);
    const activeAfterRepeat = await Website.find({ user: user.id, status: 'active' });
    assert.equal(activeAfterRepeat[0]._id.toString(), activeAfterExp[0]._id.toString());

    // 6. Deleting all 3 websites frees Free quota so a new website can be created.
    for (const siteId of [primaryId, secondaryId, userPausedId]) {
      const delRes = await request(app)
        .delete(`/api/websites/${siteId}`)
        .set('Authorization', `Bearer ${accessToken}`);
      assert.equal(delRes.status, 200);
    }

    const replacement = await request(app)
      .post('/api/websites')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ name: 'Replacement Free Site', url: 'https://replacement.example.com' });
    assert.equal(replacement.status, 201);
    assert.equal(replacement.body.website.auditFrequencyMinutes, 1440);
  });
});
