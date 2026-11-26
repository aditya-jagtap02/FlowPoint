import crypto from 'node:crypto';
import { Audit } from '../models/Audit.js';
import { AuditPage } from '../models/AuditPage.js';
import Website from '../models/Website.js';
import { AppError } from '../utils/AppError.js';
import { logAuditEvent } from '../utils/auditLogger.js';
import { sanitizeSensitiveText } from '../utils/sanitizeError.js';
import { WORKER_DEFAULTS } from './workerConfig.js';

const NON_RETRYABLE_CODES = new Set([
  'SSRF_BLOCKED_HOST',
  'SSRF_BLOCKED_IP',
  'SSRF_BLOCKED_PORT',
  'SSRF_BLOCKED_PROTOCOL',
  'SSRF_EMBEDDED_CREDENTIALS',
  'SSRF_INVALID_URL',
  'SSRF_REDIRECT_LOOP',
  'SSRF_TOO_MANY_REDIRECTS',
  'SSRF_RESPONSE_TOO_LARGE',
  'SSRF_UNSUPPORTED_ENCODING',
  'SSRF_DECOMPRESSION_FAILED',
  'WEBSITE_NOT_FOUND',
  'WEBSITE_PAUSED',
  'USER_DISABLED',
  'SUBSCRIPTION_INELIGIBLE',
  'INVALID_WEBSITE',
  'ROBOTS_DISALLOWED',
  'NON_HTML_CONTENT',
  'WORKER_OWNERSHIP_LOST',
  'LEASE_EXPIRED_MAX_ATTEMPTS',
]);

const RETRYABLE_CODES = new Set([
  'SSRF_TIMEOUT',
  'SSRF_NETWORK_ERROR',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'FETCH_ERROR',
  'AUDIT_EXECUTION_ERROR',
  'HTTP_408',
  'HTTP_429',
]);

export const classifyAuditError = (error, rootFailureCode = null) => {
  const rawCode = error?.code || 'AUDIT_EXECUTION_ERROR';
  const effectiveCode =
    rawCode === 'NO_ANALYZABLE_HTML_PAGES' && rootFailureCode ? rootFailureCode : rawCode;

  if (NON_RETRYABLE_CODES.has(effectiveCode)) {
    return { code: rawCode, reasonCode: effectiveCode, retryable: false };
  }

  if (/^HTTP_4\d{2}$/.test(effectiveCode) && effectiveCode !== 'HTTP_408' && effectiveCode !== 'HTTP_429') {
    return { code: rawCode, reasonCode: effectiveCode, retryable: false };
  }

  if (RETRYABLE_CODES.has(effectiveCode) || /^HTTP_5\d{2}$/.test(effectiveCode)) {
    return { code: rawCode, reasonCode: effectiveCode, retryable: true };
  }

  if (rawCode === 'NO_ANALYZABLE_HTML_PAGES') {
    return { code: rawCode, reasonCode: effectiveCode, retryable: true };
  }

  return { code: rawCode, reasonCode: effectiveCode, retryable: false };
};

export const computeRetryDelayMs = (
  attempts,
  {
    baseBackoffMs = WORKER_DEFAULTS.BASE_BACKOFF_MS,
    maxBackoffMs = WORKER_DEFAULTS.MAX_BACKOFF_MS,
    jitterRatio = 0.25,
    randomFn = Math.random,
  } = {}
) => {
  const exponent = Math.max(0, Number(attempts || 1) - 1);
  const cappedExponential = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, exponent));
  const jitter = Math.floor(cappedExponential * jitterRatio * randomFn());
  return cappedExponential + jitter;
};

