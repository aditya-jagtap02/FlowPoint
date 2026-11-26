import mongoose from 'mongoose';
import { Audit } from '../../models/Audit.js';
import { AuditPage } from '../../models/AuditPage.js';
import Website from '../../models/Website.js';
import { AppError } from '../../utils/AppError.js';
import {
  getWinningAuditPages,
  reconcileWebsiteAuditMetadata,
} from './auditService.js';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeEndDate = (rawEndDate) => {
  const parsed = new Date(rawEndDate);
  // Treat date-only YYYY-MM-DD bounds as inclusive of the full UTC day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawEndDate.trim())) {
    parsed.setUTCHours(23, 59, 59, 999);
  }
  return parsed;
};

const toSafeWebsiteRef = (audit, websiteMap) => {
  const websiteIdStr = audit.website?.toString();
  const matched = websiteIdStr ? websiteMap.get(websiteIdStr) : null;
  return {
    id: websiteIdStr || null,
    name: matched?.name || 'Removed Website',
    url: matched?.url || audit.targetUrl,
  };
};

const toSafeCrawlStats = (crawlStats) => {
  if (!crawlStats || typeof crawlStats !== 'object') {
    return null;
  }
  return {
    maxPages: crawlStats.maxPages ?? null,
    maxDepth: crawlStats.maxDepth ?? null,
    pagesQueued: crawlStats.pagesQueued ?? 0,
    pagesCrawled: crawlStats.pagesCrawled ?? 0,
    pagesSucceeded: crawlStats.pagesSucceeded ?? 0,
    pagesFailed: crawlStats.pagesFailed ?? 0,
    pagesAnalyzed: crawlStats.pagesAnalyzed ?? 0,
    robotsTxtStatus: crawlStats.robotsTxtStatus ?? null,
    robotsDisallowedCount: crawlStats.robotsDisallowedCount ?? 0,
    sitemapStatus: crawlStats.sitemapStatus ?? null,
    sitemapUrlsDiscovered: crawlStats.sitemapUrlsDiscovered ?? 0,
    brokenLinksChecked: crawlStats.brokenLinksChecked ?? 0,
    brokenLinksFound: crawlStats.brokenLinksFound ?? 0,
    brokenLinksUnchecked: crawlStats.brokenLinksUnchecked ?? 0,
    timedOut: Boolean(crawlStats.timedOut),
    durationMs: crawlStats.durationMs ?? null,
  };
};

const toSafeAuditListItem = (audit, websiteMap) => ({
  id: audit._id.toString(),
  website: toSafeWebsiteRef(audit, websiteMap),
  targetUrl: audit.targetUrl,
  status: audit.status,
  overallScore: audit.overallScore ?? null,
  categoryScores: {
    seo: audit.categoryScores?.seo ?? null,
    accessibility: audit.categoryScores?.accessibility ?? null,
    performance: audit.categoryScores?.performance ?? null,
  },
  triggerType: audit.triggerType,
  summary: audit.summary || null,
  createdAt: audit.createdAt,
  startedAt: audit.startedAt ?? null,
  completedAt: audit.completedAt ?? null,
  durationMs: audit.durationMs ?? null,
});

const filterFindings = (findings = [], { severity, category } = {}) =>
  findings.filter((item) => {
    if (severity && item.severity !== severity) return false;
    if (category && item.category !== category) return false;
    return true;
  });

