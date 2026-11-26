import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { getPlanConfig, isPaidPlan, isUpgrade, PLAN_IDS } from '../../config/plans.js';
import Payment from '../../models/Payment.js';
import Subscription from '../../models/Subscription.js';
import User from '../../models/User.js';
import WebhookEvent from '../../models/WebhookEvent.js';
import Website from '../../models/Website.js';
import { AppError } from '../../utils/AppError.js';
import { logAuditEvent } from '../../utils/auditLogger.js';
import { assertQuotaLockHeld, withUserWebsiteQuotaLock } from '../../utils/quotaLock.js';
import { getBillingProvider } from './providerFactory.js';

const BILLING_CYCLE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MS_PER_MINUTE = 60 * 1000;

const calculateNextAuditDate = (frequencyMinutes, baseTime = new Date()) =>
  new Date(baseTime.getTime() + frequencyMinutes * MS_PER_MINUTE);

export const ensureFreeSubscription = async (userId) => {
  const existing = await Subscription.findOne({ user: userId });
  if (existing) {
    return existing;
  }

  try {
    return await Subscription.create({
      user: userId,
      plan: PLAN_IDS.FREE,
      status: 'active',
      billingProvider: 'free',
      currentPeriodStart: new Date(),
      currentPeriodEnd: null,
    });
  } catch (error) {
    if (error.code === 11000) {
      return Subscription.findOne({ user: userId });
    }
    throw error;
  }
};

export const enforceWebsiteLimitOnDowngrade = async ({
  userId,
  targetPlanId,
  preferredActiveWebsiteId = null,
  pauseReason = 'plan_downgrade_limit',
}) => {
  const targetPlan = getPlanConfig(targetPlanId);
  if (!targetPlan) {
    throw new AppError(`Invalid target plan: ${targetPlanId}`, 400);
  }

  const websites = await Website.find({ user: userId }).sort({ createdAt: 1 });
  const now = new Date();
  const nextSchedule = calculateNextAuditDate(targetPlan.auditFrequencyMinutes, now);

  // Ensure all already-paused websites keep nextAuditAt: null and updated interval.
  const existingPausedIds = websites
    .filter((w) => w.status === 'paused')
    .map((w) => w._id);
  if (existingPausedIds.length > 0) {
    await Website.updateMany(
      { _id: { $in: existingPausedIds } },
      {
        $set: {
          nextAuditAt: null,
          auditFrequencyMinutes: targetPlan.auditFrequencyMinutes,
        },
      }
    );
  }

  const activeWebsites = websites.filter((w) => w.status === 'active');

  if (targetPlan.isUnlimitedWebsites || activeWebsites.length <= targetPlan.maxWebsites) {
    if (activeWebsites.length > 0) {
      const activeIds = activeWebsites.map((w) => w._id);
      await Website.updateMany(
        { _id: { $in: activeIds } },
        { $set: { auditFrequencyMinutes: targetPlan.auditFrequencyMinutes } }
      );
      await Website.updateMany(
        { _id: { $in: activeIds }, nextAuditAt: null },
        { $set: { nextAuditAt: nextSchedule } }
      );
    }
    return {
      totalWebsites: websites.length,
      activeWebsites: activeWebsites.length,
      pausedCount: 0,
    };
  }

  const keepIds = new Set();
  if (preferredActiveWebsiteId) {
    const preferred = websites.find((w) => w._id.toString() === preferredActiveWebsiteId);
    if (preferred) {
      keepIds.add(preferred._id.toString());
    }
  }

  for (const site of activeWebsites) {
    if (keepIds.size >= targetPlan.maxWebsites) {
      break;
    }
    keepIds.add(site._id.toString());
  }

  const toKeepActiveIds = [...keepIds];
  const toPauseIds = websites
    .filter((w) => !keepIds.has(w._id.toString()) && w.status === 'active')
    .map((w) => w._id);

  if (toKeepActiveIds.length > 0) {
    await Website.updateMany(
      { _id: { $in: toKeepActiveIds } },
      {
        $set: {
          status: 'active',
          pausedReason: null,
          schedulerSkippedAt: null,
          auditFrequencyMinutes: targetPlan.auditFrequencyMinutes,
          lastQuotaTransitionToken: `downgrade-keep-${crypto.randomUUID()}`,
        },
        $inc: { quotaRevision: 1 },
      }
    );
    await Website.updateMany(
      { _id: { $in: toKeepActiveIds }, nextAuditAt: null },
      { $set: { nextAuditAt: nextSchedule } }
    );
  }

  if (toPauseIds.length > 0) {
    await Website.updateMany(
      { _id: { $in: toPauseIds } },
      {
        $set: {
          status: 'paused',
          pausedReason: pauseReason,
          nextAuditAt: null,
          schedulerSkippedAt: null,
          auditFrequencyMinutes: targetPlan.auditFrequencyMinutes,
          lastQuotaTransitionToken: `downgrade-pause-${crypto.randomUUID()}`,
        },
        $inc: { quotaRevision: 1 },
      }
    );
  }

  return {
    totalWebsites: websites.length,
    activeWebsites: keepIds.size,
    pausedCount: toPauseIds.length,
  };
};

