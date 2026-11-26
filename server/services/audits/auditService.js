import crypto from 'node:crypto';
import { getPlanConfig } from '../../config/plans.js';
import { Audit } from '../../models/Audit.js';
import { AuditPage } from '../../models/AuditPage.js';
import Subscription from '../../models/Subscription.js';
import User from '../../models/User.js';
import Website from '../../models/Website.js';
import { AppError } from '../../utils/AppError.js';
import { logAuditEvent } from '../../utils/auditLogger.js';
import { sanitizeSensitiveText } from '../../utils/sanitizeError.js';
import {
  assertWorkerOwnsAudit,
  enqueueAuditJob,
} from '../../workers/auditQueueService.js';
import { resolvePriorityForPlan, WORKER_DEFAULTS } from '../../workers/workerConfig.js';
import { getNormalizedTitle, loadHtmlDocument } from '../analyzers/analyzerUtils.js';
import { analyzeSiteAccessibility } from '../analyzers/accessibilityAnalyzer.js';
import { analyzeSitePerformance } from '../analyzers/performanceAnalyzer.js';
import { analyzeSiteSeo } from '../analyzers/seoAnalyzer.js';
import {
  ensureFreeSubscription,
  getEffectivePlanId,
  synchronizeSubscriptionExpiration,
} from '../billing/SubscriptionService.js';
import { crawlWebsite } from '../crawler/crawlerService.js';
import {
  calculateAuditScores,
  calculateSinglePageScores,
} from '../scoring/scoreCalculator.js';
import {
  buildAuditSummary,
  deduplicateFindingsForAudit,
} from '../scoring/scoreSummary.js';

const MANUAL_AUDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

const SITE_LEVEL_SEO_CHECK_IDS = new Set([
  'seo_broken_link',
  'seo_duplicate_title',
  'seo_duplicate_meta_description',
  'seo_robots_txt_missing',
  'seo_sitemap_missing',
]);

const createCodedError = (message, statusCode, code) => {
  const err = new AppError(message, statusCode);
  err.code = code;
  return err;
};

export const toSafeQueuedAuditDto = (audit) => ({
  id: audit._id.toString(),
  website: audit.website.toString(),
  targetUrl: audit.targetUrl,
  triggerType: audit.triggerType,
  priority: audit.priority,
  status: audit.status,
  queuedAt: audit.queuedAt,
  nextRunAt: audit.nextRunAt,
  createdAt: audit.createdAt,
});

export const isSubscriptionEligibleForAudits = (subscription, now = new Date()) => {
  if (!subscription) {
    return false;
  }
  const isWithinPaidCancelGrace =
    subscription.status === 'cancelled' &&
    subscription.plan !== 'FREE' &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodEnd > now;

  return subscription.status === 'active' || Boolean(isWithinPaidCancelGrace);
};

export const verifyWebsiteAuditEligibility = async ({ userId, websiteId }) => {
  const user = await User.findById(userId).select('isActive');
  if (!user) {
    throw createCodedError('User account not found', 401, 'USER_NOT_FOUND');
  }
  if (!user.isActive) {
    throw createCodedError('User account is disabled', 403, 'USER_DISABLED');
  }

  // Synchronize expiration outside any quota lock so expired paid plans pause excess websites first.
  const initialSubscription = await ensureFreeSubscription(userId);
  const subscription = await synchronizeSubscriptionExpiration(initialSubscription);
  const effectivePlanId = getEffectivePlanId(subscription);
  const planConfig = getPlanConfig(effectivePlanId);

  if (!isSubscriptionEligibleForAudits(subscription)) {
    throw createCodedError(
      `Subscription status "${subscription.status}" is not eligible for website audits`,
      403,
      'SUBSCRIPTION_INELIGIBLE'
    );
  }

  const website = await Website.findOne({ _id: websiteId, user: userId });
  if (!website) {
    throw createCodedError('Website not found', 404, 'WEBSITE_NOT_FOUND');
  }

  if (website.status !== 'active') {
    throw createCodedError('Cannot audit a paused website', 409, 'WEBSITE_PAUSED');
  }

  const { priority, priorityWeight } = resolvePriorityForPlan(effectivePlanId);

  return {
    user,
    subscription,
    effectivePlanId,
    planConfig,
    website,
    priority,
    priorityWeight,
  };
};