const toSafeAuditPageItem = (page, auditFindingsForPerf = [], filters = {}) => {
  const { severity, category } = filters;
  const pageUrlSet = new Set([page.url, page.finalUrl].filter(Boolean));
  const rawPerfFindings = auditFindingsForPerf.filter(
    (f) => f.category === 'performance' && pageUrlSet.has(f.affectedUrl)
  );

  const seoFindings =
    category && category !== 'seo'
      ? []
      : filterFindings(page.seoFindings || [], { severity });
  const accessibilityFindings =
    category && category !== 'accessibility'
      ? []
      : filterFindings(page.accessibilityFindings || [], { severity });
  const performanceFindings =
    category && category !== 'performance'
      ? []
      : filterFindings(rawPerfFindings, { severity });

  return {
    id: page._id.toString(),
    audit: page.audit.toString(),
    url: page.url,
    finalUrl: page.finalUrl ?? null,
    httpStatus: page.httpStatus ?? null,
    contentType: page.contentType ?? null,
    title: page.title ?? null,
    responseTimeMs: page.responseTimeMs ?? null,
    pageSizeBytes: page.pageSizeBytes ?? null,
    crawlDepth: page.crawlDepth,
    seoFindings,
    accessibilityFindings,
    performanceFindings,
    performanceMeasurements: page.performanceMeasurements || null,
    pageScore: page.pageScore || null,
    error: page.error
      ? {
          code: page.error.code ?? null,
          message: page.error.message ?? null,
        }
      : null,
    createdAt: page.createdAt,
  };
};

const toSafeAuditDetail = (audit, websiteMap, winningPages) => {
  const base = toSafeAuditListItem(audit, websiteMap);
  const perfFindings = (audit.findings || []).filter((f) => f.category === 'performance');

  return {
    ...base,
    attempts: audit.attempts ?? 0,
    maxAttempts: audit.maxAttempts ?? 3,
    queuedAt: audit.queuedAt ?? null,
    summary: audit.summary || null,
    findings: audit.findings || [],
    deductions: audit.deductions || null,
    crawlStats: toSafeCrawlStats(audit.crawlStats),
    error: audit.error
      ? {
          code: audit.error.code ?? null,
          message: audit.error.message ?? null,
        }
      : null,
    pages: winningPages.map((page) => toSafeAuditPageItem(page, perfFindings)),
  };
};

const loadWebsiteMapForAudits = async (userId, audits) => {
  const websiteIds = Array.from(
    new Set(audits.map((a) => a.website?.toString()).filter(Boolean))
  );
  if (websiteIds.length === 0) {
    return new Map();
  }
  const websites = await Website.find({
    _id: { $in: websiteIds },
    user: userId,
  })
    .select('name url')
    .lean();

  return new Map(websites.map((w) => [w._id.toString(), w]));
};

export const listUserAudits = async ({
  userId,
  page = 1,
  limit = 10,
  websiteId,
  status,
  startDate,
  endDate,
  sortOrder = 'desc',
}) => {
  const filter = { user: userId };
  if (websiteId) {
    filter.website = websiteId;
  }
  if (status) {
    filter.status = status;
  }
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) {
      filter.createdAt.$gte = new Date(startDate);
    }
    if (endDate) {
      filter.createdAt.$lte = normalizeEndDate(endDate);
    }
  }

  const direction = sortOrder === 'asc' ? 1 : -1;
  const skip = (page - 1) * limit;

  const [audits, total] = await Promise.all([
    Audit.find(filter)
      .sort({ createdAt: direction, _id: direction })
      .skip(skip)
      .limit(limit)
      .select(
        'website targetUrl status overallScore categoryScores triggerType summary createdAt startedAt completedAt durationMs'
      )
      .lean(),
    Audit.countDocuments(filter),
  ]);

  const websiteMap = await loadWebsiteMapForAudits(userId, audits);

  return {
    audits: audits.map((audit) => toSafeAuditListItem(audit, websiteMap)),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  };
};

export const getUserAuditById = async ({ userId, auditId }) => {
  const audit = await Audit.findOne({ _id: auditId, user: userId }).lean();
  if (!audit) {
    throw new AppError('Audit report not found', 404);
  }

  // Opportunistically reconcile website summary if this completed/failed audit crashed prior to website sync.
  if (audit.status === 'completed' || audit.status === 'failed') {
    await reconcileWebsiteAuditMetadata({ websiteId: audit.website }).catch(() => {});
  }

  const [websiteMap, winningPages] = await Promise.all([
    loadWebsiteMapForAudits(userId, [audit]),
    getWinningAuditPages({ auditId: audit._id }),
  ]);

  return toSafeAuditDetail(audit, websiteMap, winningPages);
};

