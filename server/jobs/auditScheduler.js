import crypto from 'node:crypto';
import cron from 'node-cron';
import { getPlanConfig } from '../config/plans.js';
import SchedulerLock from '../models/SchedulerLock.js';
import User from '../models/User.js';
import Website from '../models/Website.js';
import {
  isSubscriptionEligibleForAudits,
  reconcileStaleWebsitesAuditMetadata,
} from '../services/audits/auditService.js';
import {
  ensureFreeSubscription,
  getEffectivePlanId,
  synchronizeSubscriptionExpiration,
} from '../services/billing/SubscriptionService.js';
import { logAuditEvent } from '../utils/auditLogger.js';
import { enqueueAuditJob } from '../workers/auditQueueService.js';
import {
  resolvePriorityForPlan,
  SCHEDULER_DEFAULTS,
  WORKER_DEFAULTS,
} from '../workers/workerConfig.js';

const MS_PER_MINUTE = 60 * 1000;

export const acquireSchedulerLease = async ({
  lockKey = SCHEDULER_DEFAULTS.LOCK_KEY,
  ownerId,
  leaseDurationMs = SCHEDULER_DEFAULTS.LEASE_DURATION_MS,
  now = new Date(),
}) => {
  const lockExpiresAt = new Date(now.getTime() + leaseDurationMs);
  try {
    return await SchedulerLock.findOneAndUpdate(
      {
        key: lockKey,
        $or: [
          { ownerId: null },
          { ownerId: { $exists: false } },
          { lockExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          ownerId,
          lockedAt: now,
          lockExpiresAt,
          heartbeatAt: now,
        },
        $setOnInsert: { key: lockKey },
      },
      { upsert: true, new: true }
    );
  } catch (error) {
    if (error?.code === 11000) {
      return null;
    }
    throw error;
  }
};

export const renewSchedulerLease = async ({
  lockKey = SCHEDULER_DEFAULTS.LOCK_KEY,
  ownerId,
  leaseDurationMs = SCHEDULER_DEFAULTS.LEASE_DURATION_MS,
  now = new Date(),
}) =>
  SchedulerLock.findOneAndUpdate(
    {
      key: lockKey,
      ownerId,
      lockExpiresAt: { $gt: now },
    },
    {
      $set: {
        heartbeatAt: now,
        lockExpiresAt: new Date(now.getTime() + leaseDurationMs),
      },
    },
    { new: true }
  );

export const releaseSchedulerLease = async ({
  lockKey = SCHEDULER_DEFAULTS.LOCK_KEY,
  ownerId,
  now = new Date(),
}) => {
  await SchedulerLock.updateOne(
    { key: lockKey, ownerId },
    {
      $set: {
        ownerId: null,
        lockedAt: null,
        lockExpiresAt: null,
        heartbeatAt: null,
        lastCycleAt: now,
      },
    }
  );
};

export const createAuditScheduler = ({
  schedulerId = `scheduler-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  lockKey = SCHEDULER_DEFAULTS.LOCK_KEY,
  cronExpression = SCHEDULER_DEFAULTS.CRON_EXPRESSION,
  leaseDurationMs = SCHEDULER_DEFAULTS.LEASE_DURATION_MS,
  batchLimit = SCHEDULER_DEFAULTS.BATCH_LIMIT,
  skipBackoffMinutes = SCHEDULER_DEFAULTS.SKIP_BACKOFF_MINUTES,
} = {}) => {
  let cronTask = null;
  let isStarted = false;
  let isStopping = false;
  let activeCyclePromise = null;

  const runCycle = async ({ now = new Date(), onBeforeWebsiteProcess } = {}) => {
    if (isStopping) {
      return {
        acquired: false,
        reason: 'shutting_down',
        scanned: 0,
        enqueued: 0,
        duplicates: 0,
        skipped: 0,
      };
    }

    // Use a single coherent virtual clock base per cycle so lease checks and schedule updates agree.
    const baseNowMs = (now instanceof Date ? now : new Date(now)).getTime();
    const wallStartMs = Date.now();
    const getCycleNow = () => new Date(baseNowMs + (Date.now() - wallStartMs));

    const cycleStartedAt = Date.now();
    const lock = await acquireSchedulerLease({
      lockKey,
      ownerId: schedulerId,
      leaseDurationMs,
      now: getCycleNow(),
    });

    if (!lock) {
      logAuditEvent('scheduler_lock_skipped', { schedulerId, lockKey });
      return {
        acquired: false,
        reason: 'lock_held',
        scanned: 0,
        enqueued: 0,
        duplicates: 0,
        skipped: 0,
      };
    }

    logAuditEvent('scheduler_cycle_started', { schedulerId, lockKey });

    let scanned = 0;
    let enqueued = 0;
    let duplicates = 0;
    let skipped = 0;
    let ownershipLost = false;

    const verifySchedulerLease = async () => {
      const stillOwned = await SchedulerLock.exists({
        key: lockKey,
        ownerId: schedulerId,
        lockExpiresAt: { $gt: getCycleNow() },
      });
      if (!stillOwned) {
        ownershipLost = true;
        logAuditEvent('scheduler_ownership_lost', { schedulerId, lockKey }, 'warn');
        return false;
      }
      return true;
    };

    const promoteNewlyEligibleSkippedWebsites = async (checkNow) => {
      const candidates = await Website.find({
        status: 'active',
        schedulerSkippedAt: { $ne: null },
        nextAuditAt: { $gt: checkNow },
      })
        .sort({ schedulerSkippedAt: 1 })
        .limit(15);

      for (const skippedSite of candidates) {
        const [user, initialSub] = await Promise.all([
          User.findById(skippedSite.user).select('isActive'),
          ensureFreeSubscription(skippedSite.user),
        ]);
        if (!user || !user.isActive) {
          continue;
        }
        const syncedSub = await synchronizeSubscriptionExpiration(initialSub);
        if (!isSubscriptionEligibleForAudits(syncedSub, checkNow)) {
          continue;
        }
        await Website.updateOne(
          { _id: skippedSite._id, status: 'active', schedulerSkippedAt: { $ne: null } },
          { $set: { nextAuditAt: checkNow, schedulerSkippedAt: null } }
        );
      }
    };

    try {
      await reconcileStaleWebsitesAuditMetadata({ limit: 20 }).catch(() => {});

      const initialNow = getCycleNow();
      await promoteNewlyEligibleSkippedWebsites(initialNow).catch(() => {});

      const dueWebsites = await Website.find({
        status: 'active',
        $or: [{ nextAuditAt: null }, { nextAuditAt: { $lte: initialNow } }],
      })
        .sort({ nextAuditAt: 1, createdAt: 1 })
        .limit(batchLimit);

      for (const candidate of dueWebsites) {
        if (isStopping) {
          break;
        }

        if (typeof onBeforeWebsiteProcess === 'function') {
          await onBeforeWebsiteProcess(candidate);
        }

        const renewed = await renewSchedulerLease({
          lockKey,
          ownerId: schedulerId,
          leaseDurationMs,
          now: getCycleNow(),
        });
        if (!renewed) {
          ownershipLost = true;
          logAuditEvent('scheduler_ownership_lost', { schedulerId, lockKey }, 'warn');
          break;
        }

        scanned += 1;
        const stepNow = getCycleNow();

        const user = await User.findById(candidate.user).select('isActive');
        if (!user || !user.isActive) {
          skipped += 1;
          if (await verifySchedulerLease()) {
            await Website.updateOne(
              { _id: candidate._id, status: 'active' },
              {
                $set: {
                  nextAuditAt: new Date(stepNow.getTime() + skipBackoffMinutes * MS_PER_MINUTE),
                  schedulerSkippedAt: stepNow,
                },
              }
            );
          } else {
            break;
          }
          continue;
        }

        const initialSub = await ensureFreeSubscription(candidate.user);
        const syncedSub = await synchronizeSubscriptionExpiration(initialSub);
        if (!isSubscriptionEligibleForAudits(syncedSub, stepNow)) {
          skipped += 1;
          if (await verifySchedulerLease()) {
            await Website.updateOne(
              { _id: candidate._id, status: 'active' },
              {
                $set: {
                  nextAuditAt: new Date(stepNow.getTime() + skipBackoffMinutes * MS_PER_MINUTE),
                  schedulerSkippedAt: stepNow,
                },
              }
            );
          } else {
            break;
          }
          continue;
        }

        const freshWebsite = await Website.findById(candidate._id);
        if (!freshWebsite || freshWebsite.status !== 'active') {
          skipped += 1;
          continue;
        }

        const effectivePlanId = getEffectivePlanId(syncedSub);
        const planConfig = getPlanConfig(effectivePlanId);
        const { priority, priorityWeight } = resolvePriorityForPlan(effectivePlanId);
        const nextAuditAt = new Date(
          stepNow.getTime() + planConfig.auditFrequencyMinutes * MS_PER_MINUTE
        );

        // Verify lease ownership right before enqueueing or advancing Website.nextAuditAt.
        if (!(await verifySchedulerLease())) {
          break;
        }

        const enqueueResult = await enqueueAuditJob({
          userId: freshWebsite.user,
          websiteId: freshWebsite._id,
          targetUrl: freshWebsite.url,
          triggerType: 'scheduled',
          priority,
          priorityWeight,
          maxAttempts: WORKER_DEFAULTS.MAX_ATTEMPTS,
          nextRunAt: stepNow,
        });

        // Re-verify lease before advancing nextAuditAt (and only advance if enqueue succeeded or duplicate existed).
        if (!(await verifySchedulerLease())) {
          break;
        }

        await Website.updateOne(
          { _id: freshWebsite._id, status: 'active' },
          {
            $set: {
              auditFrequencyMinutes: planConfig.auditFrequencyMinutes,
              nextAuditAt,
              schedulerSkippedAt: null,
            },
          }
        );

        if (enqueueResult.queued) {
          enqueued += 1;
        } else if (enqueueResult.duplicate) {
          duplicates += 1;
        }
      }

      logAuditEvent('scheduler_cycle_completed', {
        schedulerId,
        scanned,
        enqueued,
        duplicates,
        skipped,
        ownershipLost,
        durationMs: Date.now() - cycleStartedAt,
      });

      return { acquired: true, ownershipLost, scanned, enqueued, duplicates, skipped };
    } finally {
      await releaseSchedulerLease({
        lockKey,
        ownerId: schedulerId,
        now: getCycleNow(),
      }).catch(() => {});
    }
  };

  const triggerScheduledCycle = async () => {
    if (activeCyclePromise || isStopping) {
      return activeCyclePromise;
    }
    activeCyclePromise = runCycle().finally(() => {
      activeCyclePromise = null;
    });
    return activeCyclePromise;
  };

  const start = () => {
    if (isStarted) {
      return false;
    }
    if (!cron.validate(cronExpression)) {
      throw new Error(`Invalid cron expression: ${cronExpression}`);
    }
    isStarted = true;
    isStopping = false;
    cronTask = cron.schedule(cronExpression, () => {
      triggerScheduledCycle().catch((error) => {
        logAuditEvent(
          'scheduler_cycle_error',
          { schedulerId, message: error?.message || 'Scheduler error' },
          'error'
        );
      });
    });
    return true;
  };

  const stop = async () => {
    isStopping = true;
    isStarted = false;
    if (cronTask) {
      cronTask.stop();
      if (typeof cronTask.destroy === 'function') {
        cronTask.destroy();
      }
      cronTask = null;
    }
    if (activeCyclePromise) {
      await Promise.allSettled([activeCyclePromise]);
    }
  };

  return {
    schedulerId,
    start,
    stop,
    runCycle,
    getState: () => ({
      schedulerId,
      isStarted,
      isStopping,
      hasActiveCycle: Boolean(activeCyclePromise),
    }),
  };
};