export const buildTerminalWebsiteMetadataFilter = ({ websiteId, audit }) => {
  const queuedAt = audit?.queuedAt || audit?.createdAt || new Date();
  return {
    _id: websiteId,
    status: 'active',
    $or: [
      { latestAudit: null },
      { latestAudit: audit._id },
      { latestAuditQueuedAt: null },
      { latestAuditQueuedAt: { $lte: queuedAt } },
    ],
  };
};

const consumeManualAuditQuota = async ({ subscriptionId, planConfig, now = new Date() }) => {
  const limit = planConfig.manualAuditsPerDay ?? 2;
  const windowCutoff = new Date(now.getTime() - MANUAL_AUDIT_WINDOW_MS);

  // Case A: First use or previous 24-hour fixed window anchored at first manual audit expired -> reset count to 1.
  let reserved = await Subscription.findOneAndUpdate(
    {
      _id: subscriptionId,
      $or: [
        { 'manualAuditUsage.windowStart': null },
        { 'manualAuditUsage.windowStart': { $exists: false } },
        { 'manualAuditUsage.windowStart': { $lte: windowCutoff } },
      ],
    },
    {
      $set: {
        'manualAuditUsage.windowStart': now,
        'manualAuditUsage.count': 1,
      },
    },
    { new: true }
  );

  // Case B: Active window within limit -> atomically increment usage count.
  if (!reserved) {
    reserved = await Subscription.findOneAndUpdate(
      {
        _id: subscriptionId,
        'manualAuditUsage.windowStart': { $gt: windowCutoff },
        'manualAuditUsage.count': { $lt: limit },
      },
      {
        $inc: { 'manualAuditUsage.count': 1 },
      },
      { new: true }
    );
  }

  if (!reserved) {
    throw createCodedError(
      `Manual audit quota reached for the ${planConfig.name} plan (${limit} manual audits per 24 hours). Please upgrade your plan or wait for scheduled audits.`,
      429,
      'MANUAL_AUDIT_QUOTA_EXCEEDED'
    );
  }

  return reserved.manualAuditUsage.windowStart;
};

const refundManualAuditQuota = async ({ subscriptionId, windowStart }) => {
  if (!subscriptionId || !windowStart) {
    return;
  }
  await Subscription.updateOne(
    {
      _id: subscriptionId,
      'manualAuditUsage.windowStart': windowStart,
      'manualAuditUsage.count': { $gt: 0 },
    },
    { $inc: { 'manualAuditUsage.count': -1 } }
  );
};

