import crypto from 'node:crypto';
import { getPlanConfig } from '../../config/plans.js';
import { AiRecommendation } from '../../models/AiRecommendation.js';
import { Audit } from '../../models/Audit.js';
import { AuditPage } from '../../models/AuditPage.js';
import User from '../../models/User.js';
import Website from '../../models/Website.js';
import { AppError } from '../../utils/AppError.js';
import {
  assertQuotaLockHeld,
  isQuotaLockOwnedBy,
  withUserWebsiteQuotaLock,
} from '../../utils/quotaLock.js';
import {
  ensureFreeSubscription,
  getEffectivePlanId,
  synchronizeSubscriptionExpirationUnlocked,
} from '../billing/SubscriptionService.js';
import { parseAndNormalizeUrl, resolveAndPinHost } from '../security/ssrfGuard.js';

const MS_PER_MINUTE = 60 * 1000;

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const calculateNextAuditDate = (frequencyMinutes) =>
  new Date(Date.now() + frequencyMinutes * MS_PER_MINUTE);

const getActiveUserAndPlanUnlocked = async (userId) => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError('User account not found', 401);
  }
  if (!user.isActive) {
    throw new AppError('Account is disabled', 403);
  }

  const initialSubscription = await ensureFreeSubscription(userId);
  const subscription = await synchronizeSubscriptionExpirationUnlocked(initialSubscription);
  const effectivePlanId = getEffectivePlanId(subscription);
  const planConfig = getPlanConfig(effectivePlanId);

  const isWithinPaidCancelGrace =
    subscription.status === 'cancelled' &&
    subscription.plan !== 'FREE' &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodEnd > new Date();

  if (subscription.status !== 'active' && !isWithinPaidCancelGrace) {
    throw new AppError(
      `Subscription status "${subscription.status}" does not permit this operation`,
      403
    );
  }

  return { subscription, planConfig };
};

const validateAndResolveUrl = async (rawUrl, { dnsLookup } = {}) => {
  const parsed = parseAndNormalizeUrl(rawUrl);
  await resolveAndPinHost(parsed.hostname, dnsLookup ? { dnsLookup } : undefined);
  return parsed;
};

// Cascade cleanup of Audit and AuditPage records before removing Website.
const cleanupWebsiteDependents = async (websiteId) => {
  await Audit.updateMany(
    { website: websiteId, status: { $in: ['queued', 'running'] } },
    {
      $set: {
        status: 'cancelled',
        activeLock: null,
        workerId: null,
        lockedAt: null,
        lockExpiresAt: null,
        heartbeatAt: null,
      },
    }
  );
  await AiRecommendation.deleteMany({ website: websiteId });
  await AuditPage.deleteMany({ website: websiteId });
  await Audit.deleteMany({ website: websiteId });
};

export const createWebsite = async (
  { userId, name, url },
  { dnsLookup, beforeWebsiteWrite, lockOptions } = {}
) => {
  // Perform SSRF & external DNS resolution before acquiring per-user quota lock so slow DNS never exhausts lease TTL.
  const parsedUrl = await validateAndResolveUrl(url, { dnsLookup });

  return withUserWebsiteQuotaLock(
    userId,
    async (lock) => {
      const { planConfig } = await getActiveUserAndPlanUnlocked(userId);

      const totalWebsites = await Website.countDocuments({ user: userId });
      if (!planConfig.isUnlimitedWebsites && totalWebsites >= planConfig.maxWebsites) {
        throw new AppError(
          `Website limit reached for the ${planConfig.name} plan (${planConfig.maxWebsites} maximum). Upgrade your plan or remove existing websites before adding more.`,
          403
        );
      }

      const existingDuplicate = await Website.findOne({
        user: userId,
        normalizedUrl: parsedUrl.normalizedUrl,
      });
      if (existingDuplicate) {
        throw new AppError('A website with this URL already exists in your account', 409);
      }

      await assertQuotaLockHeld(lock);

      if (typeof beforeWebsiteWrite === 'function') {
        await beforeWebsiteWrite(lock);
      }

      let website;
      try {
        website = await Website.create({
          user: userId,
          name: name.trim(),
          url: parsedUrl.normalizedUrl,
          normalizedUrl: parsedUrl.normalizedUrl,
          status: 'active',
          pausedReason: null,
          auditFrequencyMinutes: planConfig.auditFrequencyMinutes,
          nextAuditAt: calculateNextAuditDate(planConfig.auditFrequencyMinutes),
        });
      } catch (error) {
        if (error.code === 11000) {
          throw new AppError('A website with this URL already exists in your account', 409);
        }
        throw error;
      }

      // Post-write fencing & compensating rollback if lock expired before/during insert.
      const stillOwned = await isQuotaLockOwnedBy(lock);
      const postWriteCount = !planConfig.isUnlimitedWebsites
        ? await Website.countDocuments({ user: userId })
        : 0;
      const overQuota = !planConfig.isUnlimitedWebsites && postWriteCount > planConfig.maxWebsites;

      if (!stillOwned || overQuota) {
        await Website.deleteOne({ _id: website._id, user: userId });
        throw new AppError(
          overQuota
            ? `Website limit reached for the ${planConfig.name} plan (${planConfig.maxWebsites} maximum). Upgrade your plan or remove existing websites before adding more.`
            : 'Website quota lock expired during creation; please retry.',
          overQuota ? 403 : 409
        );
      }

      return website.toSafeObject();
    },
    lockOptions
  );
};

