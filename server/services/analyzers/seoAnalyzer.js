import {
  SsrfError,
  parseAndNormalizeUrl,
  safeHttpRequest,
} from '../security/ssrfGuard.js';
import { CRAWL_DEFAULTS } from '../crawler/crawlerConstants.js';
import { extractPageLinks } from '../crawler/linkExtractor.js';
import {
  createFinding,
  getHtmlLang,
  getMetaContentByName,
  getMetaContentByProperty,
  getNormalizedTitle,
  getViewportMeta,
  inspectHeadingOutline,
  inspectImagesAlt,
  loadHtmlDocument,
} from './analyzerUtils.js';

const SEO_LIMITS = Object.freeze({
  TITLE_MIN: 10,
  TITLE_MAX: 60,
  META_DESC_MIN: 50,
  META_DESC_MAX: 160,
  MAX_LINK_BYTES: 64 * 1024,
  LINK_TIMEOUT_MS: 5_000,
});

export const analyzePageSeo = (page, doc = null) => {
  const $ = doc || loadHtmlDocument(page.bodyText);
  const pageUrl = page.finalUrl || page.url;
  const findings = [];

  const title = getNormalizedTitle($);
  if (!title) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_title',
        category: 'seo',
        severity: 'critical',
        title: 'Missing <title> tag',
        description: 'This page does not define a non-empty HTML <title> tag.',
        affectedUrl: pageUrl,
        recommendation: 'Add a unique, descriptive <title> tag (typically 10-60 characters) inside <head>.',
      })
    );
  } else if (title.length < SEO_LIMITS.TITLE_MIN || title.length > SEO_LIMITS.TITLE_MAX) {
    findings.push(
      createFinding({
        checkId: 'seo_title_length',
        category: 'seo',
        severity: 'warning',
        title: 'Suboptimal <title> length',
        description: `The page title is ${title.length} characters long (recommended ${SEO_LIMITS.TITLE_MIN}-${SEO_LIMITS.TITLE_MAX} characters).`,
        affectedUrl: pageUrl,
        recommendation: `Keep the <title> concise and descriptive between ${SEO_LIMITS.TITLE_MIN} and ${SEO_LIMITS.TITLE_MAX} characters.`,
        evidence: { length: title.length, title },
      })
    );
  }

  const metaDescription = getMetaContentByName($, 'description');
  if (!metaDescription) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_meta_description',
        category: 'seo',
        severity: 'critical',
        title: 'Missing meta description',
        description: 'No non-empty <meta name="description"> tag was found on this page.',
        affectedUrl: pageUrl,
        recommendation: 'Add a unique <meta name="description"> summarizing the page within 50-160 characters.',
      })
    );
  } else if (
    metaDescription.length < SEO_LIMITS.META_DESC_MIN ||
    metaDescription.length > SEO_LIMITS.META_DESC_MAX
  ) {
    findings.push(
      createFinding({
        checkId: 'seo_meta_description_length',
        category: 'seo',
        severity: 'warning',
        title: 'Suboptimal meta description length',
        description: `The meta description is ${metaDescription.length} characters long (recommended ${SEO_LIMITS.META_DESC_MIN}-${SEO_LIMITS.META_DESC_MAX} characters).`,
        affectedUrl: pageUrl,
        recommendation: `Adjust the meta description length to ${SEO_LIMITS.META_DESC_MIN}-${SEO_LIMITS.META_DESC_MAX} characters.`,
        evidence: { length: metaDescription.length },
      })
    );
  }

  const canonicalHref = ($('link[rel="canonical"]').first().attr('href') || '').trim();
  if (!canonicalHref) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_canonical',
        category: 'seo',
        severity: 'warning',
        title: 'Missing canonical link tag',
        description: 'This page does not include a <link rel="canonical"> URL.',
        affectedUrl: pageUrl,
        recommendation: 'Specify a valid canonical URL using <link rel="canonical" href="..."> to prevent duplicate indexing.',
      })
    );
  } else {
    try {
      const resolvedCanonical = new URL(canonicalHref, pageUrl).toString();
      const canonicalParsed = parseAndNormalizeUrl(resolvedCanonical);
      const pageOrigin = new URL(pageUrl).origin;
      if (canonicalParsed.origin !== pageOrigin) {
        findings.push(
          createFinding({
            checkId: 'seo_external_canonical',
            category: 'seo',
            severity: 'warning',
            title: 'Canonical URL points to an external origin',
            description: `The canonical link (${canonicalParsed.normalizedUrl}) points outside ${pageOrigin}.`,
            affectedUrl: pageUrl,
            recommendation: 'Verify that pointing search engines to an external canonical origin is intentional.',
            evidence: { canonicalUrl: canonicalParsed.normalizedUrl, pageOrigin },
          })
        );
      }
    } catch {
      findings.push(
        createFinding({
          checkId: 'seo_invalid_canonical',
          category: 'seo',
          severity: 'warning',
          title: 'Invalid canonical link URL',
          description: `The canonical href "${canonicalHref}" is not a valid HTTP(S) URL.`,
          affectedUrl: pageUrl,
          recommendation: 'Update <link rel="canonical"> to a valid absolute HTTP or HTTPS URL.',
          evidence: { canonicalHref },
        })
      );
    }
  }

  const nonEmptyH1Count = $('h1').filter((_, el) => $(el).text().trim().length > 0).length;
  if (nonEmptyH1Count === 0) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_h1',
        category: 'seo',
        severity: 'critical',
        title: 'Missing primary <h1> heading',
        description: 'No non-empty <h1> heading was found on this page.',
        affectedUrl: pageUrl,
        recommendation: 'Include one clear <h1> heading describing the primary topic of the page.',
      })
    );
  } else if (nonEmptyH1Count > 1) {
    findings.push(
      createFinding({
        checkId: 'seo_multiple_h1',
        category: 'seo',
        severity: 'warning',
        title: 'Multiple <h1> headings detected',
        description: `Found ${nonEmptyH1Count} non-empty <h1> headings on this page.`,
        affectedUrl: pageUrl,
        recommendation: 'Use a single primary <h1> heading and use <h2>-<h6> for subsections.',
        evidence: { h1Count: nonEmptyH1Count },
      })
    );
  }

  const headingOutline = inspectHeadingOutline($);
  if (headingOutline.skippedTransitions.length > 0) {
    findings.push(
      createFinding({
        checkId: 'seo_heading_hierarchy',
        category: 'seo',
        severity: 'warning',
        title: 'Heading hierarchy skips structural levels',
        description: `Heading tags skip intermediate levels (${headingOutline.skippedTransitions.slice(0, 5).join(', ')}).`,
        affectedUrl: pageUrl,
        recommendation: 'Structure headings sequentially (h1 -> h2 -> h3) so search engines understand page hierarchy.',
        evidence: { skippedTransitions: headingOutline.skippedTransitions },
      })
    );
  }

  const imgAltStats = inspectImagesAlt($);
  if (imgAltStats.missingAltCount > 0) {
    findings.push(
      createFinding({
        checkId: 'seo_img_missing_alt',
        category: 'seo',
        severity: 'warning',
        title: 'Images missing alt attributes for SEO',
        description: `Found ${imgAltStats.missingAltCount} image(s) missing alt attributes.`,
        affectedUrl: pageUrl,
        recommendation: 'Provide descriptive alt text on informative images to improve image search indexing.',
        evidence: { missingAltCount: imgAltStats.missingAltCount },
      })
    );
  }

  if (!getViewportMeta($)) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_viewport',
        category: 'seo',
        severity: 'warning',
        title: 'Missing viewport meta tag',
        description: 'No <meta name="viewport"> tag was found for mobile responsiveness.',
        affectedUrl: pageUrl,
        recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> inside <head>.',
      })
    );
  }

  if (!getHtmlLang($)) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_html_lang',
        category: 'seo',
        severity: 'warning',
        title: 'Missing lang attribute on <html>',
        description: 'The root <html> tag has no lang attribute specifying document language.',
        affectedUrl: pageUrl,
        recommendation: 'Declare the primary language on the <html> tag (e.g., <html lang="en">).',
      })
    );
  }

  const robotsMeta = (getMetaContentByName($, 'robots') || '').toLowerCase();
  const robotsDirectives = robotsMeta.split(',').map((part) => part.trim());
  if (robotsDirectives.includes('noindex') || robotsDirectives.includes('none')) {
    findings.push(
      createFinding({
        checkId: 'seo_noindex_directive',
        category: 'seo',
        severity: 'warning',
        title: 'Meta robots noindex directive present',
        description: `Page declares <meta name="robots" content="${robotsMeta}"> which instructs search engines not to index it.`,
        affectedUrl: pageUrl,
        recommendation: 'Verify that blocking search indexing on this page is intentional.',
        evidence: { robotsMeta },
      })
    );
  }

  const missingOgTags = [];
  if (!getMetaContentByProperty($, 'og:title')) missingOgTags.push('og:title');
  if (!getMetaContentByProperty($, 'og:description')) missingOgTags.push('og:description');
  if (!getMetaContentByProperty($, 'og:image')) missingOgTags.push('og:image');

  if (missingOgTags.length > 0) {
    findings.push(
      createFinding({
        checkId: 'seo_open_graph_incomplete',
        category: 'seo',
        severity: 'info',
        title: 'Incomplete Open Graph metadata',
        description: `Missing Open Graph tags: ${missingOgTags.join(', ')}.`,
        affectedUrl: pageUrl,
        recommendation: 'Add og:title, og:description, and og:image meta tags for consistent social link previews.',
        evidence: { missingOgTags },
      })
    );
  }

  const hasStructuredData = $('script[type="application/ld+json"]').length > 0;
  if (!hasStructuredData) {
    findings.push(
      createFinding({
        checkId: 'seo_missing_structured_data',
        category: 'seo',
        severity: 'info',
        title: 'No JSON-LD structured data detected',
        description: 'No <script type="application/ld+json"> structured data block was found.',
        affectedUrl: pageUrl,
        recommendation: 'Consider adding Schema.org JSON-LD markup where appropriate for rich search snippets.',
      })
    );
  }

  return {
    title: title || null,
    metaDescription: metaDescription || null,
    findings,
  };
};