const isSubscriptionExpirationDue = (subscription, now = new Date()) =>
  Boolean(
    subscription &&
      subscription.plan !== PLAN_IDS.FREE &&
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd <= now &&
      ['active', 'past_due', 'cancelled'].includes(subscription.status)
  );

export const synchronizeSubscriptionExpirationUnlocked = async (subscription) => {
  if (!subscription) {
    return null;
  }

  const now = new Date();
  if (!isSubscriptionExpirationDue(subscription, now)) {
    return subscription;
  }

  const reverted = await Subscription.findOneAndUpdate(
    {
      _id: subscription._id,
      plan: { $ne: PLAN_IDS.FREE },
      currentPeriodEnd: { $lte: now },
      status: { $in: ['active', 'past_due', 'cancelled'] },
    },
    {
      $set: {
        plan: PLAN_IDS.FREE,
        status: 'active',
        billingProvider: 'free',
        providerSubscriptionId: null,
        currentPeriodStart: now,
        currentPeriodEnd: null,
        cancelledAt: null,
      },
    },
    { new: true }
  );

  if (reverted) {
    await enforceWebsiteLimitOnDowngrade({
      userId: reverted.user,
      targetPlanId: PLAN_IDS.FREE,
      pauseReason: 'subscription_expired',
    });
    return reverted;
  }

  return Subscription.findById(subscription._id);
};

export const synchronizeSubscriptionExpiration = async (subscription) => {
  if (!isSubscriptionExpirationDue(subscription)) {
    return subscription;
  }

  return withUserWebsiteQuotaLock(subscription.user, async () => {
    const fresh = await Subscription.findById(subscription._id);
    return synchronizeSubscriptionExpirationUnlocked(fresh);
  });
};

export const getEffectivePlanId = (subscription) => {
  if (!subscription) {
    return PLAN_IDS.FREE;
  }
  if (subscription.plan !== PLAN_IDS.FREE) {
    if (subscription.status === 'active') {
      return subscription.currentPeriodEnd && subscription.currentPeriodEnd <= new Date()
        ? PLAN_IDS.FREE
        : subscription.plan;
    }
    if (subscription.status === 'cancelled') {
      return subscription.currentPeriodEnd && subscription.currentPeriodEnd > new Date()
        ? subscription.plan
        : PLAN_IDS.FREE;
    }
    return PLAN_IDS.FREE;
  }
  return subscription.plan;
};