export const getWebsites = async ({
  userId,
  page = 1,
  limit = 10,
  status,
  search,
  sortBy = 'createdAt',
  sortOrder = 'desc',
}) => {
  const filter = { user: userId };
  if (status) {
    filter.status = status;
  }
  if (search) {
    const searchRegex = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: searchRegex }, { url: searchRegex }];
  }

  const sortDirection = sortOrder === 'asc' ? 1 : -1;
  const skip = (page - 1) * limit;

  const [websites, total, activeCount, pausedCount] = await Promise.all([
    Website.find(filter)
      .sort({ [sortBy]: sortDirection, _id: sortDirection })
      .skip(skip)
      .limit(limit),
    Website.countDocuments(filter),
    Website.countDocuments({ user: userId, status: 'active' }),
    Website.countDocuments({ user: userId, status: 'paused' }),
  ]);

  return {
    websites: websites.map((site) => site.toSafeObject()),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
    counts: {
      total: activeCount + pausedCount,
      active: activeCount,
      paused: pausedCount,
    },
  };
};

export const getWebsiteById = async ({ userId, websiteId }) => {
  const website = await Website.findOne({ _id: websiteId, user: userId });
  if (!website) {
    throw new AppError('Website not found', 404);
  }
  return website.toSafeObject();
};

export const updateWebsite = async ({ userId, websiteId, name, url }, { dnsLookup } = {}) => {
  const website = await Website.findOne({ _id: websiteId, user: userId });
  if (!website) {
    throw new AppError('Website not found', 404);
  }

  if (name !== undefined) {
    website.name = name.trim();
  }

  if (url !== undefined) {
    const parsedUrl = await validateAndResolveUrl(url, { dnsLookup });
    if (parsedUrl.normalizedUrl !== website.normalizedUrl) {
      const duplicate = await Website.findOne({
        user: userId,
        normalizedUrl: parsedUrl.normalizedUrl,
        _id: { $ne: website._id },
      });
      if (duplicate) {
        throw new AppError('A website with this URL already exists in your account', 409);
      }
      website.url = parsedUrl.normalizedUrl;
      website.normalizedUrl = parsedUrl.normalizedUrl;
    }
  }

  try {
    await website.save();
    return website.toSafeObject();
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError('A website with this URL already exists in your account', 409);
    }
    throw error;
  }
};

export const pauseWebsite = async ({ userId, websiteId, reason = 'user_paused' }) =>
  withUserWebsiteQuotaLock(userId, async (lock) => {
    await assertQuotaLockHeld(lock);

    const website = await Website.findOne({ _id: websiteId, user: userId });
    if (!website) {
      throw new AppError('Website not found', 404);
    }

    if (website.status === 'paused') {
      if (website.nextAuditAt !== null) {
        await Website.updateOne(
          { _id: website._id, user: userId },
          {
            $set: {
              nextAuditAt: null,
              schedulerSkippedAt: null,
            },
          }
        );
        website.nextAuditAt = null;
      }
      return website.toSafeObject();
    }

    const updated = await Website.findOneAndUpdate(
      { _id: website._id, user: userId },
      {
        $set: {
          status: 'paused',
          pausedReason: reason,
          nextAuditAt: null,
          schedulerSkippedAt: null,
          lastQuotaTransitionToken: `pause-${crypto.randomUUID()}`,
        },
        $inc: { quotaRevision: 1 },
      },
      { new: true }
    );

    return updated.toSafeObject();
  });

