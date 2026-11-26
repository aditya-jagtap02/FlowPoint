import { parseAndNormalizeUrl } from '../security/ssrfGuard.js';
import { CRAWL_DEFAULTS } from './crawlerConstants.js';
import { createCrawlQueue } from './crawlQueue.js';
import { extractPageLinks, isBinaryOrNonHtmlUrl } from './linkExtractor.js';
import {
  fetchHtmlPage,
  fetchRobotsTxt,
  fetchSitemapUrls,
} from './pageFetcher.js';

const withTimeout = (promise, ms) => {
  if (ms <= 0) {
    return Promise.resolve({ timedOut: true });
  }
  let timerId;
  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  return Promise.race([promise.then((value) => ({ timedOut: false, value })), timeoutPromise]).finally(
    () => clearTimeout(timerId)
  );
};

export const crawlWebsite = async (rawTargetUrl, config = {}, deps = {}) => {
  const startedAtMs = Date.now();
  const parsedTarget = parseAndNormalizeUrl(rawTargetUrl);

  const maxPages = Math.min(
    Math.max(1, Number(config.maxPages) || CRAWL_DEFAULTS.MAX_PAGES),
    CRAWL_DEFAULTS.MAX_PAGES
  );
  const maxDepth = Math.min(
    Math.max(0, config.maxDepth ?? CRAWL_DEFAULTS.MAX_DEPTH),
    CRAWL_DEFAULTS.MAX_DEPTH
  );
  const perRequestTimeoutMs = Math.min(
    Math.max(100, Number(config.perRequestTimeoutMs) || CRAWL_DEFAULTS.PER_REQUEST_TIMEOUT_MS),
    CRAWL_DEFAULTS.PER_REQUEST_TIMEOUT_MS
  );
  const overallTimeoutMs = Math.min(
    Math.max(200, Number(config.overallTimeoutMs) || CRAWL_DEFAULTS.OVERALL_CRAWL_TIMEOUT_MS),
    CRAWL_DEFAULTS.OVERALL_CRAWL_TIMEOUT_MS
  );
  const concurrency = Math.min(
    Math.max(1, Number(config.concurrency) || CRAWL_DEFAULTS.MAX_CONCURRENCY),
    CRAWL_DEFAULTS.MAX_CONCURRENCY
  );

  const deadlineAt = startedAtMs + overallTimeoutMs;
  const getRemainingBudgetMs = () => Math.max(0, deadlineAt - Date.now());
  const getStepTimeoutMs = () => Math.min(perRequestTimeoutMs, getRemainingBudgetMs());

  const robots = await fetchRobotsTxt(parsedTarget.origin, {
    ...deps,
    timeoutMs: getStepTimeoutMs(),
  });

  const sitemap =
    getRemainingBudgetMs() > 0
      ? await fetchSitemapUrls(parsedTarget.origin, robots.sitemaps, {
          ...deps,
          timeoutMs: getStepTimeoutMs(),
        })
      : { status: 'skipped_timeout', sitemapUrl: null, urls: [] };

  const queue = createCrawlQueue({ maxPages, maxDepth });
  queue.enqueue(parsedTarget.normalizedUrl, 0, { source: 'seed' });

  let sitemapEnqueued = false;
  const enqueueSitemapCandidates = (originForScope) => {
    if (sitemapEnqueued || maxDepth < 1) {
      return;
    }
    sitemapEnqueued = true;
    for (const sitemapPageUrl of sitemap.urls) {
      try {
        const parsed = parseAndNormalizeUrl(sitemapPageUrl);
        if (parsed.origin === originForScope) {
          queue.enqueue(parsed.normalizedUrl, 1, { source: 'sitemap' });
        }
      } catch {
        // Skip invalid entries.
      }
    }
  };

  let effectiveOrigin = parsedTarget.origin;
  let pagesDispatched = 0;
  let pagesSucceeded = 0;
  let pagesFailed = 0;
  let robotsDisallowedCount = 0;
  let timedOut = false;
  const pages = [];
  const inFlight = new Set();

  const processItem = async (item) => {
    const stepTimeout = getStepTimeoutMs();
    if (stepTimeout <= 0) {
      timedOut = true;
      return;
    }

    const result = await fetchHtmlPage(item.url, {
      ...deps,
      timeoutMs: stepTimeout,
    });

    // If the seed URL redirected canonically (e.g. apex -> www), keep crawl bounded to the canonical final origin.
    if (item.depth === 0 && result.finalUrl) {
      try {
        effectiveOrigin = parseAndNormalizeUrl(result.finalUrl).origin;
      } catch {
        // Keep initial target origin if finalUrl cannot be parsed.
      }
    }

    let links = {
      sameOriginHtmlLinks: [],
      internalLinks: [],
      externalLinks: [],
      unsafeLinksSkipped: [],
    };

    if (result.ok) {
      pagesSucceeded += 1;
      const baseForLinks = result.finalUrl || item.url;
      links = extractPageLinks(result.bodyText, baseForLinks, effectiveOrigin);

      if (item.depth < maxDepth) {
        for (const nextUrl of links.sameOriginHtmlLinks) {
          if (!isBinaryOrNonHtmlUrl(nextUrl)) {
            queue.enqueue(nextUrl, item.depth + 1, { source: 'crawl' });
          }
        }
      }
    } else {
      pagesFailed += 1;
    }

    if (item.depth === 0) {
      enqueueSitemapCandidates(effectiveOrigin);
    }

    pages.push({
      url: item.url,
      finalUrl: result.finalUrl,
      crawlDepth: item.depth,
      source: item.source,
      ok: result.ok,
      skippedByRobots: false,
      httpStatus: result.status,
      contentType: result.contentType,
      contentEncoding: result.contentEncoding,
      requestAcceptEncoding: result.requestAcceptEncoding || null,
      bodyText: result.bodyText,
      contentBytes: result.contentBytes,
      wireBytes: result.wireBytes ?? result.contentBytes,
      responseTimeMs: result.responseTimeMs,
      redirectCount: result.redirectCount,
      links,
      error: result.error,
    });
  };

  while ((queue.size() > 0 || inFlight.size > 0) && !timedOut) {
    if (getRemainingBudgetMs() <= 0) {
      timedOut = true;
      break;
    }

    while (
      inFlight.size < concurrency &&
      pagesDispatched < maxPages &&
      queue.size() > 0 &&
      getRemainingBudgetMs() > 0
    ) {
      const nextItem = queue.dequeue();
      if (!nextItem) {
        break;
      }
      if (!robots.isAllowed(nextItem.url)) {
        robotsDisallowedCount += 1;
        continue;
      }
      pagesDispatched += 1;
      const workerPromise = processItem(nextItem).finally(() => {
        inFlight.delete(workerPromise);
      });
      inFlight.add(workerPromise);
    }

    if (inFlight.size === 0) {
      break;
    }

    const raceOutcome = await withTimeout(Promise.race(inFlight), getRemainingBudgetMs());
    if (raceOutcome.timedOut) {
      timedOut = true;
      break;
    }
  }

  // Ensure any settled/in-flight requests don't leak unhandled rejections if timeout occurred.
  if (inFlight.size > 0) {
    await Promise.allSettled(Array.from(inFlight));
  }

  const durationMs = Date.now() - startedAtMs;

  return {
    targetUrl: parsedTarget.normalizedUrl,
    effectiveOrigin,
    pages,
    robots: {
      status: robots.status,
      httpStatus: robots.httpStatus,
      ruleCount: robots.ruleCount,
      sitemaps: robots.sitemaps,
    },
    sitemap: {
      status: sitemap.status,
      sitemapUrl: sitemap.sitemapUrl,
      urlsDiscovered: sitemap.urls.length,
    },
    crawlStats: {
      maxPages,
      maxDepth,
      concurrency,
      pagesQueued: queue.seenCount(),
      pagesCrawled: pages.length,
      pagesSucceeded,
      pagesFailed,
      robotsTxtStatus: robots.status,
      robotsDisallowedCount,
      sitemapStatus: sitemap.status,
      sitemapUrlsDiscovered: sitemap.urls.length,
      timedOut,
      remainingBudgetMs: getRemainingBudgetMs(),
      durationMs,
    },
  };
};