const syncActiveWebsitesOnPlanUpgrade = async (
  userId,
  newPlanId,
  { isUserActive = true } = {}
) => {
  const plan = getPlanConfig(newPlanId);
  if (!plan) {
    return;
  }

  const now = new Date();
  const nextSchedule = calculateNextAuditDate(plan.auditFrequencyMinutes, now);

  // Sync auditFrequencyMinutes on already-active websites so plan configuration stays consistent.
  await Website.updateMany(
    { user: userId, status: 'active' },
    { $set: { auditFrequencyMinutes: plan.auditFrequencyMinutes } }
  );

  // Never restore skipped schedules or unpause websites for a disabled account.
  if (!isUserActive) {
    return;
  }

  await Website.updateMany(
    { user: userId, status: 'active', schedulerSkippedAt: { $ne: null } },
    { $set: { nextAuditAt: now, schedulerSkippedAt: null } }
  );
  await Website.updateMany(
    { user: userId, status: 'active', nextAuditAt: null },
    { $set: { nextAuditAt: nextSchedule } }
  );

  const REACTIVATABLE_REASONS = ['plan_downgrade_limit', 'subscription_expired'];

  if (plan.isUnlimitedWebsites) {
    await Website.updateMany(
      { user: userId, status: 'paused', pausedReason: { $in: REACTIVATABLE_REASONS } },
      {
        $set: {
          status: 'active',
          pausedReason: null,
          schedulerSkippedAt: null,
          auditFrequencyMinutes: plan.auditFrequencyMinutes,
          nextAuditAt: nextSchedule,
          lastQuotaTransitionToken: `upgrade-${crypto.randomUUID()}`,
        },
        $inc: { quotaRevision: 1 },
      }
    );
    return;
  }

  const activeCount = await Website.countDocuments({ user: userId, status: 'active' });
  const availableSlots = Math.max(0, plan.maxWebsites - activeCount);
  if (availableSlots === 0) {
    return;
  }

  const pausedWebsites = await Website.find({
    user: userId,
    status: 'paused',
    pausedReason: { $in: REACTIVATABLE_REASONS },
  })
    .sort({ createdAt: 1 })
    .limit(availableSlots);

  if (pausedWebsites.length > 0) {
    await Website.updateMany(
      { _id: { $in: pausedWebsites.map((w) => w._id) } },
      {
        $set: {
          status: 'active',
          pausedReason: null,
          schedulerSkippedAt: null,
          auditFrequencyMinutes: plan.auditFrequencyMinutes,
          nextAuditAt: nextSchedule,
          lastQuotaTransitionToken: `upgrade-${crypto.randomUUID()}`,
        },
        $inc: { quotaRevision: 1 },
      }
    );
  }
};

