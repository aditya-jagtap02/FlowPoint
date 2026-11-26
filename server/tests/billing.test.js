import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';

const { default: app } = await import('../app.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { validateBillingConfig } = await import('../config/env.js');
const { authenticateUser } = await import('../middleware/authMiddleware.js');
const {
  attachAuditEntitlements,
  enforceAuditFrequency,
  enforceWebsiteLimit,
  requireAiAccess,
} = await import('../middleware/subscriptionMiddleware.js');
const { errorHandler } = await import('../middleware/errorMiddleware.js');
const { getBillingProvider } = await import('../services/billing/providerFactory.js');
const { RazorpayProvider } = await import('../services/billing/RazorpayProvider.js');
const { default: User } = await import('../models/User.js');
const { default: Subscription } = await import('../models/Subscription.js');
const { default: Payment } = await import('../models/Payment.js');
const { default: WebhookEvent } = await import('../models/WebhookEvent.js');
const { default: Website } = await import('../models/Website.js');

const VALID_PASSWORD = 'Password123!';

const enforcementTestApp = express();
enforcementTestApp.use(express.json());
enforcementTestApp.post('/test/websites', authenticateUser, enforceWebsiteLimit, (req, res) => {
  res.status(201).json({ success: true, entitlements: req.entitlements });
});
enforcementTestApp.get('/test/ai', authenticateUser, requireAiAccess, (req, res) => {
  res.status(200).json({ success: true, entitlements: req.entitlements });
});
enforcementTestApp.post(
  '/test/schedule',
  authenticateUser,
  attachAuditEntitlements,
  enforceAuditFrequency((req) => req.body.intervalMinutes),
  (req, res) => {
    res.status(200).json({ success: true, entitlements: req.entitlements });
  }
);
enforcementTestApp.use(errorHandler);

const registerAndLogin = async (email = 'billing.user@example.com', name = 'Billing User') => {
  const res = await request(app).post('/api/auth/register').send({
    name,
    email,
    password: VALID_PASSWORD,
  });
  return {
    user: res.body.user,
    accessToken: res.body.accessToken,
  };
};

const purchasePlan = async (accessToken, plan, paymentId) => {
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
  return { orderId, verifyRes };
};

describe('FlowPilot Subscription & Billing API', () => {
  let mongod;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  });

  beforeEach(async () => {
    delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Payment.deleteMany({}),
      WebhookEvent.deleteMany({}),
      Website.deleteMany({}),
    ]);
  });

  after(async () => {
    delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
    await disconnectDB();
    if (mongod) {
      await mongod.stop();
    }
  });

  it('assigns a Free subscription automatically on registration and returns centralized plans', async () => {
    const { accessToken } = await registerAndLogin();

    const plansRes = await request(app).get('/api/billing/plans');
    assert.equal(plansRes.status, 200);
    assert.equal(plansRes.body.plans.length, 3);
    assert.deepEqual(
      plansRes.body.plans.map((p) => p.id),
      ['FREE', 'PRO', 'BUSINESS']
    );

    const subRes = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);

    assert.equal(subRes.status, 200);
    assert.equal(subRes.body.subscription.plan, 'FREE');
    assert.equal(subRes.body.subscription.effectivePlan, 'FREE');
    assert.equal(subRes.body.subscription.status, 'active');
    assert.equal(subRes.body.subscription.renewalMode, 'manual');
    assert.equal(subRes.body.planDetails.maxWebsites, 1);
    assert.equal(subRes.body.planDetails.auditFrequencyMinutes, 1440);
    assert.equal(subRes.body.planDetails.aiSuggestionsEnabled, false);
    assert.equal(subRes.body.planDetails.jobPriority, 'normal');
  });

  it('creates pending orders for Pro and Business checkout without activating, and blocks Free checkout', async () => {
    const { accessToken } = await registerAndLogin();

    const freeCheckout = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'FREE' });
    assert.equal(freeCheckout.status, 400);

    const proCheckout = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(proCheckout.status, 201);
    assert.equal(proCheckout.body.checkout.plan, 'PRO');
    assert.equal(proCheckout.body.checkout.amount, 199900);

    const bizCheckout = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'BUSINESS' });
    assert.equal(bizCheckout.status, 201);
    assert.equal(bizCheckout.body.checkout.plan, 'BUSINESS');
    assert.equal(bizCheckout.body.checkout.amount, 499900);

    const subRes = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(subRes.body.subscription.plan, 'FREE');
    assert.equal(await Payment.countDocuments({ status: 'pending' }), 2);
  });

  it('supports payment recovery after invalid signature or failed webhook, enforces idempotency, and blocks conflicts/tampering', async () => {
    const userA = await registerAndLogin('usera@example.com', 'User A');
    const userB = await registerAndLogin('userb@example.com', 'User B');
    const provider = getBillingProvider();

    // 1. Cross-user verification blocked (403).
    const checkoutRes = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ plan: 'PRO' });
    const { orderId } = checkoutRes.body.checkout;

    const crossUserRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({
        orderId,
        paymentId: 'pay_cross',
        signature: provider.signPayment({ orderId, paymentId: 'pay_cross' }),
      });
    assert.equal(crossUserRes.status, 403);

    // 2. Invalid signature fails (400), but order remains recoverable with a valid signature!
    const invalidRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ orderId, paymentId: 'pay_bad', signature: 'tampered_signature' });
    assert.equal(invalidRes.status, 400);
    assert.equal((await Payment.findOne({ providerOrderId: orderId })).status, 'failed');

    const validPaymentId = 'pay_recovered_001';
    const recoveredRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        orderId,
        paymentId: validPaymentId,
        signature: provider.signPayment({ orderId, paymentId: validPaymentId }),
      });
    assert.equal(recoveredRes.status, 200);
    assert.equal(recoveredRes.body.subscription.plan, 'PRO');
    assert.equal(recoveredRes.body.paymentStatus, 'captured');

    // 3. Duplicate capture is idempotent; conflicting paymentId on captured order is rejected (409).
    const dupRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        orderId,
        paymentId: validPaymentId,
        signature: provider.signPayment({ orderId, paymentId: validPaymentId }),
      });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.body.alreadyProcessed, true);

    const conflictOrderRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        orderId,
        paymentId: 'pay_other_id',
        signature: provider.signPayment({ orderId, paymentId: 'pay_other_id' }),
      });
    assert.equal(conflictOrderRes.status, 409);

    // 4. Reusing already-captured paymentId on a different order is rejected (409).
    const order2Res = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ plan: 'BUSINESS' });
    const orderId2 = order2Res.body.checkout.orderId;

    const reusePayIdRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        orderId: orderId2,
        paymentId: validPaymentId,
        signature: provider.signPayment({ orderId: orderId2, paymentId: validPaymentId }),
      });
    assert.equal(reusePayIdRes.status, 409);

    // 5. Tampered amount/currency on Payment record fails verification (400).
    await Payment.updateOne({ providerOrderId: orderId2 }, { $set: { amount: 100 } });
    const tamperedAmountRes = await request(app)
      .post('/api/billing/verify')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        orderId: orderId2,
        paymentId: 'pay_tampered_amt',
        signature: provider.signPayment({ orderId: orderId2, paymentId: 'pay_tampered_amt' }),
      });
    assert.equal(tamperedAmountRes.status, 400);
  });

  it('handles webhook verification, failed->captured recovery, delayed failure protection, delayed capture after cancel, and amount/currency checks', async () => {
    const { user, accessToken } = await registerAndLogin('webhook@example.com', 'Webhook User');
    const provider = getBillingProvider();

    // 1. Invalid signature rejected (401).
    const badRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_sig')
      .send(JSON.stringify({ event: 'payment.captured', payload: {} }));
    assert.equal(badRes.status, 401);

    // 2. payment.failed webhook followed by valid payment.captured webhook recovers and activates!
    const checkout1 = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    const orderId1 = checkout1.body.checkout.orderId;

    const failRaw = JSON.stringify({
      event: 'payment.failed',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: { id: 'pay_wh_fail_1', order_id: orderId1, error_description: 'Card declined' },
        },
      },
    });
    const failRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', provider.signWebhook(failRaw))
      .set('x-razorpay-event-id', 'evt_fail_001')
      .send(failRaw);
    assert.equal(failRes.status, 200);
    assert.equal((await Payment.findOne({ providerOrderId: orderId1 })).status, 'failed');

    // Mismatched amount in payment.captured webhook is rejected (400).
    const badAmtRaw = JSON.stringify({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: { id: 'pay_wh_badamt', order_id: orderId1, amount: 100, currency: 'INR' },
        },
      },
    });
    const badAmtRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', provider.signWebhook(badAmtRaw))
      .set('x-razorpay-event-id', 'evt_bad_amt')
      .send(badAmtRaw);
    assert.equal(badAmtRes.status, 400);

    // Valid payment.captured webhook recovers the failed order and activates PRO.
    const capRaw = JSON.stringify({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: { id: 'pay_wh_cap_1', order_id: orderId1, amount: 199900, currency: 'INR' },
        },
      },
    });
    const capSig = provider.signWebhook(capRaw);
    const capRes1 = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', capSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(capRaw);
    assert.equal(capRes1.status, 200);
    assert.equal(capRes1.body.duplicate, false);
    assert.equal((await Subscription.findOne({ user: user.id })).plan, 'PRO');

    // Duplicate webhook delivery is idempotent.
    const capRes2 = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', capSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(capRaw);
    assert.equal(capRes2.status, 200);
    assert.equal(capRes2.body.duplicate, true);

    // 3. Delayed payment.failed arriving after capture must NOT revert captured payment to failed.
    const delayedFailRaw = JSON.stringify({
      event: 'payment.failed',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: { id: 'pay_wh_cap_1', order_id: orderId1, error_description: 'Delayed failure' },
        },
      },
    });
    const delayedFailRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', provider.signWebhook(delayedFailRaw))
      .set('x-razorpay-event-id', 'evt_delayed_fail')
      .send(delayedFailRaw);
    assert.equal(delayedFailRes.status, 200);
    assert.equal(delayedFailRes.body.status, 'ignored');
    assert.equal((await Payment.findOne({ providerOrderId: orderId1 })).status, 'captured');

    // 4. Recurring subscription.* webhook events are quarantined/ignored.
    const subWebhookRaw = JSON.stringify({
      event: 'subscription.charged',
      created_at: Math.floor(Date.now() / 1000),
      payload: { subscription: { entity: { id: 'sub_quarantined' } } },
    });
    const subWebhookRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', provider.signWebhook(subWebhookRaw))
      .set('x-razorpay-event-id', 'evt_sub_ignored')
      .send(subWebhookRaw);
    assert.equal(subWebhookRes.status, 200);
    assert.equal(subWebhookRes.body.status, 'ignored');

    // 5. Delayed payment.captured for an order created BEFORE cancellation must NOT reactivate cancelled subscription.
    const bizCheckout = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'BUSINESS' });
    const oldOrderId = bizCheckout.body.checkout.orderId;
    await Payment.updateOne(
      { providerOrderId: oldOrderId },
      { $set: { createdAt: new Date(Date.now() - 60_000) } }
    );

    await request(app)
      .post('/api/billing/cancel')
      .set('Authorization', `Bearer ${accessToken}`);

    const delayedCaptureRaw = JSON.stringify({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: { id: 'pay_delayed_cap', order_id: oldOrderId, amount: 499900, currency: 'INR' },
        },
      },
    });
    const delayedCapRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', provider.signWebhook(delayedCaptureRaw))
      .set('x-razorpay-event-id', 'evt_delayed_cap')
      .send(delayedCaptureRaw);
    assert.equal(delayedCapRes.status, 200);
    assert.equal(delayedCapRes.body.status, 'ignored');
    const subAfter = await Subscription.findOne({ user: user.id });
    assert.equal(subAfter.status, 'cancelled');
    assert.equal(subAfter.plan, 'PRO');
  });

  it('handles active/cancelled expiry reversion to Free, preserves website data, enforces limits, and maintains idempotency', async () => {
    const { user, accessToken } = await registerAndLogin('expiry@example.com', 'Expiry User');

    await purchasePlan(accessToken, 'BUSINESS', 'pay_exp_biz');

    // Seed 5 active websites on Business.
    const sites = await Website.insertMany(
      Array.from({ length: 5 }, (_, idx) => ({
        user: user.id,
        name: `Site ${idx + 1}`,
        url: `https://site${idx + 1}.example.com`,
        status: 'active',
      }))
    );

    // Cancelled subscription BEFORE expiry retains Business entitlements, and manual renewal extends periodEnd.
    const cancelRes = await request(app)
      .post('/api/billing/cancel')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.subscription.status, 'cancelled');
    assert.equal(cancelRes.body.subscription.effectivePlan, 'BUSINESS');
    assert.equal(cancelRes.body.subscription.isCancelledInGracePeriod, true);

    const beforeRenewEnd = new Date(cancelRes.body.subscription.currentPeriodEnd).getTime();

    const aiDuringGrace = await request(enforcementTestApp)
      .get('/test/ai')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(aiDuringGrace.status, 200);
    assert.equal(aiDuringGrace.body.entitlements.jobPriority, 'high');

    // Manual renewal while cancelled in grace preserves remaining days (~60 days total).
    const { verifyRes: renewRes } = await purchasePlan(accessToken, 'BUSINESS', 'pay_renew_biz');
    const afterRenewEnd = new Date(renewRes.body.subscription.currentPeriodEnd).getTime();
    assert.ok(afterRenewEnd - beforeRenewEnd >= 29 * 24 * 60 * 60 * 1000);
    assert.equal(renewRes.body.subscription.status, 'active');

    // Expire the active Business subscription -> reverts automatically to active FREE, pauses 4 sites.
    await Subscription.updateOne(
      { user: user.id },
      { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } }
    );

    const subAfterExpiry = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(subAfterExpiry.status, 200);
    assert.equal(subAfterExpiry.body.subscription.plan, 'FREE');
    assert.equal(subAfterExpiry.body.subscription.effectivePlan, 'FREE');
    assert.equal(subAfterExpiry.body.subscription.status, 'active');
    assert.equal(subAfterExpiry.body.subscription.billingProvider, 'free');
    assert.equal(subAfterExpiry.body.subscription.currentPeriodEnd, null);
    assert.equal(subAfterExpiry.body.subscription.providerSubscriptionId, null);
    assert.equal(subAfterExpiry.body.usage.totalWebsites, 5);
    assert.equal(subAfterExpiry.body.usage.activeWebsites, 1);
    assert.equal(subAfterExpiry.body.usage.pausedWebsites, 4);
    assert.ok(subAfterExpiry.body.payments.length >= 2);

    // User manually selects Site 3, and repeated expiry sync calls preserve that choice idempotently.
    await request(app)
      .post('/api/billing/websites/select-active')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ websiteId: sites[2]._id.toString() });

    const repeatedSync = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(repeatedSync.body.usage.activeWebsites, 1);
    assert.equal((await Website.findById(sites[2]._id)).status, 'active');

    // After expiry, Free-tier operations (24h audit schedule) succeed while AI/additions stay enforced.
    const freeScheduleOk = await request(enforcementTestApp)
      .post('/test/schedule')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ intervalMinutes: 1440 });
    assert.equal(freeScheduleOk.status, 200);

    const freeAiBlocked = await request(enforcementTestApp)
      .get('/test/ai')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(freeAiBlocked.status, 403);

    // Cancelled subscription AFTER expiry also reverts to Free cleanly.
    await purchasePlan(accessToken, 'PRO', 'pay_cancel_exp');
    await request(app).post('/api/billing/cancel').set('Authorization', `Bearer ${accessToken}`);
    await Subscription.updateOne(
      { user: user.id },
      { $set: { currentPeriodEnd: new Date(Date.now() - 5_000) } }
    );
    const cancelledExpired = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(cancelledExpired.body.subscription.plan, 'FREE');
    assert.equal(cancelledExpired.body.subscription.status, 'active');
  });

  it('prevents unpaid plan upgrades and invalid status resets during Business-to-Pro downgrades', async () => {
    const { user, accessToken } = await registerAndLogin('planrules@example.com', 'Plan Rules');

    // Attempt unpaid upgrade from FREE -> PRO.
    const unpaidUpgrade = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(unpaidUpgrade.status, 400);

    // Buy BUSINESS -> valid downgrade to PRO while active preserves existing currentPeriodEnd.
    await purchasePlan(accessToken, 'BUSINESS', 'pay_rules_biz');
    const beforeSub = await Subscription.findOne({ user: user.id });

    const activeDowngrade = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(activeDowngrade.status, 200);
    assert.equal(activeDowngrade.body.subscription.plan, 'PRO');
    assert.equal(activeDowngrade.body.subscription.status, 'active');
    assert.equal(
      new Date(activeDowngrade.body.subscription.currentPeriodEnd).getTime(),
      beforeSub.currentPeriodEnd.getTime()
    );

    // Upgrade back to BUSINESS and test disallowed BUSINESS -> PRO transitions.
    await purchasePlan(accessToken, 'BUSINESS', 'pay_rules_biz2');

    // 1. Cancelled BUSINESS -> PRO blocked (400).
    await request(app).post('/api/billing/cancel').set('Authorization', `Bearer ${accessToken}`);
    const cancelDowngrade = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(cancelDowngrade.status, 400);
    assert.equal((await Subscription.findOne({ user: user.id })).status, 'cancelled');

    // 2. past_due BUSINESS -> PRO blocked (400).
    await Subscription.updateOne({ user: user.id }, { $set: { status: 'past_due' } });
    const pastDueDowngrade = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(pastDueDowngrade.status, 400);
    assert.equal((await Subscription.findOne({ user: user.id })).status, 'past_due');

    // 3. Expired BUSINESS -> PRO blocked (400) and reverts to FREE.
    await Subscription.updateOne(
      { user: user.id },
      { $set: { status: 'active', currentPeriodEnd: new Date(Date.now() - 10_000) } }
    );
    const expiredDowngrade = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(expiredDowngrade.status, 400);
    assert.equal((await Subscription.findOne({ user: user.id })).plan, 'FREE');
  });

  it('handles Business to Free downgrade with 40 websites by preserving all data, pausing 39, blocking additions, and allowing active selection', async () => {
    const { user, accessToken } = await registerAndLogin('downgrade@example.com', 'Scale User');
    await purchasePlan(accessToken, 'BUSINESS', 'pay_scale_biz');

    const createdSites = await Website.insertMany(
      Array.from({ length: 40 }, (_, index) => ({
        user: user.id,
        name: `Website ${index + 1}`,
        url: `https://site${index + 1}.example.com`,
        status: 'active',
      }))
    );

    const downgradeRes = await request(app)
      .post('/api/billing/change-plan')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'FREE' });

    assert.equal(downgradeRes.status, 200);
    assert.equal(downgradeRes.body.subscription.plan, 'FREE');
    assert.equal(downgradeRes.body.usage.totalWebsites, 40);
    assert.equal(downgradeRes.body.usage.activeWebsites, 1);
    assert.equal(downgradeRes.body.usage.pausedWebsites, 39);
    assert.equal(downgradeRes.body.usage.canAddWebsite, false);
    assert.equal(await Website.countDocuments({ user: user.id }), 40);

    const addSiteBlocked = await request(enforcementTestApp)
      .post('/test/websites')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(addSiteBlocked.status, 403);

    const chosenId = createdSites[24]._id.toString();
    const selectRes = await request(app)
      .post('/api/billing/websites/select-active')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ websiteId: chosenId });
    assert.equal(selectRes.status, 200);
    assert.equal((await Website.findById(chosenId)).status, 'active');
  });

  it('validates Razorpay webhook secret requirement, sanitizes provider errors, and enforces billing rate limits', async () => {
    // 1. Missing RAZORPAY_WEBHOOK_SECRET and omitted production BILLING_PROVIDER fail validation cleanly.
    assert.throws(
      () =>
        validateBillingConfig({
          billingProvider: '',
          nodeEnv: 'production',
        }),
      /BILLING_PROVIDER/
    );
    assert.throws(
      () =>
        validateBillingConfig({
          billingProvider: undefined,
          nodeEnv: 'production',
        }),
      /BILLING_PROVIDER/
    );
    assert.throws(
      () =>
        validateBillingConfig({
          billingProvider: 'razorpay',
          nodeEnv: 'development',
          razorpayKeyId: 'rzp_test_key123',
          razorpayKeySecret: 'super_secret_key_value',
          razorpayWebhookSecret: '',
        }),
      (err) => {
        assert.match(err.message, /RAZORPAY_WEBHOOK_SECRET/);
        assert.doesNotMatch(err.message, /super_secret_key_value/);
        return true;
      }
    );

    // 2. Provider errors are sanitized and never leak credentials or Authorization headers.
    const fakeRazorpayClient = {
      orders: {
        create: async () => {
          const sdkErr = new Error('Auth failed for rzp_test_secretabc with Basic c2VjcmV0');
          sdkErr.statusCode = 502;
          sdkErr.error = { code: 'BAD_REQUEST_ERROR', description: 'Auth failed Basic c2VjcmV0 rzp_test_secretabc' };
          sdkErr.config = { headers: { Authorization: 'Basic c2VjcmV0' } };
          throw sdkErr;
        },
      },
    };
    const rzpProvider = new RazorpayProvider({
      keyId: 'rzp_test_123',
      keySecret: 'secret_abc',
      webhookSecret: 'whsec_abc',
      client: fakeRazorpayClient,
    });
    await assert.rejects(
      () => rzpProvider.createOrder({ amount: 100, currency: 'INR', receipt: 'r1' }),
      (err) => {
        assert.equal(err.statusCode, 502);
        assert.equal(err.providerCode, 'BAD_REQUEST_ERROR');
        assert.equal(err.config, undefined);
        assert.doesNotMatch(err.message, /c2VjcmV0/);
        assert.doesNotMatch(err.message, /rzp_test_secretabc/);
        return true;
      }
    );

    // 3. Billing checkout endpoint enforces user-aware HTTP 429 rate limits while GET endpoints remain accessible.
    const { accessToken } = await registerAndLogin('ratelimit@example.com', 'Rate User');
    const prevRateLimitFlag = process.env.ENABLE_RATE_LIMIT_IN_TEST;
    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';

    try {
      for (let i = 0; i < 10; i++) {
        const okRes = await request(app)
          .post('/api/billing/checkout')
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ plan: 'PRO' });
        assert.equal(okRes.status, 201);
      }

      const limitedRes = await request(app)
        .post('/api/billing/checkout')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ plan: 'PRO' });
      assert.equal(limitedRes.status, 429);

      const subReadRes = await request(app)
        .get('/api/billing/subscription')
        .set('Authorization', `Bearer ${accessToken}`);
      assert.equal(subReadRes.status, 200);
    } finally {
      if (prevRateLimitFlag === undefined) {
        delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
      } else {
        process.env.ENABLE_RATE_LIMIT_IN_TEST = prevRateLimitFlag;
      }
    }
  });

  it('settles valid pending payment webhook for a disabled user consistently without granting access or duplicating on replay/re-enable', async () => {
    const provider = getBillingProvider();
    const { user, accessToken } = await registerAndLogin('disabled.webhook@example.com', 'Webhook Victim');

    // Create a site on Free plan and mark it skipped as the scheduler would for a disabled user.
    const site = await Website.create({
      user: user.id,
      name: 'Suspended Site',
      url: 'https://suspended.example.com',
      normalizedUrl: 'https://suspended.example.com/',
      status: 'active',
      auditFrequencyMinutes: 1440,
      schedulerSkippedAt: new Date(),
    });

    // User initiates a Pro checkout order before account disablement.
    const checkoutRes = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(checkoutRes.status, 201);
    const { orderId, amount } = checkoutRes.body.checkout;

    // Admin disables the user account while the payment order is still pending.
    await User.updateOne({ _id: user.id }, { $set: { isActive: false } });

    // Valid payment.captured webhook arrives after disablement.
    const webhookPayload = JSON.stringify({
      id: 'evt_disabled_capture_1',
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: 'pay_disabled_1',
            order_id: orderId,
            amount,
            currency: 'INR',
          },
        },
      },
    });
    const sig = provider.signWebhook(webhookPayload);

    const webhookRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', 'evt_disabled_capture_1')
      .send(webhookPayload);

    assert.equal(webhookRes.status, 200);
    assert.equal(webhookRes.body.duplicate, false);
    assert.equal(webhookRes.body.status, 'processed');

    // Payment ledger & Subscription stay internally consistent (NOT discarded or falsely marked failed).
    const payment = await Payment.findOne({ providerOrderId: orderId });
    assert.equal(payment.status, 'captured');
    assert.equal(payment.providerPaymentId, 'pay_disabled_1');

    const sub = await Subscription.findOne({ user: user.id });
    assert.equal(sub.plan, 'PRO');
    assert.equal(sub.status, 'active');
    assert.ok(sub.currentPeriodEnd > new Date());

    // Website frequency syncs, but schedulerSkippedAt stays intact so audits remain blocked while disabled.
    const dbSite = await Website.findById(site._id);
    assert.equal(dbSite.auditFrequencyMinutes, 60);
    assert.ok(dbSite.schedulerSkippedAt instanceof Date);

    // Disabled user STILL cannot regain login or protected API access despite captured payment.
    const blockedMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(blockedMe.status, 403);

    const blockedLogin = await request(app).post('/api/auth/login').send({
      email: 'disabled.webhook@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(blockedLogin.status, 403);

    // Webhook replay remains strictly idempotent (no duplicate capture or period extension).
    const firstPeriodEnd = sub.currentPeriodEnd.getTime();
    const replayRes = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', 'evt_disabled_capture_1')
      .send(webhookPayload);
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.duplicate, true);

    // Admin re-enables account: user can log in and see settled Pro plan, without duplicate payment processing.
    await User.updateOne({ _id: user.id }, { $set: { isActive: true } });
    const reLogin = await request(app).post('/api/auth/login').send({
      email: 'disabled.webhook@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(reLogin.status, 200);

    const subAfterEnable = await request(app)
      .get('/api/billing/subscription')
      .set('Authorization', `Bearer ${reLogin.body.accessToken}`);
    assert.equal(subAfterEnable.status, 200);
    assert.equal(subAfterEnable.body.subscription.plan, 'PRO');
    assert.equal(subAfterEnable.body.payments.length, 1);

    const subLatest = await Subscription.findOne({ user: user.id });
    assert.equal(subLatest.currentPeriodEnd.getTime(), firstPeriodEnd);

    // Replaying webhook again after re-enable still produces zero duplicate captures.
    const postEnableReplay = await request(app)
      .post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', 'evt_disabled_capture_1')
      .send(webhookPayload);
    assert.equal(postEnableReplay.status, 200);
    assert.equal(postEnableReplay.body.duplicate, true);
    assert.equal(await Payment.countDocuments({ user: user.id, status: 'captured' }), 1);
  });

  it('handles POST /api/billing/mock/complete failure, success, ownership check, and non-pending conflict via HTTP', async () => {
    const owner = await registerAndLogin('mock.owner@example.com', 'Mock Owner');
    const intruder = await registerAndLogin('mock.intruder@example.com', 'Mock Intruder');

    const checkoutRes = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(checkoutRes.status, 201);
    const { orderId } = checkoutRes.body.checkout;

    // Cross-user completion rejected
    const forbiddenRes = await request(app)
      .post('/api/billing/mock/complete')
      .set('Authorization', `Bearer ${intruder.accessToken}`)
      .send({ orderId, outcome: 'success' });
    assert.equal(forbiddenRes.status, 403);

    // Simulated failure preserves FREE plan and marks payment failed
    const failRes = await request(app)
      .post('/api/billing/mock/complete')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ orderId, outcome: 'failure', failureReason: 'User simulated decline' });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.body.paymentStatus, 'failed');
    assert.equal(failRes.body.subscription.plan, 'FREE');

    // Marking already-failed order as failed again returns 409 conflict
    const secondFailRes = await request(app)
      .post('/api/billing/mock/complete')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ orderId, outcome: 'failure' });
    assert.equal(secondFailRes.status, 409);

    // Fresh checkout + success upgrades cleanly to PRO
    const retryCheckout = await request(app)
      .post('/api/billing/checkout')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ plan: 'PRO' });
    assert.equal(retryCheckout.status, 201);

    const successRes = await request(app)
      .post('/api/billing/mock/complete')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ orderId: retryCheckout.body.checkout.orderId, outcome: 'success' });
    assert.equal(successRes.status, 200);
    assert.equal(successRes.body.paymentStatus, 'captured');
    assert.equal(successRes.body.subscription.plan, 'PRO');
  });
});