const buildAuditPageDocuments = ({
  auditId,
  executionId,
  websiteId,
  userId,
  crawlResult,
  seoAnalysis,
  accessibilityAnalysis,
  performanceAnalysis,
}) => {
  const pagesToPersist = [];
  const analyzedPagesForScoring = [];
  const allFindings = [...(seoAnalysis.siteFindings || [])];

  for (const page of crawlResult.pages || []) {
    if (!page.ok) {
      pagesToPersist.push({
        audit: auditId,
        executionId,
        website: websiteId,
        user: userId,
        url: page.url,
        finalUrl: page.finalUrl,
        httpStatus: page.httpStatus,
        contentType: page.contentType,
        title: null,
        responseTimeMs: page.responseTimeMs,
        pageSizeBytes: page.contentBytes,
        crawlDepth: page.crawlDepth,
        seoFindings: [],
        accessibilityFindings: [],
        performanceMeasurements: null,
        pageScore: null,
        error: page.error || { code: 'PAGE_FETCH_FAILED', message: 'Page could not be fetched' },
      });
      continue;
    }

    const doc = loadHtmlDocument(page.bodyText);
    const pageTitle = getNormalizedTitle(doc) || null;
    const seoPage = seoAnalysis.pageResults.get(page.url) || { findings: [] };
    const a11yPage = accessibilityAnalysis.pageResults.get(page.url) || { findings: [] };
    const perfPage = performanceAnalysis.pageResults.get(page.url) || {
      findings: [],
      measurements: null,
    };

    const pageScore = calculateSinglePageScores({
      seoFindings: seoPage.findings,
      accessibilityFindings: a11yPage.findings,
      performanceFindings: perfPage.findings,
      performanceMeasurements: perfPage.measurements,
    });

    analyzedPagesForScoring.push({
      url: page.url,
      seoFindings: seoPage.findings,
      accessibilityFindings: a11yPage.findings,
      performanceFindings: perfPage.findings,
      performanceMeasurements: perfPage.measurements,
    });

    allFindings.push(...seoPage.findings, ...a11yPage.findings, ...perfPage.findings);

    pagesToPersist.push({
      audit: auditId,
      executionId,
      website: websiteId,
      user: userId,
      url: page.url,
      finalUrl: page.finalUrl,
      httpStatus: page.httpStatus,
      contentType: page.contentType,
      title: pageTitle ? pageTitle.slice(0, 512) : null,
      responseTimeMs: page.responseTimeMs,
      pageSizeBytes: page.contentBytes,
      crawlDepth: page.crawlDepth,
      seoFindings: seoPage.findings,
      accessibilityFindings: a11yPage.findings,
      performanceMeasurements: perfPage.measurements,
      pageScore,
      error: null,
    });
  }

  return {
    pagesToPersist,
    analyzedPagesForScoring,
    allFindings,
  };
};

const runCrawlAnalyzeAndScore = async (
  { audit, executionId, website, crawlConfigOverrides = {} },
  deps = {}
) => {
  const crawlConfig = {
    ...(website.crawlConfig?.toObject ? website.crawlConfig.toObject() : website.crawlConfig),
    ...crawlConfigOverrides,
  };

  const crawlResult = await crawlWebsite(website.url, crawlConfig, deps);
  const remainingBudgetMs = crawlResult.crawlStats?.remainingBudgetMs ?? 15_000;

  const seoAnalysis = await analyzeSiteSeo(crawlResult, {
    ...deps,
    deadlineAt: Date.now() + Math.max(2_000, remainingBudgetMs),
  });
  const accessibilityAnalysis = analyzeSiteAccessibility(crawlResult);
  const performanceAnalysis = analyzeSitePerformance(crawlResult);

  const { pagesToPersist, analyzedPagesForScoring, allFindings } = buildAuditPageDocuments({
    auditId: audit._id,
    executionId,
    websiteId: website._id,
    userId: website.user,
    crawlResult,
    seoAnalysis,
    accessibilityAnalysis,
    performanceAnalysis,
  });

  const deduplicatedFindings = deduplicateFindingsForAudit(allFindings);
  const scores = calculateAuditScores({
    analyzedPages: analyzedPagesForScoring,
    siteFindings: deduplicatedFindings.filter((f) => SITE_LEVEL_SEO_CHECK_IDS.has(f.checkId)),
    failedPagesCount: crawlResult.crawlStats.pagesFailed || 0,
  });

  const summary = buildAuditSummary({
    findings: deduplicatedFindings,
    crawlStats: crawlResult.crawlStats,
    brokenLinksSummary: seoAnalysis.brokenLinksSummary,
    scores,
  });

  const enrichedCrawlStats = {
    ...crawlResult.crawlStats,
    pagesAnalyzed: analyzedPagesForScoring.length,
    brokenLinksChecked: seoAnalysis.brokenLinksSummary.checkedCount,
    brokenLinksFound: seoAnalysis.brokenLinksSummary.brokenCount,
    brokenLinksUnchecked: seoAnalysis.brokenLinksSummary.uncheckedCount,
  };

  const rootPage = (crawlResult.pages || []).find((p) => p.crawlDepth === 0) || crawlResult.pages?.[0];
  const rootFailureCode =
    crawlResult.crawlStats.robotsDisallowedCount > 0 && crawlResult.pages.length === 0
      ? 'ROBOTS_DISALLOWED'
      : rootPage?.error?.code || 'NO_ANALYZABLE_HTML_PAGES';

  return {
    pagesToPersist,
    deduplicatedFindings,
    scores,
    summary,
    enrichedCrawlStats,
    rootFailureCode,
  };
};