export const enqueueAuditJob = async ({
  userId,
  websiteId,
  targetUrl,
  triggerType = 'manual',
  priority = 'normal',
  priorityWeight = 1,
  maxAttempts = WORKER_DEFAULTS.MAX_ATTEMPTS,
  nextRunAt = new Date(),
}) => {
  const now = new Date();
  try {
    const audit = await Audit.create({
      user: userId,
      website: websiteId,
      targetUrl,
      triggerType,
      priority,
      priorityWeight,
      status: 'queued',
      activeLock: true,
      queuedAt: now,
      nextRunAt,
      attempts: 0,
      maxAttempts,
    });

    logAuditEvent('audit_queued', {
      auditId: audit._id.toString(),
      websiteId: websiteId.toString(),
      triggerType,
      priority,
    });

    return { queued: true, duplicate: false, audit };
  } catch (error) {
    if (error?.code === 11000) {
      logAuditEvent('duplicate_audit_prevented', {
        websiteId: websiteId.toString(),
        triggerType,
      });
      return { queued: false, duplicate: true, audit: null };
    }
    throw error;
  }
};

export const reapExhaustedExpiredLeases = async ({ now = new Date() } = {}) => {
  const expiredExhausted = await Audit.find({
    status: 'running',
    lockExpiresAt: { $lte: now },
    $expr: { $gte: ['$attempts', '$maxAttempts'] },
  }).select('_id website workerId executionId attempts startedAt');

  if (expiredExhausted.length === 0) {
    return 0;
  }

  let finalized = 0;
  for (const stale of expiredExhausted) {
    const durationMs = stale.startedAt
      ? Math.max(0, now.getTime() - new Date(stale.startedAt).getTime())
      : null;

    const updated = await Audit.findOneAndUpdate(
      {
        _id: stale._id,
        status: 'running',
        workerId: stale.workerId,
        executionId: stale.executionId || null,
        lockExpiresAt: { $lte: now },
      },
      {
        $set: {
          status: 'failed',
          activeLock: null,
          workerId: null,
          executionId: null,
          lockedAt: null,
          lockExpiresAt: null,
          heartbeatAt: null,
          completedAt: now,
          durationMs,
          error: {
            code: 'LEASE_EXPIRED_MAX_ATTEMPTS',
            message: 'Worker lease expired after reaching maximum retry attempts',
          },
          lastError: {
            code: 'LEASE_EXPIRED_MAX_ATTEMPTS',
            message: 'Worker lease expired after reaching maximum retry attempts',
            retryable: false,
            failedAt: now,
          },
        },
      },
      { new: true }
    );

    if (updated) {
      finalized += 1;
      if (stale.executionId) {
        await AuditPage.deleteMany({ audit: updated._id, executionId: stale.executionId });
      }
      const queuedAt = updated.queuedAt || updated.createdAt || now;
      await Website.updateOne(
        {
          _id: updated.website,
          status: 'active',
          $or: [
            { latestAudit: null },
            { latestAudit: updated._id },
            { latestAuditQueuedAt: null },
            { latestAuditQueuedAt: { $lte: queuedAt } },
          ],
        },
        {
          $set: {
            latestAudit: updated._id,
            latestAuditStatus: 'failed',
            lastAuditedAt: now,
            latestAuditQueuedAt: queuedAt,
          },
        }
      );

      logAuditEvent(
        'audit_lease_expired',
        {
          auditId: updated._id.toString(),
          websiteId: updated.website.toString(),
          previousWorkerId: stale.workerId,
          executionId: stale.executionId || null,
          attempt: stale.attempts,
          outcome: 'failed_max_attempts',
        },
        'warn'
      );
    }
  }

  return finalized;
};

const buildClaimFilter = ({ now, priorityOnly = null, agedBefore = null }) => {
  const baseFilter = {
    $expr: { $lt: ['$attempts', '$maxAttempts'] },
    $or: [
      { status: 'queued', nextRunAt: { $lte: now } },
      { status: 'running', lockExpiresAt: { $lte: now } },
    ],
  };

  if (priorityOnly === 'normal') {
    baseFilter.priority = 'normal';
    if (agedBefore) {
      baseFilter.queuedAt = { $lte: agedBefore };
    }
  }

  return baseFilter;
};

