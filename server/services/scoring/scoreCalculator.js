import {
  CATEGORY_WEIGHTS,
  CHECK_FAMILIES,
  SEVERITY_MULTIPLIERS,
} from './scoringConfig.js';

const clampScore = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
};

const roundToTwo = (value) => Math.round(value * 100) / 100;

const getFindingMultiplier = (familyConfig, finding) => {
  if (
    familyConfig.severityOverride &&
    typeof familyConfig.severityOverride[finding.checkId] === 'number'
  ) {
    return familyConfig.severityOverride[finding.checkId];
  }
  return SEVERITY_MULTIPLIERS[finding.severity] ?? 0.5;
};

const isCheckFamilyAvailableForPage = (familyConfig, measurements) => {
  if (!familyConfig.availabilityKey) {
    return true;
  }
  if (!measurements) {
    return false;
  }
  return measurements[familyConfig.availabilityKey] === 'measured';
};

export const calculateSinglePageScores = ({
  seoFindings = [],
  accessibilityFindings = [],
  performanceFindings = [],
  performanceMeasurements = null,
}) => {
  const scoreCategoryForPage = (category, findings, measurements) => {
    let availableWeight = 0;
    let totalDeduction = 0;

    for (const familyConfig of CHECK_FAMILIES[category]) {
      if (!isCheckFamilyAvailableForPage(familyConfig, measurements)) {
        continue;
      }
      availableWeight += familyConfig.weight;

      const matching = findings.filter((f) => familyConfig.checkIds.includes(f.checkId));
      if (matching.length === 0) {
        continue;
      }

      const maxMultiplier = Math.max(
        ...matching.map((finding) => getFindingMultiplier(familyConfig, finding))
      );
      totalDeduction += familyConfig.weight * Math.min(1, maxMultiplier);
    }

    if (availableWeight <= 0) {
      return 0;
    }

    return clampScore(((availableWeight - totalDeduction) / availableWeight) * 100);
  };

  const seo = scoreCategoryForPage('seo', seoFindings, null);
  const accessibility = scoreCategoryForPage('accessibility', accessibilityFindings, null);
  const performance = scoreCategoryForPage(
    'performance',
    performanceFindings,
    performanceMeasurements
  );

  const overall = clampScore(
    seo * CATEGORY_WEIGHTS.seo +
      accessibility * CATEGORY_WEIGHTS.accessibility +
      performance * CATEGORY_WEIGHTS.performance
  );

  return { overall, seo, accessibility, performance };
};

const scoreSiteCategory = (category, analyzablePages, siteFindings = []) => {
  const familyConfigs = CHECK_FAMILIES[category];
  let availableWeight = 0;
  let totalDeduction = 0;
  const familyDeductions = [];
  const unavailableFamilies = [];

  for (const familyConfig of familyConfigs) {
    let eligiblePages = analyzablePages;

    if (familyConfig.availabilityKey) {
      eligiblePages = analyzablePages.filter((page) =>
        isCheckFamilyAvailableForPage(familyConfig, page.performanceMeasurements)
      );
      if (eligiblePages.length === 0) {
        unavailableFamilies.push(familyConfig.family);
        continue;
      }
    }

    availableWeight += familyConfig.weight;

    if (familyConfig.scope === 'site') {
      const matching = siteFindings.filter((f) => familyConfig.checkIds.includes(f.checkId));
      if (matching.length === 0) {
        continue;
      }

      let multiplier = 0;
      if (familyConfig.family === 'broken_links') {
        // Scale smoothly for broken links without capping out at a single external broken link.
        const internalBroken = matching.filter((f) => f.severity === 'critical').length;
        const externalBroken = matching.filter((f) => f.severity !== 'critical').length;
        const weightedBroken = internalBroken * 0.45 + externalBroken * 0.25;
        multiplier = Math.min(1, weightedBroken);
      } else {
        multiplier = Math.min(
          1,
          Math.max(...matching.map((finding) => getFindingMultiplier(familyConfig, finding)))
        );
      }

      const deduction = roundToTwo(familyConfig.weight * multiplier);
      totalDeduction += deduction;
      familyDeductions.push({
        family: familyConfig.family,
        weight: familyConfig.weight,
        deduction,
        scope: 'site',
        issueCount: matching.length,
      });
      continue;
    }

    // Page-scoped family: compute deduplicated highest impact per eligible page, then average across eligible pages.
    let cumulativeMultiplier = 0;
    let affectedPagesCount = 0;

    for (const page of eligiblePages) {
      const pageFindings =
        category === 'seo'
          ? page.seoFindings
          : category === 'accessibility'
            ? page.accessibilityFindings
            : page.performanceFindings;
      const matching = (pageFindings || []).filter((f) =>
        familyConfig.checkIds.includes(f.checkId)
      );
      if (matching.length > 0) {
        affectedPagesCount += 1;
        const pageMax = Math.max(
          ...matching.map((finding) => getFindingMultiplier(familyConfig, finding))
        );
        cumulativeMultiplier += Math.min(1, pageMax);
      }
    }

    if (affectedPagesCount > 0) {
      const averageMultiplier = cumulativeMultiplier / eligiblePages.length;
      const deduction = roundToTwo(familyConfig.weight * averageMultiplier);
      totalDeduction += deduction;
      familyDeductions.push({
        family: familyConfig.family,
        weight: familyConfig.weight,
        deduction,
        scope: 'page',
        affectedPagesCount,
        eligiblePagesCount: eligiblePages.length,
      });
    }
  }

  const score =
    availableWeight > 0
      ? clampScore(((availableWeight - totalDeduction) / availableWeight) * 100)
      : 0;

  return {
    score,
    availableWeight,
    totalDeduction: roundToTwo(totalDeduction),
    familyDeductions,
    unavailableFamilies,
  };
};