export const getSubscriptionDetails = async (userId) => {
  const initialSubscription = await ensureFreeSubscription(userId);
  const subscription = await synchronizeSubscriptionExpiration(initialSubscription);

  const effectivePlanId = getEffectivePlanId(subscription);
  const planConfig = getPlanConfig(effectivePlanId);
  const now = new Date();
  const isCancelledInGracePeriod = Boolean(
    subscription.plan !== PLAN_IDS.FREE &&
      subscription.status === 'cancelled' &&
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > now
  );

  const [websites, recentPayments] = await Promise.all([
    Website.find({ user: userId }).sort({ createdAt: 1 }).select('name url status pausedReason createdAt'),
    Payment.find({ user: userId }).sort({ createdAt: -1 }).limit(10),
  ]);

  const activeWebsites = websites.filter((w) => w.status === 'active').length;
  const pausedWebsites = websites.filter((w) => w.status === 'paused').length;
  const totalWebsites = websites.length;
  const overLimit = !planConfig.isUnlimitedWebsites && totalWebsites > planConfig.maxWebsites;

  return {
    subscription: {
      id: subscription._id.toString(),
      plan: subscription.plan,
      effectivePlan: effectivePlanId,
      status: subscription.status,
      billingProvider: subscription.billingProvider,
      providerSubscriptionId: subscription.providerSubscriptionId,
      currentPeriodStart: subscription.currentPeriodStart,
      currentPeriodEnd: subscription.currentPeriodEnd,
      cancelledAt: subscription.cancelledAt,
      renewalMode: 'manual',
      isCancelledInGracePeriod,
      canRenew: subscription.plan !== PLAN_IDS.FREE && ['active', 'cancelled'].includes(subscription.status),
      createdAt: subscription.createdAt,
      updatedAt: subscription.updatedAt,
    },
    planDetails: planConfig,
    usage: {
      totalWebsites,
      activeWebsites,
      pausedWebsites,
      maxWebsites: planConfig.maxWebsites,
      isUnlimitedWebsites: planConfig.isUnlimitedWebsites,
      overLimit,
      canAddWebsite: planConfig.isUnlimitedWebsites || totalWebsites < planConfig.maxWebsites,
    },
    websites: websites.map((w) => ({
      id: w._id.toString(),
      name: w.name,
      url: w.url,
      status: w.status,
      pausedReason: w.pausedReason,
      createdAt: w.createdAt,
    })),
    payments: recentPayments.map((p) => ({
      id: p._id.toString(),
      plan: p.plan,
      provider: p.provider,
      providerOrderId: p.providerOrderId,
      providerPaymentId: p.providerPaymentId,
      amount: p.amount,
      currency: p.currency,
      status: p.status,
      failureReason: p.failureReason,
      verifiedAt: p.verifiedAt,
      createdAt: p.createdAt,
    })),
    billingProvider: getBillingProvider().providerName,
  };
};

export const initiateCheckout = async ({ userId, planId }) => {
  if (planId === PLAN_IDS.FREE) {
    throw new AppError('Free plan cannot be purchased through paid checkout', 400);
  }

  const plan = getPlanConfig(planId);
  if (!plan || !isPaidPlan(planId)) {
    throw new AppError('Invalid subscription plan selected', 400);
  }

  const initialSubscription = await ensureFreeSubscription(userId);
  const subscription = await synchronizeSubscriptionExpiration(initialSubscription);

  const provider = getBillingProvider();
  const receipt = `fp_${userId.toString().slice(-8)}_${Date.now()}`;
  const order = await provider.createOrder({
    amount: plan.amountInSubunits,
    currency: plan.currency,
    receipt,
    notes: {
      userId: userId.toString(),
      plan: planId,
    },
  });

  const payment = await Payment.create({
    user: userId,
    subscription: subscription._id,
    plan: planId,
    provider: provider.providerName,
    providerOrderId: order.id,
    amount: order.amount,
    currency: order.currency,
    status: 'pending',
  });

  return {
    provider: provider.providerName,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    plan: plan.id,
    planName: plan.name,
    paymentRecordId: payment._id.toString(),
    ...provider.getCheckoutClientOptions(),
  };
};

const activatePaidSubscription = async ({
  subscriptionId,
  userId,
  planId,
  providerName,
  eventTime = null,
  isUserActive = true,
}) =>
  withUserWebsiteQuotaLock(userId, async (lock) => {
    const existing = await Subscription.findById(subscriptionId);
    if (!existing) {
      throw new AppError('Subscription record not found', 404);
    }

    const now = new Date();
    const isSamePlanRenewal =
      existing.plan === planId &&
      ['active', 'cancelled'].includes(existing.status) &&
      existing.currentPeriodEnd &&
      existing.currentPeriodEnd > now;

    // Preserve remaining paid days on manual renewal of the same active/cancelled-in-grace plan.
    const periodStart = isSamePlanRenewal ? existing.currentPeriodStart || now : now;
    const baseDate = isSamePlanRenewal ? existing.currentPeriodEnd : now;
    const periodEnd = new Date(baseDate.getTime() + BILLING_CYCLE_DAYS * MS_PER_DAY);

    await assertQuotaLockHeld(lock);

    const updatedSubscription = await Subscription.findByIdAndUpdate(
      subscriptionId,
      {
        $set: {
          plan: planId,
          status: 'active',
          billingProvider: providerName,
          providerSubscriptionId: null,
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          cancelledAt: null,
          lastProviderEventAt: eventTime || now,
        },
      },
      { new: true }
    );

    await syncActiveWebsitesOnPlanUpgrade(userId, planId, { isUserActive });
    return updatedSubscription;
  });