const commitCompletedAudit = async (
  { audit, website, workerId = null, executionId, pipelineResult, startedAt },
  deps = {}
) => {
  const { pagesToPersist, deduplicatedFindings, scores, summary, enrichedCrawlStats } =
    pipelineResult;
  const completedAt = new Date();
  const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

  if (workerId) {
    await assertWorkerOwnsAudit({
      auditId: audit._id,
      workerId,
      executionId,
      now: completedAt,
    });

    // Re-check live user and website eligibility right before staging and committing results.
    const [activeUser, activeWebsite] = await Promise.all([
      User.exists({ _id: audit.user, isActive: true }),
      Website.exists({ _id: website._id, status: 'active' }),
    ]);

    if (!activeUser) {
      throw createCodedError('User account was disabled during audit execution', 403, 'USER_DISABLED');
    }
    if (!activeWebsite) {
      const stillExists = await Website.exists({ _id: website._id });
      throw stillExists
        ? createCodedError('Website was paused during audit execution', 409, 'WEBSITE_PAUSED')
        : createCodedError('Website was deleted during audit execution', 404, 'WEBSITE_NOT_FOUND');
    }
  }

  // Stage AuditPages isolated under this attempt's executionId so stale attempts never touch winning pages.
  if (pagesToPersist.length > 0) {
    await AuditPage.insertMany(pagesToPersist);
  }

  if (typeof deps?.onAfterStagePages === 'function') {
    await deps.onAfterStagePages({ audit, workerId, executionId });
  }

  const updatePayload = {
    status: 'completed',
    winningExecutionId: executionId,
    executionId: null,
    activeLock: null,
    workerId: null,
    lockedAt: null,
    lockExpiresAt: null,
    heartbeatAt: null,
    completedAt,
    durationMs,
    overallScore: scores.overallScore,
    categoryScores: scores.categoryScores,
    summary,
    findings: deduplicatedFindings,
    crawlStats: enrichedCrawlStats,
    deductions: scores.deductions,
    error: null,
  };

  const matchQuery = workerId
    ? {
        _id: audit._id,
        status: 'running',
        workerId,
        executionId,
        lockExpiresAt: { $gt: completedAt },
      }
    : {
        _id: audit._id,
        status: 'running',
        executionId,
      };

  const finalized = await Audit.findOneAndUpdate(
    matchQuery,
    { $set: updatePayload },
    { new: true }
  );

  if (!finalized) {
    // Clean up ONLY this stale attempt's executionId pages; never delete another winner's pages.
    await AuditPage.deleteMany({ audit: audit._id, executionId });
    throw createCodedError(
      'Worker lost audit ownership prior to completion commit',
      409,
      'WORKER_OWNERSHIP_LOST'
    );
  }

  // Clean up any leftover non-winning pages from previous retried/crashed executions.
  await AuditPage.deleteMany({ audit: audit._id, executionId: { $ne: executionId } });

  if (typeof deps?.onAfterAuditFinalize === 'function') {
    await deps.onAfterAuditFinalize({ audit: finalized, workerId, executionId });
  }

  await Website.findOneAndUpdate(
    buildTerminalWebsiteMetadataFilter({ websiteId: website._id, audit: finalized }),
    {
      $set: {
        latestAudit: finalized._id,
        latestScore: scores.overallScore,
        latestAuditStatus: 'completed',
        lastAuditedAt: completedAt,
        latestAuditQueuedAt: finalized.queuedAt || finalized.createdAt || completedAt,
      },
    }
  );

  logAuditEvent('audit_completed', {
    auditId: finalized._id.toString(),
    websiteId: website._id.toString(),
    workerId: workerId || 'direct',
    executionId,
    attempt: finalized.attempts,
    durationMs,
    overallScore: scores.overallScore,
  });

  return finalized;
};