const attemptAtomicClaim = async ({ filter, sort, workerId, leaseDurationMs, now }) => {
  const lockExpiresAt = new Date(now.getTime() + leaseDurationMs);
  const executionId = `exec-${crypto.randomUUID()}`;
  return Audit.findOneAndUpdate(
    filter,
    {
      $set: {
        status: 'running',
        activeLock: true,
        workerId,
        executionId,
        lockedAt: now,
        lockExpiresAt,
        heartbeatAt: now,
        startedAt: now,
      },
      $inc: { attempts: 1 },
    },
    {
      sort,
      new: true,
    }
  );
};

export const claimNextAuditJob = async ({
  workerId,
  leaseDurationMs = WORKER_DEFAULTS.LEASE_DURATION_MS,
  now = new Date(),
  highPriorityStreak = 0,
  fairnessHighStreakLimit = WORKER_DEFAULTS.FAIRNESS_HIGH_STREAK_LIMIT,
  normalAgingThresholdMs = WORKER_DEFAULTS.NORMAL_AGING_THRESHOLD_MS,
} = {}) => {
  await reapExhaustedExpiredLeases({ now });

  let claimed = null;
  const agedCutoff = new Date(now.getTime() - normalAgingThresholdMs);

  // Fairness step 1: always rescue normal-priority jobs that waited beyond the aging threshold.
  claimed = await attemptAtomicClaim({
    filter: buildClaimFilter({ now, priorityOnly: 'normal', agedBefore: agedCutoff }),
    sort: { nextRunAt: 1, createdAt: 1 },
    workerId,
    leaseDurationMs,
    now,
  });

  // Fairness step 2: if high-priority jobs ran consecutively up to the streak limit, let due normal work run.
  if (!claimed && highPriorityStreak >= fairnessHighStreakLimit) {
    claimed = await attemptAtomicClaim({
      filter: buildClaimFilter({ now, priorityOnly: 'normal' }),
      sort: { nextRunAt: 1, createdAt: 1 },
      workerId,
      leaseDurationMs,
      now,
    });
  }

  // Standard priority claim: highest priorityWeight first, then earliest nextRunAt, then oldest createdAt.
  if (!claimed) {
    claimed = await attemptAtomicClaim({
      filter: buildClaimFilter({ now }),
      sort: { priorityWeight: -1, nextRunAt: 1, createdAt: 1 },
      workerId,
      leaseDurationMs,
      now,
    });
  }

  if (claimed) {
    logAuditEvent('audit_claimed', {
      auditId: claimed._id.toString(),
      websiteId: claimed.website.toString(),
      workerId,
      executionId: claimed.executionId,
      attempt: claimed.attempts,
      priority: claimed.priority,
      lockExpiresAt: claimed.lockExpiresAt?.toISOString(),
    });
  }

  return claimed;
};

export const renewAuditLease = async ({
  auditId,
  workerId,
  executionId = null,
  leaseDurationMs = WORKER_DEFAULTS.LEASE_DURATION_MS,
  now = new Date(),
}) => {
  const query = {
    _id: auditId,
    status: 'running',
    workerId,
    lockExpiresAt: { $gt: now },
  };
  if (executionId) {
    query.executionId = executionId;
  }

  const renewed = await Audit.findOneAndUpdate(
    query,
    {
      $set: {
        heartbeatAt: now,
        lockExpiresAt: new Date(now.getTime() + leaseDurationMs),
      },
    },
    { new: true }
  );

  if (renewed) {
    logAuditEvent('audit_heartbeat', {
      auditId: renewed._id.toString(),
      websiteId: renewed.website.toString(),
      workerId,
      executionId: renewed.executionId,
      attempt: renewed.attempts,
      lockExpiresAt: renewed.lockExpiresAt?.toISOString(),
    });
  }

  return renewed;
};