const validateOrderPricing = (payment) => {
  const planConfig = getPlanConfig(payment.plan);
  if (!planConfig || !isPaidPlan(payment.plan)) {
    throw new AppError('Payment references an invalid subscription plan', 400);
  }
  if (payment.amount !== planConfig.amountInSubunits || payment.currency !== planConfig.currency) {
    throw new AppError('Payment amount or currency does not match the selected plan', 400);
  }
  return planConfig;
};

export const verifyAndCapturePayment = async ({ userId, orderId, paymentId, signature }) => {
  const payment = await Payment.findOne({ providerOrderId: orderId });
  if (!payment) {
    throw new AppError('Payment order not found', 404);
  }

  if (payment.user.toString() !== userId.toString()) {
    throw new AppError('Payment order does not belong to the authenticated user', 403);
  }

  validateOrderPricing(payment);

  if (payment.status === 'captured') {
    if (payment.providerPaymentId === paymentId) {
      const details = await getSubscriptionDetails(userId);
      return {
        alreadyProcessed: true,
        paymentStatus: 'captured',
        ...details,
      };
    }
    throw new AppError('Payment order has already been settled with a different payment', 409);
  }

  const conflictingPayment = await Payment.findOne({
    provider: payment.provider,
    providerPaymentId: paymentId,
    _id: { $ne: payment._id },
  });
  if (conflictingPayment) {
    throw new AppError('Payment ID is already associated with another order', 409);
  }

  const provider = getBillingProvider();
  if (payment.provider !== provider.providerName) {
    throw new AppError(`Payment provider mismatch (${payment.provider})`, 400);
  }

  const isSignatureValid = provider.verifyPaymentSignature({ orderId, paymentId, signature });
  if (!isSignatureValid) {
    await Payment.updateOne(
      { _id: payment._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          failureReason: 'Invalid payment signature',
        },
      }
    );
    throw new AppError('Payment signature verification failed', 400);
  }

  let capturedPayment;
  try {
    capturedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: ['pending', 'failed'] } },
      {
        $set: {
          status: 'captured',
          providerPaymentId: paymentId,
          failureReason: null,
          verifiedAt: new Date(),
        },
      },
      { new: true }
    );
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError('Payment ID has already been processed for another order', 409);
    }
    throw error;
  }

  if (!capturedPayment) {
    const latest = await Payment.findById(payment._id);
    if (latest?.status === 'captured' && latest.providerPaymentId === paymentId) {
      const details = await getSubscriptionDetails(userId);
      return {
        alreadyProcessed: true,
        paymentStatus: 'captured',
        ...details,
      };
    }
    throw new AppError('Payment order has already been settled with a different payment', 409);
  }

  await activatePaidSubscription({
    subscriptionId: payment.subscription,
    userId: payment.user,
    planId: payment.plan,
    providerName: payment.provider,
  });

  const details = await getSubscriptionDetails(userId);
  return {
    alreadyProcessed: false,
    paymentStatus: 'captured',
    ...details,
  };
};

