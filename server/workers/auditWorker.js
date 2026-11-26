import crypto from 'node:crypto';
import { executeClaimedAudit } from '../services/audits/auditService.js';
import { logAuditEvent } from '../utils/auditLogger.js';
import {
  assertWorkerOwnsAudit,
  claimNextAuditJob,
  renewAuditLease,
  scheduleAuditRetryOrFailure,
} from './auditQueueService.js';
import { WORKER_DEFAULTS } from './workerConfig.js';

export const createAuditWorker = ({
  workerId = `worker-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  pollIntervalMs = WORKER_DEFAULTS.POLL_INTERVAL_MS,
  leaseDurationMs = WORKER_DEFAULTS.LEASE_DURATION_MS,
  heartbeatIntervalMs = WORKER_DEFAULTS.HEARTBEAT_INTERVAL_MS,
  shutdownGraceMs = WORKER_DEFAULTS.SHUTDOWN_GRACE_MS,
  fairnessHighStreakLimit = WORKER_DEFAULTS.FAIRNESS_HIGH_STREAK_LIMIT,
  normalAgingThresholdMs = WORKER_DEFAULTS.NORMAL_AGING_THRESHOLD_MS,
  backoffConfig = {},
  crawlDeps = {},
  executeAuditFn = executeClaimedAudit,
} = {}) => {
  let isStarted = false;
  let isShuttingDown = false;
  let pollTimer = null;
  let inPollPass = false;
  let highPriorityStreak = 0;
  const activeJobs = new Set();

  const processClaimedJob = async (claimed) => {
    const executionId = claimed.executionId || null;
    let ownershipLost = false;

    const heartbeatTimer = setInterval(async () => {
      try {
        const renewed = await renewAuditLease({
          auditId: claimed._id,
          workerId,
          executionId,
          leaseDurationMs,
        });
        if (!renewed) {
          ownershipLost = true;
          logAuditEvent(
            'worker_ownership_lost',
            {
              auditId: claimed._id.toString(),
              websiteId: claimed.website.toString(),
              workerId,
              executionId,
              attempt: claimed.attempts,
            },
            'warn'
          );
        }
      } catch {
        // Transient heartbeat failure will be re-checked by assertWorkerOwnsAudit before writes.
      }
    }, heartbeatIntervalMs);

    if (typeof heartbeatTimer.unref === 'function') {
      heartbeatTimer.unref();
    }

    const ownershipGuard = async () => {
      if (ownershipLost) {
        const err = new Error('Worker lost audit lease during heartbeat check');
        err.code = 'WORKER_OWNERSHIP_LOST';
        throw err;
      }
      await assertWorkerOwnsAudit({
        auditId: claimed._id,
        workerId,
        executionId,
      });
    };

    try {
      const completed = await executeAuditFn(
        {
          audit: claimed,
          workerId,
          executionId,
          ownershipGuard,
        },
        crawlDeps
      );
      return { processed: true, status: 'completed', audit: completed };
    } catch (error) {
      if (ownershipLost || error?.code === 'WORKER_OWNERSHIP_LOST') {
        logAuditEvent(
          'worker_ownership_lost',
          {
            auditId: claimed._id.toString(),
            websiteId: claimed.website.toString(),
            workerId,
            executionId,
            attempt: claimed.attempts,
          },
          'warn'
        );
        return { processed: true, status: 'ownership_lost', audit: null };
      }

      const outcome = await scheduleAuditRetryOrFailure({
        audit: claimed,
        workerId,
        executionId,
        error,
        rootFailureCode: error?.rootFailureCode || null,
        backoffConfig,
      });

      return {
        processed: true,
        status: outcome.retried ? 'retried' : 'failed',
        audit: outcome.audit,
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  };

  const runOnce = async () => {
    if (isShuttingDown) {
      return { processed: false, reason: 'shutting_down' };
    }

    const claimed = await claimNextAuditJob({
      workerId,
      leaseDurationMs,
      highPriorityStreak,
      fairnessHighStreakLimit,
      normalAgingThresholdMs,
    });

    if (!claimed) {
      return { processed: false, reason: 'empty' };
    }

    highPriorityStreak = claimed.priority === 'high' ? highPriorityStreak + 1 : 0;

    const jobPromise = processClaimedJob(claimed).finally(() => {
      activeJobs.delete(jobPromise);
    });
    activeJobs.add(jobPromise);

    return jobPromise;
  };

  const pollTick = async () => {
    if (inPollPass || isShuttingDown) {
      return;
    }
    inPollPass = true;
    try {
      await runOnce();
    } catch (error) {
      logAuditEvent(
        'worker_poll_error',
        { workerId, message: error?.message || 'Poll pass failed' },
        'error'
      );
    } finally {
      inPollPass = false;
    }
  };

  const start = () => {
    if (isStarted) {
      return false;
    }
    isStarted = true;
    isShuttingDown = false;
    pollTimer = setInterval(pollTick, pollIntervalMs);
    if (typeof pollTimer.unref === 'function') {
      pollTimer.unref();
    }
    return true;
  };

  const stop = async ({ graceMs = shutdownGraceMs } = {}) => {
    isShuttingDown = true;
    isStarted = false;

    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    if (activeJobs.size === 0) {
      return { drained: true, activeRemaining: 0 };
    }

    let timeoutId;
    const gracePromise = new Promise((resolve) => {
      timeoutId = setTimeout(() => resolve('timed_out'), graceMs);
    });

    const outcome = await Promise.race([
      Promise.allSettled(Array.from(activeJobs)).then(() => 'drained'),
      gracePromise,
    ]);
    clearTimeout(timeoutId);

    return {
      drained: outcome === 'drained',
      activeRemaining: activeJobs.size,
    };
  };

  return {
    workerId,
    start,
    stop,
    runOnce,
    getState: () => ({
      workerId,
      isStarted,
      isShuttingDown,
      activeJobsCount: activeJobs.size,
    }),
  };
};