export const getUserAuditPages = async ({
  userId,
  auditId,
  page = 1,
  limit = 10,
  url,
  severity,
  category,
}) => {
  const audit = await Audit.findOne({ _id: auditId, user: userId })
    .select('_id status winningExecutionId findings')
    .lean();

  if (!audit) {
    throw new AppError('Audit not found', 404);
  }

  if (audit.status !== 'completed' || !audit.winningExecutionId) {
    return {
      pages: [],
      pagination: {
        page,
        limit,
        total: 0,
        pages: 0,
      },
    };
  }

  // Strictly fence AuditPage queries to winningExecutionId.
  const baseQuery = {
    audit: audit._id,
    executionId: audit.winningExecutionId,
  };

  if (url) {
    const escaped = escapeRegex(url);
    baseQuery.$or = [
      { url: { $regex: escaped, $options: 'i' } },
      { finalUrl: { $regex: escaped, $options: 'i' } },
    ];
  }

  const perfFindings = (audit.findings || []).filter((f) => f.category === 'performance');

  // When filtering by severity or category, match across AuditPage findings and page-linked performance findings cleanly.
  if (severity || category) {
    const allWinningPages = await AuditPage.find(baseQuery)
      .sort({ crawlDepth: 1, url: 1 })
      .lean();

    const matched = [];
    for (const p of allWinningPages) {
      const dto = toSafeAuditPageItem(p, perfFindings, { severity, category });
      const totalMatchedFindings =
        dto.seoFindings.length +
        dto.accessibilityFindings.length +
        dto.performanceFindings.length;
      if (totalMatchedFindings > 0) {
        matched.push(dto);
      }
    }

    const total = matched.length;
    const start = (page - 1) * limit;
    const paged = matched.slice(start, start + limit);

    return {
      pages: paged,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    };
  }

  const skip = (page - 1) * limit;
  const [pagesDocs, total] = await Promise.all([
    AuditPage.find(baseQuery)
      .sort({ crawlDepth: 1, url: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditPage.countDocuments(baseQuery),
  ]);

  return {
    pages: pagesDocs.map((p) => toSafeAuditPageItem(p, perfFindings)),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  };
};

export const getUserDashboardSummary = async ({ userId }) => {
  const userObjectId = new mongoose.Types.ObjectId(userId);

  // Bounded opportunistic reconciliation only for this authenticated user's stuck active websites.
  const stuckUserWebsites = await Website.find({
    user: userId,
    status: 'active',
    latestAuditStatus: 'running',
    latestAudit: { $ne: null },
  })
    .limit(5)
    .select('_id')
    .lean();

  for (const stuck of stuckUserWebsites) {
    await reconcileWebsiteAuditMetadata({ websiteId: stuck._id }).catch(() => {});
  }

  const [
    websiteCountsRaw,
    auditCountsRaw,
    scoreAggregationRaw,
    latestAuditsForUserWebsites,
    recentAuditsDocs,
    attentionWebsitesDocs,
  ] = await Promise.all([
    Website.aggregate([
      { $match: { user: userObjectId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Audit.aggregate([
      { $match: { user: userObjectId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Audit.aggregate([
      { $match: { user: userObjectId, status: 'completed', overallScore: { $ne: null } } },
      {
        $group: {
          _id: null,
          avgOverall: { $avg: '$overallScore' },
          avgSeo: { $avg: '$categoryScores.seo' },
          avgAccessibility: { $avg: '$categoryScores.accessibility' },
          avgPerformance: { $avg: '$categoryScores.performance' },
        },
      },
    ]),
    Website.find({ user: userId, latestAudit: { $ne: null } })
      .select('latestAudit')
      .limit(100)
      .lean(),
    Audit.find({ user: userId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(6)
      .select(
        'website targetUrl status overallScore categoryScores triggerType summary createdAt startedAt completedAt durationMs'
      )
      .lean(),
    Website.find({
      user: userId,
      status: 'active',
      $or: [
        { latestAuditStatus: { $in: ['failed', 'queued', 'running'] } },
        { latestScore: { $lt: 70 } },
      ],
    })
      .sort({ latestScore: 1, updatedAt: -1 })
      .limit(6)
      .select('name url latestAudit latestScore latestAuditStatus lastAuditedAt')
      .lean(),
  ]);

  const websiteStatusMap = new Map(websiteCountsRaw.map((row) => [row._id, row.count]));
  const activeWebsites = websiteStatusMap.get('active') || 0;
  const pausedWebsites = websiteStatusMap.get('paused') || 0;
  const totalWebsites = activeWebsites + pausedWebsites;

  const auditStatusMap = new Map(auditCountsRaw.map((row) => [row._id, row.count]));
  const completedAudits = auditStatusMap.get('completed') || 0;
  const failedAudits = auditStatusMap.get('failed') || 0;
  const activeAudits = (auditStatusMap.get('queued') || 0) + (auditStatusMap.get('running') || 0);
  const cancelledAudits = auditStatusMap.get('cancelled') || 0;
  const totalAudits = completedAudits + failedAudits + activeAudits + cancelledAudits;

  const avgRow = scoreAggregationRaw[0] || null;
  const roundScore = (val) => (typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : null);

  // Sum issues detected from the user's latest completed audits across monitored websites.
  const latestAuditIds = latestAuditsForUserWebsites.map((w) => w.latestAudit).filter(Boolean);
  let totalIssuesDetected = 0;
  let criticalIssuesDetected = 0;
  let warningIssuesDetected = 0;
  let infoIssuesDetected = 0;

  if (latestAuditIds.length > 0) {
    const latestCompletedAudits = await Audit.find({
      _id: { $in: latestAuditIds },
      user: userId,
      status: 'completed',
    })
      .select('summary')
      .lean();

    for (const a of latestCompletedAudits) {
      totalIssuesDetected += a.summary?.totalIssues || 0;
      criticalIssuesDetected += a.summary?.criticalCount || 0;
      warningIssuesDetected += a.summary?.warningCount || 0;
      infoIssuesDetected += a.summary?.infoCount || 0;
    }
  }

  const websiteMap = await loadWebsiteMapForAudits(userId, recentAuditsDocs);

  return {
    websites: {
      total: totalWebsites,
      active: activeWebsites,
      paused: pausedWebsites,
    },
    audits: {
      total: totalAudits,
      completed: completedAudits,
      failed: failedAudits,
      active: activeAudits,
    },
    scores: {
      averageOverallScore: roundScore(avgRow?.avgOverall),
      categoryAverages: {
        seo: roundScore(avgRow?.avgSeo),
        accessibility: roundScore(avgRow?.avgAccessibility),
        performance: roundScore(avgRow?.avgPerformance),
      },
    },
    issues: {
      totalIssuesDetected,
      criticalIssuesDetected,
      warningIssuesDetected,
      infoIssuesDetected,
    },
    recentAudits: recentAuditsDocs.map((audit) => toSafeAuditListItem(audit, websiteMap)),
    websitesNeedingAttention: attentionWebsitesDocs.map((site) => ({
      id: site._id.toString(),
      name: site.name,
      url: site.url,
      latestAudit: site.latestAudit ? site.latestAudit.toString() : null,
      latestScore: site.latestScore ?? null,
      latestAuditStatus: site.latestAuditStatus ?? null,
      lastAuditedAt: site.lastAuditedAt ?? null,
    })),
  };
};