export const completeMockCheckout = async ({ userId, orderId, outcome, failureReason }) => {
  if (env.IS_PRODUCTION || env.BILLING_PROVIDER !== 'mock') {
    throw new AppError('Mock checkout completion is only available in non-production mock mode', 403);
  }

  const payment = await Payment.findOne({ providerOrderId: orderId, provider: 'mock' });
  if (!payment) {
    throw new AppError('Mock payment order not found', 404);
  }

  if (payment.user.toString() !== userId.toString()) {
    throw new AppError('Payment order does not belong to the authenticated user', 403);
  }

  if (outcome === 'failure') {
    const failed = await Payment.findOneAndUpdate(
      { _id: payment._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          failureReason: failureReason || 'Mock payment declined by user',
        },
      },
      { new: true }
    );

    if (!failed) {
      throw new AppError('Only pending payments can be marked as failed', 409);
    }

    const details = await getSubscriptionDetails(userId);
    return {
      paymentStatus: 'failed',
      failureReason: failed.failureReason,
      ...details,
    };
  }

  const provider = getBillingProvider();
  const mockPaymentId = `pay_mock_${crypto.randomBytes(8).toString('hex')}`;
  const signature = provider.signPayment({ orderId, paymentId: mockPaymentId });

  return verifyAndCapturePayment({
    userId,
    orderId,
    paymentId: mockPaymentId,
    signature,
  });
};

export const processWebhook = async ({ rawBody, signature, eventIdHeader }) => {
  const provider = getBillingProvider();
  const isSignatureValid = provider.verifyWebhookSignature({ rawBody, signature });

  if (!isSignatureValid) {
    throw new AppError('Invalid webhook signature', 401);
  }

  let payload;
  try {
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
    payload = JSON.parse(text);
  } catch {
    throw new AppError('Invalid webhook JSON payload', 400);
  }

  const eventType = payload?.event;
  if (!eventType || typeof eventType !== 'string') {
    throw new AppError('Webhook payload missing event type', 400);
  }

  const fallbackDigest = crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody))
    .digest('hex');

  const eventId = eventIdHeader || payload.id || payload.event_id || `evt_${fallbackDigest}`;
  const eventCreatedAt = payload.created_at ? new Date(payload.created_at * 1000) : new Date();
  const paymentEntity = payload?.payload?.payment?.entity || null;
  const entityId = paymentEntity?.id || null;

  let webhookRecord;
  try {
    webhookRecord = await WebhookEvent.create({
      provider: provider.providerName,
      eventId,
      eventType,
      eventCreatedAt,
      entityId,
      status: 'processing',
    });
  } catch (error) {
    if (error.code === 11000) {
      return {
        received: true,
        duplicate: true,
        eventId,
        eventType,
      };
    }
    throw error;
  }

  try {
    let outcomeStatus = 'processed';

    if (eventType === 'payment.captured' && paymentEntity) {
      const orderId = paymentEntity.order_id;
      const providerPaymentId = paymentEntity.id;
      const payment = orderId ? await Payment.findOne({ providerOrderId: orderId }) : null;

      if (!payment || payment.provider !== provider.providerName || !providerPaymentId) {
        outcomeStatus = 'ignored';
      } else {
        const planConfig = validateOrderPricing(payment);
        const webhookAmount = paymentEntity.amount;
        const webhookCurrency = paymentEntity.currency;

        if (
          (webhookAmount !== undefined && Number(webhookAmount) !== planConfig.amountInSubunits) ||
          (webhookCurrency !== undefined &&
            String(webhookCurrency).toUpperCase() !== planConfig.currency)
        ) {
          throw new AppError('Webhook payment amount or currency mismatch', 400);
        }

        if (payment.status === 'captured') {
          if (payment.providerPaymentId !== providerPaymentId) {
            throw new AppError('Payment order already settled with a different payment ID', 409);
          }
          outcomeStatus = 'processed';
        } else {
          const [subscription, paymentOwner] = await Promise.all([
            Subscription.findById(payment.subscription),
            User.findById(payment.user).select('isActive').lean(),
          ]);
          const now = new Date();
          const orderCycleExpired =
            new Date(payment.createdAt.getTime() + BILLING_CYCLE_DAYS * MS_PER_DAY) <= now;
          const cancelledAfterOrder = Boolean(
            subscription?.status === 'cancelled' &&
              subscription?.cancelledAt &&
              subscription.cancelledAt > payment.createdAt
          );
          const staleRelativeToSubscription = Boolean(
            subscription?.lastProviderEventAt && eventCreatedAt < subscription.lastProviderEventAt
          );

          if (
            !subscription ||
            !paymentOwner ||
            orderCycleExpired ||
            cancelledAfterOrder ||
            staleRelativeToSubscription
          ) {
            outcomeStatus = 'ignored';
          } else {
            let captured;
            try {
              captured = await Payment.findOneAndUpdate(
                { _id: payment._id, status: { $in: ['pending', 'failed'] } },
                {
                  $set: {
                    status: 'captured',
                    providerPaymentId,
                    failureReason: null,
                    verifiedAt: now,
                  },
                },
                { new: true }
              );
            } catch (error) {
              if (error.code === 11000) {
                throw new AppError('Duplicate providerPaymentId on webhook capture', 409);
              }
              throw error;
            }

            if (captured) {
              const isUserActive = Boolean(paymentOwner.isActive);
              // Record settled payment and consistent subscription term even when user is disabled,
              // without restoring website schedules or granting application access.
              await activatePaidSubscription({
                subscriptionId: payment.subscription,
                userId: payment.user,
                planId: payment.plan,
                providerName: payment.provider,
                eventTime: eventCreatedAt,
                isUserActive,
              });

              if (!isUserActive) {
                logAuditEvent(
                  'billing.webhook.captured_for_disabled_user',
                  {
                    userId: payment.user.toString(),
                    orderId,
                    paymentId: providerPaymentId,
                    plan: payment.plan,
                  },
                  'warn'
                );
              }
            }
          }
        }
      }
    } else if (eventType === 'payment.failed' && paymentEntity) {
      const orderId = paymentEntity.order_id;
      const payment = orderId ? await Payment.findOne({ providerOrderId: orderId }) : null;

      if (payment && payment.status === 'pending') {
        await Payment.findOneAndUpdate(
          { _id: payment._id, status: 'pending' },
          {
            $set: {
              status: 'failed',
              providerPaymentId: paymentEntity.id || null,
              failureReason: paymentEntity.error_description || 'Payment failed',
            },
          }
        );
      } else {
        outcomeStatus = 'ignored';
      }
    } else {
      outcomeStatus = 'ignored';
    }

    webhookRecord.status = outcomeStatus;
    webhookRecord.processedAt = new Date();
    await webhookRecord.save();

    return {
      received: true,
      duplicate: false,
      eventId,
      eventType,
      status: outcomeStatus,
    };
  } catch (error) {
    webhookRecord.status = 'failed';
    await webhookRecord.save().catch(() => {});
    throw error;
  }
};