const checkSingleLink = async (linkUrl, deps = {}) => {
  const {
    timeoutMs = SEO_LIMITS.LINK_TIMEOUT_MS,
    dnsLookup,
    transport,
    requestFn = safeHttpRequest,
  } = deps;

  try {
    let response = await requestFn(linkUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': CRAWL_DEFAULTS.USER_AGENT },
      timeoutMs,
      maxResponseBytes: SEO_LIMITS.MAX_LINK_BYTES,
      dnsLookup,
      transport,
    });

    if (response.status === 405 || response.status === 501) {
      response = await requestFn(linkUrl, {
        method: 'GET',
        headers: { 'User-Agent': CRAWL_DEFAULTS.USER_AGENT },
        timeoutMs,
        maxResponseBytes: SEO_LIMITS.MAX_LINK_BYTES,
        dnsLookup,
        transport,
      });
    }

    if (response.status >= 400) {
      return { url: linkUrl, outcome: 'broken', httpStatus: response.status, errorCode: null };
    }
    return { url: linkUrl, outcome: 'ok', httpStatus: response.status, errorCode: null };
  } catch (error) {
    if (error instanceof SsrfError) {
      if (
        error.code === 'SSRF_BLOCKED_IP' ||
        error.code === 'SSRF_BLOCKED_HOST' ||
        error.code === 'SSRF_BLOCKED_PORT' ||
        error.code === 'SSRF_BLOCKED_PROTOCOL' ||
        error.code === 'SSRF_EMBEDDED_CREDENTIALS'
      ) {
        return { url: linkUrl, outcome: 'unchecked_unsafe', httpStatus: null, errorCode: error.code };
      }
      return { url: linkUrl, outcome: 'broken', httpStatus: null, errorCode: error.code };
    }
    return { url: linkUrl, outcome: 'broken', httpStatus: null, errorCode: error?.code || 'REQUEST_FAILED' };
  }
};

