import { getPlanConfig } from '../config/plans.js';
import Website from '../models/Website.js';
import {
  ensureFreeSubscription,
  getEffectivePlanId,
  synchronizeSubscriptionExpiration,
} from '../services/billing/SubscriptionService.js';
import { AppError } from '../utils/AppError.js';

const resolveSubscriptionContext = async (req) => {
  if (req.subscription && req.planConfig && req.entitlements) {
    return;
  }

  if (!req.user?.id) {
    throw new AppError('Authentication required', 401);
  }

  const initialSubscription = await ensureFreeSubscription(req.user.id);
  const subscription = await synchronizeSubscriptionExpiration(initialSubscription);

  const effectivePlanId = getEffectivePlanId(subscription);
  const planConfig = getPlanConfig(effectivePlanId);

  req.subscription = subscription;
  req.planConfig = planConfig;
  req.entitlements = {
    plan: effectivePlanId,
    status: subscription.status,
    maxWebsites: planConfig.maxWebsites,
    isUnlimitedWebsites: planConfig.isUnlimitedWebsites,
    auditFrequencyMinutes: planConfig.auditFrequencyMinutes,
    aiSuggestionsEnabled: planConfig.aiSuggestionsEnabled,
    jobPriority: planConfig.jobPriority,
  };
};

const assertActiveSubscription = (subscription) => {
  const { status, currentPeriodEnd, plan } = subscription;
  const isWithinPaidCancelGrace =
    status === 'cancelled' && plan !== 'FREE' && currentPeriodEnd && currentPeriodEnd > new Date();

  if (status !== 'active' && !isWithinPaidCancelGrace) {
    throw new AppError(
      `Subscription status "${status}" does not permit this operation. Please update your billing plan.`,
      403
    );
  }
};

export const loadSubscriptionContext = async (req, _res, next) => {
  try {
    await resolveSubscriptionContext(req);
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireActiveSubscription = async (req, _res, next) => {
  try {
    await resolveSubscriptionContext(req);
    assertActiveSubscription(req.subscription);
    return next();
  } catch (error) {
    return next(error);
  }
};

export const enforceWebsiteLimit = async (req, _res, next) => {
  try {
    await resolveSubscriptionContext(req);
    assertActiveSubscription(req.subscription);

    const { planConfig } = req;
    if (planConfig.isUnlimitedWebsites) {
      return next();
    }

    const totalWebsites = await Website.countDocuments({ user: req.user.id });
    if (totalWebsites >= planConfig.maxWebsites) {
      throw new AppError(
        `Website limit reached for the ${planConfig.name} plan (${planConfig.maxWebsites} maximum). Upgrade your plan or remove existing websites before adding more.`,
        403
      );
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireAiAccess = async (req, _res, next) => {
  try {
    await resolveSubscriptionContext(req);
    assertActiveSubscription(req.subscription);

    if (!req.planConfig.aiSuggestionsEnabled) {
      throw new AppError(
        'AI optimization suggestions require an active Pro or Business subscription.',
        403
      );
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

export const enforceAuditFrequency = (requestedMinutesAccessor) => async (req, _res, next) => {
  try {
    await resolveSubscriptionContext(req);
    assertActiveSubscription(req.subscription);

    const requestedMinutes = Number(requestedMinutesAccessor(req));
    if (
      Number.isFinite(requestedMinutes) &&
      requestedMinutes < req.planConfig.auditFrequencyMinutes
    ) {
      throw new AppError(
        `Your ${req.planConfig.name} plan supports a minimum audit interval of ${req.planConfig.auditFrequencyLabel}.`,
        403
      );
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

export const attachAuditEntitlements = loadSubscriptionContext;