export const cancelUserSubscription = async (userId) => {
  await withUserWebsiteQuotaLock(userId, async (lock) => {
    const initialSubscription = await ensureFreeSubscription(userId);
    const subscription = await synchronizeSubscriptionExpirationUnlocked(initialSubscription);

    if (subscription.plan === PLAN_IDS.FREE) {
      throw new AppError('Free plan does not have an active paid subscription to cancel', 400);
    }

    if (subscription.status === 'cancelled') {
      throw new AppError('Subscription is already cancelled', 400);
    }

    await assertQuotaLockHeld(lock);

    subscription.status = 'cancelled';
    subscription.cancelledAt = new Date();
    await subscription.save();
  });

  return getSubscriptionDetails(userId);
};

export const changeSubscriptionPlan = async ({ userId, targetPlanId, activeWebsiteId = null }) => {
  const targetPlan = getPlanConfig(targetPlanId);
  if (!targetPlan) {
    throw new AppError('Invalid subscription plan selected', 400);
  }

  const downgradeResult = await withUserWebsiteQuotaLock(userId, async (lock) => {
    const initialSubscription = await ensureFreeSubscription(userId);
    const subscription = await synchronizeSubscriptionExpirationUnlocked(initialSubscription);

    if (subscription.plan === targetPlanId && subscription.status === 'active') {
      throw new AppError(`You are already on the ${targetPlan.name} plan`, 400);
    }

    if (isUpgrade(subscription.plan, targetPlanId)) {
      throw new AppError('Upgrading to a higher-tier plan requires completing checkout', 400);
    }

    await assertQuotaLockHeld(lock);

    if (targetPlanId === PLAN_IDS.FREE) {
      const now = new Date();
      subscription.plan = PLAN_IDS.FREE;
      subscription.status = 'active';
      subscription.billingProvider = 'free';
      subscription.providerSubscriptionId = null;
      subscription.currentPeriodStart = now;
      subscription.currentPeriodEnd = null;
      subscription.cancelledAt = null;
      await subscription.save();
    } else {
      if (
        subscription.status !== 'active' ||
        !subscription.currentPeriodEnd ||
        subscription.currentPeriodEnd <= new Date()
      ) {
        throw new AppError(
          `Cannot downgrade to ${targetPlan.name} while subscription status is "${subscription.status}". Please renew via checkout or switch to Free.`,
          400
        );
      }

      subscription.plan = targetPlanId;
      await subscription.save();
    }

    return enforceWebsiteLimitOnDowngrade({
      userId,
      targetPlanId,
      preferredActiveWebsiteId: activeWebsiteId,
      pauseReason: 'plan_downgrade_limit',
    });
  });

  const details = await getSubscriptionDetails(userId);
  return {
    ...details,
    downgradeSummary: downgradeResult,
  };
};

