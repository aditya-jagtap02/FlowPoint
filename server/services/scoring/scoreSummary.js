import { ACCESSIBILITY_LIMITATIONS } from '../analyzers/accessibilityAnalyzer.js';
import { PERFORMANCE_LIMITATIONS } from '../analyzers/performanceAnalyzer.js';

const SEVERITY_RANK = Object.freeze({
  critical: 3,
  warning: 2,
  info: 1,
});

export const deduplicateFindingsForAudit = (findings = []) => {
  const grouped = new Map();

  for (const finding of findings) {
    const key = `${finding.category}:${finding.checkId}:${finding.affectedUrl || 'sitewide'}:${
      finding.evidence?.brokenUrl || ''
    }`;
    if (!grouped.has(key)) {
      grouped.set(key, finding);
    }
  }

  return Array.from(grouped.values()).sort((a, b) => {
    const sevDiff = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
    if (sevDiff !== 0) return sevDiff;
    return a.checkId.localeCompare(b.checkId);
  });
};

export const buildAuditSummary = ({
  findings = [],
  crawlStats = {},
  brokenLinksSummary = null,
  scores = null,
}) => {
  let criticalCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let seoIssues = 0;
  let accessibilityIssues = 0;
  let performanceIssues = 0;

  for (const finding of findings) {
    if (finding.severity === 'critical') criticalCount += 1;
    else if (finding.severity === 'warning') warningCount += 1;
    else infoCount += 1;

    if (finding.category === 'seo') seoIssues += 1;
    else if (finding.category === 'accessibility') accessibilityIssues += 1;
    else if (finding.category === 'performance') performanceIssues += 1;
  }

  const seenRecommendations = new Set();
  const topRecommendations = [];
  for (const finding of findings) {
    if (finding.severity === 'info') {
      continue;
    }
    const key = `${finding.checkId}:${finding.recommendation}`;
    if (!seenRecommendations.has(key)) {
      seenRecommendations.add(key);
      topRecommendations.push(finding.recommendation);
    }
    if (topRecommendations.length >= 5) {
      break;
    }
  }

  if (topRecommendations.length === 0) {
    for (const finding of findings) {
      if (!seenRecommendations.has(finding.recommendation)) {
        seenRecommendations.add(finding.recommendation);
        topRecommendations.push(finding.recommendation);
      }
      if (topRecommendations.length >= 3) {
        break;
      }
    }
  }

  return {
    totalIssues: findings.length,
    criticalCount,
    warningCount,
    infoCount,
    categoryIssueCounts: {
      seo: seoIssues,
      accessibility: accessibilityIssues,
      performance: performanceIssues,
    },
    pagesAnalyzed: crawlStats.pagesSucceeded || 0,
    pagesFailed: crawlStats.pagesFailed || 0,
    brokenLinksChecked: brokenLinksSummary?.checkedCount || 0,
    brokenLinksFound: brokenLinksSummary?.brokenCount || 0,
    brokenLinksUnchecked: brokenLinksSummary?.uncheckedCount || 0,
    overallScore: scores?.analyzable ? scores.overallScore : null,
    topRecommendations,
    manualReviewNotes: [
      ...ACCESSIBILITY_LIMITATIONS,
      ...PERFORMANCE_LIMITATIONS,
    ],
  };
};
