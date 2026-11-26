import crypto from 'node:crypto';
import { PLAN_IDS } from '../config/plans.js';
import Subscription from '../models/Subscription.js';
import { AppError } from './AppError.js';

const DEFAULT_LEASE_TTL_MS = 15_000;
const DEFAULT_ACQUIRE_TIMEOUT_MS = 12_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ensureSubscriptionRecord = async (userId) => {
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

export const acquireUserQuotaLock = async (
  userId,
  { leaseTtlMs = DEFAULT_LEASE_TTL_MS, acquireTimeoutMs = DEFAULT_ACQUIRE_TIMEOUT_MS } = {}
) => {
  await ensureSubscriptionRecord(userId);

  const token = crypto.randomUUID();
  const deadline = Date.now() + acquireTimeoutMs;

  while (Date.now() <= deadline) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + leaseTtlMs);

    const acquired = await Subscription.findOneAndUpdate(
      {
        user: userId,
        $or: [
          { 'websiteQuotaLock.token': null },
          { 'websiteQuotaLock.token': { $exists: false } },
          { 'websiteQuotaLock.expiresAt': { $lte: now } },
        ],
      },
      {
        $set: {
          'websiteQuotaLock.token': token,
          'websiteQuotaLock.expiresAt': expiresAt,
        },
      },
      { new: true }
    );

    if (acquired) {
      return {
        userId,
        token,
        expiresAt,
        leaseTtlMs,
      };
    }

    const jitterMs = 20 + Math.floor(Math.random() * 25);
    await sleep(jitterMs);
  }

  throw new AppError('Could not acquire website quota lock; please retry shortly.', 409);
};

export const isQuotaLockOwnedBy = async (lock, { minRemainingMs = 0 } = {}) => {
  if (!lock?.userId || !lock?.token) {
    return false;
  }

  const thresholdDate = new Date(Date.now() + Math.max(0, minRemainingMs));
  return Boolean(
    await Subscription.exists({
      user: lock.userId,
      'websiteQuotaLock.token': lock.token,
      'websiteQuotaLock.expiresAt': { $gt: thresholdDate },
    })
  );
};

export const assertQuotaLockHeld = async (lock, { minRemainingMs } = {}) => {
  if (!lock?.userId || !lock?.token) {
    throw new AppError('Invalid website quota lock context', 500);
  }

  const defaultHeadroom = Math.min(
    1_000,
    Math.floor((lock.leaseTtlMs || DEFAULT_LEASE_TTL_MS) * 0.15)
  );
  const headroom = typeof minRemainingMs === 'number' ? minRemainingMs : defaultHeadroom;

  const stillHeld = await isQuotaLockOwnedBy(lock, { minRemainingMs: headroom });

  if (!stillHeld) {
    throw new AppError('Website quota lock expired before operation completed. Please retry.', 409);
  }
};

export const releaseUserQuotaLock = async (lock) => {
  if (!lock?.userId || !lock?.token) {
    return;
  }

  // Only the matching token owner can release its own lock; expired locks cannot unset a newer owner's token.
  await Subscription.updateOne(
    {
      user: lock.userId,
      'websiteQuotaLock.token': lock.token,
    },
    {
      $set: {
        'websiteQuotaLock.token': null,
        'websiteQuotaLock.expiresAt': null,
      },
    }
  );
};

export const withUserWebsiteQuotaLock = async (userId, operation, options = {}) => {
  const lock = await acquireUserQuotaLock(userId, options);
  try {
    return await operation(lock);
  } finally {
    await releaseUserQuotaLock(lock).catch((err) => {
      console.error('[quotaLock] Failed to release lock:', err.message);
    });
  }
};