export const analyzeSiteSeo = async (crawlResult, deps = {}) => {
  const {
    maxLinksChecked = CRAWL_DEFAULTS.MAX_LINKS_CHECKED_PER_AUDIT,
    overallTimeoutMs = CRAWL_DEFAULTS.OVERALL_CRAWL_TIMEOUT_MS,
  } = deps;

  const deadlineAt = deps.deadlineAt || Date.now() + overallTimeoutMs;
  const analyzablePages = (crawlResult.pages || []).filter((p) => p.ok);
  const pageResults = new Map();
  const titleMap = new Map();
  const metaDescMap = new Map();
  const linkSources = new Map(); // normalizedLinkUrl -> { sourceUrl, isInternal }

  const knownCrawledStatus = new Map();
  for (const page of crawlResult.pages || []) {
    knownCrawledStatus.set(page.url, page);
    if (page.finalUrl) {
      knownCrawledStatus.set(page.finalUrl, page);
    }
  }

  for (const page of analyzablePages) {
    const doc = loadHtmlDocument(page.bodyText);
    const pageAnalysis = analyzePageSeo(page, doc);
    const pageUrl = page.finalUrl || page.url;
    pageResults.set(page.url, {
      title: pageAnalysis.title,
      findings: pageAnalysis.findings,
    });

    if (pageAnalysis.title) {
      const key = pageAnalysis.title.toLowerCase();
      if (!titleMap.has(key)) titleMap.set(key, []);
      titleMap.get(key).push(pageUrl);
    }

    if (pageAnalysis.metaDescription) {
      const key = pageAnalysis.metaDescription.toLowerCase();
      if (!metaDescMap.has(key)) metaDescMap.set(key, []);
      metaDescMap.get(key).push(pageUrl);
    }

    const extracted =
      page.links || extractPageLinks(doc, pageUrl, crawlResult.effectiveOrigin);
    for (const internalUrl of extracted.internalLinks || []) {
      if (!linkSources.has(internalUrl)) {
        linkSources.set(internalUrl, { sourceUrl: pageUrl, isInternal: true });
      }
    }
    for (const externalUrl of extracted.externalLinks || []) {
      if (!linkSources.has(externalUrl)) {
        linkSources.set(externalUrl, { sourceUrl: pageUrl, isInternal: false });
      }
    }
  }

  const siteFindings = [];

  for (const [normalizedTitle, urls] of titleMap.entries()) {
    if (urls.length > 1) {
      siteFindings.push(
        createFinding({
          checkId: 'seo_duplicate_title',
          category: 'seo',
          severity: 'warning',
          title: 'Duplicate <title> tags across crawled pages',
          description: `${urls.length} crawled pages share the same title "${normalizedTitle.slice(0, 80)}".`,
          affectedUrl: urls[0],
          recommendation: 'Give each indexable page a distinct <title> reflecting its unique content.',
          evidence: { urls },
        })
      );
    }
  }

  for (const [, urls] of metaDescMap.entries()) {
    if (urls.length > 1) {
      siteFindings.push(
        createFinding({
          checkId: 'seo_duplicate_meta_description',
          category: 'seo',
          severity: 'warning',
          title: 'Duplicate meta descriptions across crawled pages',
          description: `${urls.length} crawled pages share identical meta descriptions.`,
          affectedUrl: urls[0],
          recommendation: 'Write unique meta descriptions tailored to each page.',
          evidence: { urls },
        })
      );
    }
  }

  if (crawlResult.robots?.status !== 'found') {
    siteFindings.push(
      createFinding({
        checkId: 'seo_robots_txt_missing',
        category: 'seo',
        severity: 'info',
        title: 'robots.txt not available',
        description: `Could not retrieve a valid robots.txt file (status: ${crawlResult.robots?.status || 'unknown'}).`,
        affectedUrl: `${crawlResult.effectiveOrigin}/robots.txt`,
        recommendation: 'Publish a valid /robots.txt file to communicate crawl rules and sitemap locations.',
      })
    );
  }

  if (
    crawlResult.sitemap?.status !== 'found' ||
    (crawlResult.sitemap?.urlsDiscovered || 0) === 0
  ) {
    siteFindings.push(
      createFinding({
        checkId: 'seo_sitemap_missing',
        category: 'seo',
        severity: 'info',
        title: 'XML sitemap not found or empty',
        description: `No valid URLs were discovered in sitemap.xml (status: ${crawlResult.sitemap?.status || 'unknown'}).`,
        affectedUrl: `${crawlResult.effectiveOrigin}/sitemap.xml`,
        recommendation: 'Provide an up-to-date XML sitemap and reference it in robots.txt.',
      })
    );
  }

  // Evaluate links: reuse already-crawled pages first, then check remaining unique links up to maxLinksChecked.
  const brokenLinks = [];
  const uncheckedLinks = [];
  let checkedCount = 0;

  for (const [linkUrl, meta] of linkSources.entries()) {
    const crawled = knownCrawledStatus.get(linkUrl);
    if (crawled && !crawled.skippedByRobots) {
      if ((crawled.httpStatus && crawled.httpStatus >= 400) || (!crawled.ok && crawled.error?.code !== 'NON_HTML_CONTENT')) {
        brokenLinks.push({
          url: linkUrl,
          sourceUrl: meta.sourceUrl,
          isInternal: meta.isInternal,
          httpStatus: crawled.httpStatus,
          errorCode: crawled.error?.code || null,
        });
      }
      continue;
    }

    if (checkedCount >= maxLinksChecked) {
      uncheckedLinks.push({ url: linkUrl, reason: 'link_check_cap_reached' });
      continue;
    }

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 150) {
      uncheckedLinks.push({ url: linkUrl, reason: 'timeout_budget_exhausted' });
      continue;
    }

    checkedCount += 1;
    const outcome = await checkSingleLink(linkUrl, {
      ...deps,
      timeoutMs: Math.min(SEO_LIMITS.LINK_TIMEOUT_MS, remainingMs),
    });

    if (outcome.outcome === 'broken') {
      brokenLinks.push({
        url: linkUrl,
        sourceUrl: meta.sourceUrl,
        isInternal: meta.isInternal,
        httpStatus: outcome.httpStatus,
        errorCode: outcome.errorCode,
      });
    } else if (outcome.outcome === 'unchecked_unsafe') {
      uncheckedLinks.push({
        url: linkUrl,
        reason: outcome.errorCode || 'ssrf_blocked',
      });
    }
  }

  for (const broken of brokenLinks) {
    siteFindings.push(
      createFinding({
        checkId: 'seo_broken_link',
        category: 'seo',
        severity: broken.isInternal ? 'critical' : 'warning',
        title: broken.isInternal ? 'Broken internal link detected' : 'Broken external link detected',
        description: `Link target "${broken.url}" returned ${broken.httpStatus ? `HTTP ${broken.httpStatus}` : broken.errorCode || 'an error'}.`,
        affectedUrl: broken.sourceUrl,
        recommendation: 'Update or remove the broken link or restore the target destination.',
        evidence: {
          brokenUrl: broken.url,
          httpStatus: broken.httpStatus,
          errorCode: broken.errorCode,
          isInternal: broken.isInternal,
        },
      })
    );
  }

  return {
    pageResults,
    siteFindings,
    brokenLinksSummary: {
      totalUniqueLinks: linkSources.size,
      checkedCount,
      brokenCount: brokenLinks.length,
      uncheckedCount: uncheckedLinks.length,
      brokenLinks,
      uncheckedLinks,
    },
  };
};