export const calculateAuditScores = ({
  analyzedPages = [],
  siteFindings = [],
  failedPagesCount = 0,
}) => {
  if (!Array.isArray(analyzedPages) || analyzedPages.length === 0) {
    return {
      analyzable: false,
      overallScore: 0,
      categoryScores: { seo: 0, accessibility: 0, performance: 0 },
      deductions: {
        reason: 'NO_ANALYZABLE_HTML_PAGES',
        failedPagesCount,
        seo: { availableWeight: 0, totalDeduction: 0, familyDeductions: [], unavailableFamilies: [] },
        accessibility: { availableWeight: 0, totalDeduction: 0, familyDeductions: [], unavailableFamilies: [] },
        performance: { availableWeight: 0, totalDeduction: 0, familyDeductions: [], unavailableFamilies: [] },
      },
    };
  }

  const seoResult = scoreSiteCategory(
    'seo',
    analyzedPages,
    siteFindings.filter((f) => f.category === 'seo')
  );
  const accessibilityResult = scoreSiteCategory(
    'accessibility',
    analyzedPages,
    siteFindings.filter((f) => f.category === 'accessibility')
  );
  const performanceResult = scoreSiteCategory(
    'performance',
    analyzedPages,
    siteFindings.filter((f) => f.category === 'performance')
  );

  // Small availability penalty if some discovered pages failed HTTP delivery while at least one page succeeded.
  const totalPages = analyzedPages.length + Math.max(0, failedPagesCount);
  const failedRatio = totalPages > 0 ? failedPagesCount / totalPages : 0;
  const crawlFailurePenalty = failedPagesCount > 0 ? Math.min(10, Math.round(failedRatio * 15)) : 0;

  const seoScore = clampScore(seoResult.score - crawlFailurePenalty);
  const accessibilityScore = accessibilityResult.score;
  const performanceScore = clampScore(performanceResult.score - Math.round(crawlFailurePenalty * 0.5));

  const overallScore = clampScore(
    seoScore * CATEGORY_WEIGHTS.seo +
      accessibilityScore * CATEGORY_WEIGHTS.accessibility +
      performanceScore * CATEGORY_WEIGHTS.performance
  );

  return {
    analyzable: true,
    overallScore,
    categoryScores: {
      seo: seoScore,
      accessibility: accessibilityScore,
      performance: performanceScore,
    },
    deductions: {
      weights: CATEGORY_WEIGHTS,
      failedPagesCount,
      crawlFailurePenalty,
      seo: seoResult,
      accessibility: accessibilityResult,
      performance: performanceResult,
    },
  };
};