export const selectActiveWebsiteForUser = async ({ userId, websiteId }) => {
  await withUserWebsiteQuotaLock(userId, async (lock) => {
    const initialSubscription = await ensureFreeSubscription(userId);
    const subscription = await synchronizeSubscriptionExpirationUnlocked(initialSubscription);

    const effectivePlanId = getEffectivePlanId(subscription);
    const plan = getPlanConfig(effectivePlanId);

    const targetWebsite = await Website.findOne({ _id: websiteId, user: userId });
    if (!targetWebsite) {
      throw new AppError('Website not found for your account', 404);
    }

    await assertQuotaLockHeld(lock);

    if (!plan.isUnlimitedWebsites) {
      const otherActive = await Website.find({
        user: userId,
        _id: { $ne: targetWebsite._id },
        status: 'active',
      }).sort({ createdAt: 1 });

      const slotsRemainingForOthers = Math.max(0, plan.maxWebsites - 1);
      if (otherActive.length > slotsRemainingForOthers) {
        const excessIds = otherActive.slice(slotsRemainingForOthers).map((site) => site._id);

        await Website.updateMany(
          { _id: { $in: excessIds } },
          {
            $set: {
              status: 'paused',
              pausedReason: 'plan_downgrade_limit',
              nextAuditAt: null,
              schedulerSkippedAt: null,
              auditFrequencyMinutes: plan.auditFrequencyMinutes,
              lastQuotaTransitionToken: `select-pause-${crypto.randomUUID()}`,
            },
            $inc: { quotaRevision: 1 },
          }
        );
      }
    }

    targetWebsite.status = 'active';
    targetWebsite.pausedReason = null;
    targetWebsite.schedulerSkippedAt = null;
    targetWebsite.auditFrequencyMinutes = plan.auditFrequencyMinutes;
    targetWebsite.lastQuotaTransitionToken = `select-active-${crypto.randomUUID()}`;
    targetWebsite.quotaRevision = (targetWebsite.quotaRevision || 0) + 1;
    if (!targetWebsite.nextAuditAt) {
      targetWebsite.nextAuditAt = calculateNextAuditDate(plan.auditFrequencyMinutes);
    }
    await targetWebsite.save();
  });

  return getSubscriptionDetails(userId);
};