export const resumeWebsite = async (
  { userId, websiteId },
  { beforeWebsiteSave, afterWebsiteSave, lockOptions } = {}
) =>
  withUserWebsiteQuotaLock(
    userId,
    async (lock) => {
      const { planConfig } = await getActiveUserAndPlanUnlocked(userId);

      const website = await Website.findOne({ _id: websiteId, user: userId });
      if (!website) {
        throw new AppError('Website not found', 404);
      }

      if (website.status === 'active') {
        let dirty = false;
        if (website.auditFrequencyMinutes !== planConfig.auditFrequencyMinutes) {
          website.auditFrequencyMinutes = planConfig.auditFrequencyMinutes;
          dirty = true;
        }
        if (!website.nextAuditAt) {
          website.nextAuditAt = calculateNextAuditDate(planConfig.auditFrequencyMinutes);
          dirty = true;
        }
        if (dirty) {
          await website.save();
        }
        return website.toSafeObject();
      }

      if (!planConfig.isUnlimitedWebsites) {
        const activeCount = await Website.countDocuments({ user: userId, status: 'active' });
        if (activeCount >= planConfig.maxWebsites) {
          throw new AppError(
            `Active website limit reached for the ${planConfig.name} plan (${planConfig.maxWebsites} maximum). Pause another active website or upgrade your plan to resume this website.`,
            403
          );
        }
      }

      await assertQuotaLockHeld(lock);

      if (typeof beforeWebsiteSave === 'function') {
        await beforeWebsiteSave(lock);
      }

      const previousPausedReason = website.pausedReason;
      const previousRevision = website.quotaRevision || 0;
      const targetRevision = previousRevision + 1;
      const transitionToken = `resume-${crypto.randomUUID()}`;

      // Conditional forward transition ensures concurrent state updates fail safely instead of being overwritten.
      const updatedWebsite = await Website.findOneAndUpdate(
        {
          _id: website._id,
          user: userId,
          status: 'paused',
          $or: [{ quotaRevision: previousRevision }, { quotaRevision: { $exists: false } }],
        },
        {
          $set: {
            status: 'active',
            pausedReason: null,
            schedulerSkippedAt: null,
            auditFrequencyMinutes: planConfig.auditFrequencyMinutes,
            nextAuditAt: calculateNextAuditDate(planConfig.auditFrequencyMinutes),
            lastQuotaTransitionToken: transitionToken,
            quotaRevision: targetRevision,
          },
        },
        { new: true }
      );

      if (!updatedWebsite) {
        throw new AppError('Website state changed concurrently during resume; please retry.', 409);
      }

      if (typeof afterWebsiteSave === 'function') {
        await afterWebsiteSave(lock, updatedWebsite);
      }

      // Post-write fencing & strictly transitionToken/revision-scoped compensating rollback.
      const stillOwned = await isQuotaLockOwnedBy(lock);
      const postActiveCount = !planConfig.isUnlimitedWebsites
        ? await Website.countDocuments({ user: userId, status: 'active' })
        : 0;
      const overQuota =
        !planConfig.isUnlimitedWebsites && postActiveCount > planConfig.maxWebsites;

      if (!stillOwned || overQuota) {
        await Website.updateOne(
          {
            _id: website._id,
            user: userId,
            status: 'active',
            quotaRevision: targetRevision,
            lastQuotaTransitionToken: transitionToken,
          },
          {
            $set: {
              status: 'paused',
              pausedReason: previousPausedReason || 'plan_downgrade_limit',
              nextAuditAt: null,
              lastQuotaTransitionToken: `rollback-${transitionToken}`,
            },
            $inc: { quotaRevision: 1 },
          }
        );

        // If another operation overwrote our activation before we rolled back, report conflict without clobbering it.
        throw new AppError(
          overQuota
            ? `Active website limit reached for the ${planConfig.name} plan (${planConfig.maxWebsites} maximum). Pause another active website or upgrade your plan to resume this website.`
            : 'Website quota lock expired during resume; please retry.',
          overQuota ? 403 : 409
        );
      }

      return updatedWebsite.toSafeObject();
    },
    lockOptions
  );

export const deleteWebsite = async ({ userId, websiteId }) => {
  const website = await Website.findOne({ _id: websiteId, user: userId });
  if (!website) {
    throw new AppError('Website not found', 404);
  }

  await cleanupWebsiteDependents(website._id);
  const deleted = await Website.findOneAndDelete({ _id: website._id, user: userId });

  return {
    deleted: true,
    websiteId: deleted ? deleted._id.toString() : website._id.toString(),
  };
};