export const assertWorkerOwnsAudit = async ({
  auditId,
  workerId,
  executionId = null,
  now = new Date(),
}) => {
  const query = {
    _id: auditId,
    status: 'running',
    workerId,
    lockExpiresAt: { $gt: now },
  };
  if (executionId) {
    query.executionId = executionId;
  }

  const owned = await Audit.findOne(query);

  if (!owned) {
    const err = new AppError('Worker no longer owns active audit lease', 409);
    err.code = 'WORKER_OWNERSHIP_LOST';
    throw err;
  }

  return owned;
};

export const scheduleAuditRetryOrFailure = async ({
  audit,
  workerId,
  executionId = audit.executionId || null,
  error,
  rootFailureCode = null,
  now = new Date(),
  backoffConfig = {},
}) => {
  const classification = classifyAuditError(error, rootFailureCode);
  const safeMessage = sanitizeSensitiveText(error?.message || 'Audit execution failed');
  const canRetry = classification.retryable && audit.attempts < audit.maxAttempts;

  const ownerMatch = {
    _id: audit._id,
    status: 'running',
    workerId,
    lockExpiresAt: { $gt: now },
    ...(executionId ? { executionId } : {}),
  };

  if (canRetry) {
    const delayMs = computeRetryDelayMs(audit.attempts, backoffConfig);
    const nextRunAt = new Date(now.getTime() + delayMs);

    const requeued = await Audit.findOneAndUpdate(
      ownerMatch,
      {
        $set: {
          status: 'queued',
          activeLock: true,
          workerId: null,
          executionId: null,
          lockedAt: null,
          lockExpiresAt: null,
          heartbeatAt: null,
          nextRunAt,
          lastError: {
            code: classification.reasonCode,
            message: safeMessage,
            retryable: true,
            failedAt: now,
          },
        },
      },
      { new: true }
    );

    if (requeued) {
      if (executionId) {
        await AuditPage.deleteMany({ audit: requeued._id, executionId });
      }
      logAuditEvent(
        'audit_retried',
        {
          auditId: requeued._id.toString(),
          websiteId: requeued.website.toString(),
          workerId,
          executionId,
          attempt: requeued.attempts,
          nextRunAt: nextRunAt.toISOString(),
          errorCode: classification.reasonCode,
        },
        'warn'
      );
    }

    return { retried: Boolean(requeued), audit: requeued, classification };
  }

  const startedAtMs = audit.startedAt ? new Date(audit.startedAt).getTime() : now.getTime();
  const durationMs = Math.max(0, now.getTime() - startedAtMs);

  const failed = await Audit.findOneAndUpdate(
    ownerMatch,
    {
      $set: {
        status: 'failed',
        activeLock: null,
        workerId: null,
        executionId: null,
        lockedAt: null,
        lockExpiresAt: null,
        heartbeatAt: null,
        completedAt: now,
        durationMs,
        error: {
          code: classification.reasonCode,
          message: safeMessage,
        },
        lastError: {
          code: classification.reasonCode,
          message: safeMessage,
          retryable: classification.retryable,
          failedAt: now,
        },
      },
    },
    { new: true }
  );

  if (failed) {
    if (executionId) {
      await AuditPage.deleteMany({ audit: failed._id, executionId });
    }
    const queuedAt = failed.queuedAt || failed.createdAt || now;
    await Website.updateOne(
      {
        _id: failed.website,
        status: 'active',
        $or: [
          { latestAudit: null },
          { latestAudit: failed._id },
          { latestAuditQueuedAt: null },
          { latestAuditQueuedAt: { $lte: queuedAt } },
        ],
      },
      {
        $set: {
          latestAudit: failed._id,
          latestAuditStatus: 'failed',
          lastAuditedAt: now,
          latestAuditQueuedAt: queuedAt,
        },
      }
    );

    logAuditEvent(
      'audit_failed',
      {
        auditId: failed._id.toString(),
        websiteId: failed.website.toString(),
        workerId,
        executionId,
        attempt: failed.attempts,
        durationMs,
        errorCode: classification.reasonCode,
      },
      'error'
    );
  }

  return { retried: false, audit: failed, classification };
};