export const reconcileWebsiteAuditMetadata = async ({ websiteId }) => {
  const website = await Website.findById(websiteId);
  if (!website || website.status !== 'active') {
    return null;
  }

  const latestTerminalAudit = await Audit.findOne({
    website: website._id,
    status: { $in: ['completed', 'failed'] },
  }).sort({ queuedAt: -1, completedAt: -1, createdAt: -1 });

  if (!latestTerminalAudit) {
    return null;
  }

  if (latestTerminalAudit.status === 'completed') {
    if (!latestTerminalAudit.winningExecutionId) {
      return null;
    }
    // Remove any non-winning staged pages left behind by crashes prior to post-commit cleanup.
    await AuditPage.deleteMany({
      audit: latestTerminalAudit._id,
      executionId: { $ne: latestTerminalAudit.winningExecutionId },
    });
  }

  const latestQueuedAt = latestTerminalAudit.queuedAt || latestTerminalAudit.createdAt || new Date();

  // Never allow an older audit to replace metadata of a newer audit already recorded on Website.
  if (
    website.latestAudit &&
    website.latestAudit.toString() !== latestTerminalAudit._id.toString() &&
    website.latestAuditQueuedAt &&
    website.latestAuditQueuedAt > latestQueuedAt
  ) {
    return website;
  }

  const needsSync =
    !website.latestAudit ||
    website.latestAudit.toString() === latestTerminalAudit._id.toString()
      ? website.latestAuditStatus !== latestTerminalAudit.status ||
        (latestTerminalAudit.status === 'completed' &&
          website.latestScore !== latestTerminalAudit.overallScore) ||
        !website.latestAuditQueuedAt
      : !website.lastAuditedAt ||
        !website.latestAuditQueuedAt ||
        website.latestAuditQueuedAt <= latestQueuedAt;

  if (!needsSync) {
    return website;
  }

  const updateFields = {
    latestAudit: latestTerminalAudit._id,
    latestAuditStatus: latestTerminalAudit.status,
    lastAuditedAt: latestTerminalAudit.completedAt || new Date(),
    latestAuditQueuedAt: latestQueuedAt,
  };
  if (latestTerminalAudit.status === 'completed') {
    updateFields.latestScore = latestTerminalAudit.overallScore;
  }

  return Website.findOneAndUpdate(
    buildTerminalWebsiteMetadataFilter({ websiteId: website._id, audit: latestTerminalAudit }),
    { $set: updateFields },
    { new: true }
  );
};

export const reconcileStaleWebsitesAuditMetadata = async ({ limit = 25 } = {}) => {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));

  // Bounded indexed lookup of active websites stuck on 'running' metadata.
  const stuckRunning = await Website.find({
    status: 'active',
    latestAuditStatus: 'running',
    latestAudit: { $ne: null },
  })
    .sort({ updatedAt: 1 })
    .limit(safeLimit)
    .select('_id');

  // Also check recent completed audits in case a newer audit finished before updating Website.
  const recentWindowStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recentCompletedWebsites = await Audit.find({
    status: { $in: ['completed', 'failed'] },
    completedAt: { $gte: recentWindowStart },
  })
    .sort({ completedAt: -1 })
    .limit(safeLimit)
    .distinct('website');

  const targetIds = Array.from(
    new Set([
      ...stuckRunning.map((w) => w._id.toString()),
      ...recentCompletedWebsites.slice(0, safeLimit).map((id) => id.toString()),
    ])
  ).slice(0, safeLimit);

  let reconciledCount = 0;
  for (const websiteId of targetIds) {
    const res = await reconcileWebsiteAuditMetadata({ websiteId });
    if (res) {
      reconciledCount += 1;
    }
  }

  return { checked: targetIds.length, reconciled: reconciledCount };
};

export const getWinningAuditPages = async ({ auditId }) => {
  const audit = await Audit.findById(auditId).select('status winningExecutionId');
  if (!audit || audit.status !== 'completed' || !audit.winningExecutionId) {
    return [];
  }

  return AuditPage.find({
    audit: audit._id,
    executionId: audit.winningExecutionId,
  }).sort({ crawlDepth: 1, url: 1 });
};

export const executeClaimedAudit = async (
  { audit, workerId, executionId = audit.executionId, ownershipGuard, crawlConfigOverrides = {} },
  deps = {}
) => {
  const startedAt = audit.startedAt ? new Date(audit.startedAt) : new Date();
  const checkOwnership =
    ownershipGuard ||
    (() => assertWorkerOwnsAudit({ auditId: audit._id, workerId, executionId }));

  await checkOwnership();

  const { website } = await verifyWebsiteAuditEligibility({
    userId: audit.user,
    websiteId: audit.website,
  });

  await checkOwnership();

  const auditQueuedAt = audit.queuedAt || audit.createdAt || new Date();
  await Website.updateOne(
    {
      _id: website._id,
      status: 'active',
      $and: [
        { $nor: [{ latestAudit: audit._id, latestAuditStatus: { $in: ['completed', 'failed'] } }] },
        {
          $or: [
            { latestAudit: null },
            { latestAudit: audit._id },
            { latestAuditQueuedAt: null },
            { latestAuditQueuedAt: { $lte: auditQueuedAt } },
          ],
        },
      ],
    },
    {
      $set: {
        latestAudit: audit._id,
        latestAuditStatus: 'running',
        latestAuditQueuedAt: auditQueuedAt,
      },
    }
  );

  const pipelineResult = await runCrawlAnalyzeAndScore(
    { audit, executionId, website, crawlConfigOverrides },
    deps
  );

  await checkOwnership();

  if (!pipelineResult.scores.analyzable) {
    const err = createCodedError(
      'No analyzable HTML pages could be fetched from target website',
      502,
      'NO_ANALYZABLE_HTML_PAGES'
    );
    err.rootFailureCode = pipelineResult.rootFailureCode;
    throw err;
  }

  return commitCompletedAudit(
    {
      audit,
      website,
      workerId,
      executionId,
      pipelineResult,
      startedAt,
    },
    deps
  );
};

export const queueManualWebsiteAudit = async (
  { userId, websiteId },
  { now = new Date(), enqueueFn = enqueueAuditJob } = {}
) => {
  const { subscription, planConfig, website, priority, priorityWeight } =
    await verifyWebsiteAuditEligibility({
      userId,
      websiteId,
    });

  // Fast conflict check before consuming manual quota so duplicate requests never consume quota.
  const existingActive = await Audit.exists({
    website: website._id,
    status: { $in: ['queued', 'running'] },
  });
  if (existingActive) {
    throw new AppError('An active audit is already queued or running for this website', 409);
  }

  const consumedWindowStart = await consumeManualAuditQuota({
    subscriptionId: subscription._id,
    planConfig,
    now,
  });

  let enqueueResult;
  try {
    enqueueResult = await enqueueFn({
      userId,
      websiteId: website._id,
      targetUrl: website.url,
      triggerType: 'manual',
      priority,
      priorityWeight,
      maxAttempts: WORKER_DEFAULTS.MAX_ATTEMPTS,
      nextRunAt: now,
    });
  } catch (error) {
    await refundManualAuditQuota({
      subscriptionId: subscription._id,
      windowStart: consumedWindowStart,
    });
    throw error;
  }

  if (enqueueResult.duplicate) {
    await refundManualAuditQuota({
      subscriptionId: subscription._id,
      windowStart: consumedWindowStart,
    });
    throw new AppError('An active audit is already queued or running for this website', 409);
  }

  return toSafeQueuedAuditDto(enqueueResult.audit);
};

export const runWebsiteAudit = async (
  { userId, websiteId, triggerType = 'manual', crawlConfigOverrides = {} },
  deps = {}
) => {
  const { website, priority, priorityWeight } = await verifyWebsiteAuditEligibility({
    userId,
    websiteId,
  });

  const startedAt = new Date();
  const executionId = `exec-${crypto.randomUUID()}`;
  let audit;
  try {
    audit = await Audit.create({
      user: userId,
      website: website._id,
      targetUrl: website.url,
      triggerType,
      priority,
      priorityWeight,
      status: 'running',
      executionId,
      activeLock: true,
      queuedAt: startedAt,
      startedAt,
      attempts: 1,
      maxAttempts: WORKER_DEFAULTS.MAX_ATTEMPTS,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError('An active audit is already queued or running for this website', 409);
    }
    throw error;
  }

  await Website.updateOne(
    buildTerminalWebsiteMetadataFilter({ websiteId: website._id, audit }),
    {
      $set: {
        latestAudit: audit._id,
        latestAuditStatus: 'running',
        latestAuditQueuedAt: audit.queuedAt || startedAt,
      },
    }
  );

  try {
    const pipelineResult = await runCrawlAnalyzeAndScore(
      { audit, executionId, website, crawlConfigOverrides },
      deps
    );

    if (!pipelineResult.scores.analyzable) {
      if (pipelineResult.pagesToPersist.length > 0) {
        await AuditPage.insertMany(pipelineResult.pagesToPersist);
      }

      const completedAt = new Date();
      const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());
      const failureCode =
        pipelineResult.rootFailureCode === 'ROBOTS_DISALLOWED'
          ? 'ROBOTS_DISALLOWED'
          : 'NO_ANALYZABLE_HTML_PAGES';

      audit.status = 'failed';
      audit.executionId = null;
      audit.activeLock = null;
      audit.completedAt = completedAt;
      audit.durationMs = durationMs;
      audit.overallScore = null;
      audit.categoryScores = { seo: null, accessibility: null, performance: null };
      audit.summary = pipelineResult.summary;
      audit.findings = pipelineResult.deduplicatedFindings;
      audit.crawlStats = pipelineResult.enrichedCrawlStats;
      audit.deductions = pipelineResult.scores.deductions;
      audit.error = {
        code: failureCode,
        message: 'No analyzable HTML pages could be fetched from target website',
      };
      await audit.save();

      await Website.updateOne(
        buildTerminalWebsiteMetadataFilter({ websiteId: website._id, audit }),
        {
          $set: {
            latestAudit: audit._id,
            latestAuditStatus: 'failed',
            lastAuditedAt: completedAt,
            latestAuditQueuedAt: audit.queuedAt || startedAt,
          },
        }
      );

      return audit;
    }

    return commitCompletedAudit(
      {
        audit,
        website,
        workerId: null,
        executionId,
        pipelineResult,
        startedAt,
      },
      deps
    );
  } catch (error) {
    const completedAt = new Date();
    const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

    await AuditPage.deleteMany({ audit: audit._id, executionId });

    audit.status = 'failed';
    audit.executionId = null;
    audit.activeLock = null;
    audit.completedAt = completedAt;
    audit.durationMs = durationMs;
    audit.error = {
      code: error?.code || 'AUDIT_EXECUTION_ERROR',
      message: sanitizeSensitiveText(error?.message || 'Audit execution failed'),
    };
    await audit.save();

    await Website.updateOne(
      buildTerminalWebsiteMetadataFilter({ websiteId: website._id, audit }),
      {
        $set: {
          latestAudit: audit._id,
          latestAuditStatus: 'failed',
          lastAuditedAt: completedAt,
          latestAuditQueuedAt: audit.queuedAt || startedAt,
        },
      }
    );

    throw error;
  }
};
