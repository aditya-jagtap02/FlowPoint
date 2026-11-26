import * as cheerio from 'cheerio';
import {
  SsrfError,
  parseAndNormalizeUrl,
  safeHttpRequest,
} from '../security/ssrfGuard.js';
import { CRAWL_DEFAULTS } from './crawlerConstants.js';
import { isBinaryOrNonHtmlUrl } from './linkExtractor.js';

const normalizeHeaderValue = (headers, name) => {
  if (!headers || typeof headers !== 'object') {
    return null;
  }
  const value = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(value)) {
    return value[0] || null;
  }
  return value || null;
};

export const isHtmlContentType = (contentTypeHeader) => {
  if (!contentTypeHeader || typeof contentTypeHeader !== 'string') {
    return false;
  }
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  return mime === 'text/html' || mime === 'application/xhtml+xml';
};

export const parseRobotsTxt = (rawText) => {
  const lines = String(rawText || '').split(/\r?\n/);
  const groups = [];
  let currentAgents = [];
  let currentRules = [];

  const flushGroup = () => {
    if (currentAgents.length > 0) {
      groups.push({ agents: currentAgents, rules: currentRules });
    }
    currentAgents = [];
    currentRules = [];
  };

  let seenDirectiveInGroup = false;
  const sitemaps = [];

  for (const rawLine of lines) {
    const commentIndex = rawLine.indexOf('#');
    const cleanLine = (commentIndex >= 0 ? rawLine.slice(0, commentIndex) : rawLine).trim();
    if (!cleanLine) {
      continue;
    }

    const colonIndex = cleanLine.indexOf(':');
    if (colonIndex <= 0) {
      continue;
    }

    const directive = cleanLine.slice(0, colonIndex).trim().toLowerCase();
    const value = cleanLine.slice(colonIndex + 1).trim();

    if (directive === 'sitemap') {
      if (value) {
        sitemaps.push(value);
      }
      continue;
    }

    if (directive === 'user-agent') {
      if (seenDirectiveInGroup) {
        flushGroup();
        seenDirectiveInGroup = false;
      }
      if (value) {
        currentAgents.push(value.toLowerCase());
      }
      continue;
    }

    if (directive === 'disallow' || directive === 'allow') {
      if (currentAgents.length === 0) {
        continue;
      }
      seenDirectiveInGroup = true;
      currentRules.push({
        type: directive,
        pattern: value,
      });
    }
  }
  flushGroup();

  // RFC 9309: prefer explicit bot match over wildcard '*', merging matching groups for the same specificity.
  const botGroups = groups.filter((group) =>
    group.agents.some((agent) => agent.includes(CRAWL_DEFAULTS.BOT_NAME))
  );
  const wildcardGroups = groups.filter((group) => group.agents.includes('*'));
  const activeGroups = botGroups.length > 0 ? botGroups : wildcardGroups;
  const activeRules = activeGroups.flatMap((group) => group.rules);

  const matchesRobotsPattern = (pathAndQuery, pattern) => {
    if (!pattern) {
      return false;
    }
    if (!pattern.includes('*') && !pattern.endsWith('$')) {
      return pathAndQuery.startsWith(pattern);
    }

    const anchoredEnd = pattern.endsWith('$');
    const rawPattern = anchoredEnd ? pattern.slice(0, -1) : pattern;
    const escaped = rawPattern
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    const regex = new RegExp(`^${escaped}${anchoredEnd ? '$' : ''}`);
    return regex.test(pathAndQuery);
  };

  const isAllowed = (targetUrl) => {
    if (activeRules.length === 0) {
      return true;
    }

    let pathAndQuery;
    try {
      const parsed = new URL(targetUrl);
      pathAndQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;
    } catch {
      return false;
    }

    let bestMatch = null;
    for (const rule of activeRules) {
      if (!rule.pattern) {
        continue;
      }
      if (!matchesRobotsPattern(pathAndQuery, rule.pattern)) {
        continue;
      }
      const matchLength = rule.pattern.length;
      if (
        !bestMatch ||
        matchLength > bestMatch.length ||
        (matchLength === bestMatch.length && rule.type === 'allow')
      ) {
        bestMatch = { type: rule.type, length: matchLength };
      }
    }

    return !bestMatch || bestMatch.type !== 'disallow';
  };

  return {
    isAllowed,
    sitemaps,
    ruleCount: activeRules.length,
  };
};

export const fetchRobotsTxt = async (origin, deps = {}) => {
  const {
    timeoutMs = CRAWL_DEFAULTS.PER_REQUEST_TIMEOUT_MS,
    dnsLookup,
    transport,
    requestFn = safeHttpRequest,
  } = deps;

  const robotsUrl = `${origin}/robots.txt`;
  try {
    const response = await requestFn(robotsUrl, {
      method: 'GET',
      headers: { 'User-Agent': CRAWL_DEFAULTS.USER_AGENT },
      timeoutMs,
      maxResponseBytes: CRAWL_DEFAULTS.MAX_ROBOTS_BYTES,
      dnsLookup,
      transport,
    });

    if (response.status >= 200 && response.status < 300) {
      const parsed = parseRobotsTxt(response.body.toString('utf8'));
      return {
        status: 'found',
        httpStatus: response.status,
        ...parsed,
      };
    }

    return {
      status: response.status === 404 ? 'not_found' : 'http_error',
      httpStatus: response.status,
      isAllowed: () => true,
      sitemaps: [],
      ruleCount: 0,
    };
  } catch (error) {
    return {
      status: error instanceof SsrfError ? error.code.toLowerCase() : 'unreachable',
      httpStatus: null,
      isAllowed: () => true,
      sitemaps: [],
      ruleCount: 0,
    };
  }
};

export const fetchSitemapUrls = async (origin, robotsSitemaps = [], deps = {}) => {
  const {
    timeoutMs = CRAWL_DEFAULTS.PER_REQUEST_TIMEOUT_MS,
    maxUrls = CRAWL_DEFAULTS.MAX_SITEMAP_URLS,
    dnsLookup,
    transport,
    requestFn = safeHttpRequest,
  } = deps;

  const candidateUrls = [];
  const seenCandidates = new Set();

  for (const rawSitemap of robotsSitemaps) {
    try {
      const parsed = parseAndNormalizeUrl(rawSitemap);
      if (parsed.origin === origin && !seenCandidates.has(parsed.normalizedUrl)) {
        seenCandidates.add(parsed.normalizedUrl);
        candidateUrls.push(parsed.normalizedUrl);
      }
    } catch {
      // Ignore invalid or cross-origin sitemap entries in robots.txt.
    }
  }

  const defaultSitemap = `${origin}/sitemap.xml`;
  if (!seenCandidates.has(defaultSitemap)) {
    candidateUrls.push(defaultSitemap);
  }

  for (const sitemapUrl of candidateUrls.slice(0, 2)) {
    try {
      const response = await requestFn(sitemapUrl, {
        method: 'GET',
        headers: { 'User-Agent': CRAWL_DEFAULTS.USER_AGENT },
        timeoutMs,
        maxResponseBytes: CRAWL_DEFAULTS.MAX_SITEMAP_BYTES,
        dnsLookup,
        transport,
      });

      if (response.status < 200 || response.status >= 300) {
        continue;
      }

      const xml = response.body.toString('utf8');
      const $ = cheerio.load(xml, { xmlMode: true });
      const discovered = [];
      const seenUrls = new Set();

      $('url > loc, urlset > url > loc, loc').each((_, el) => {
        if (discovered.length >= maxUrls) {
          return false;
        }
        // Only treat direct <url><loc> entries as crawlable page URLs; skip <sitemap><loc> index pointers.
        if ($(el).parent().is('sitemap')) {
          return undefined;
        }
        const loc = $(el).text().trim();
        if (!loc) {
          return undefined;
        }
        try {
          const parsed = parseAndNormalizeUrl(loc);
          if (
            parsed.origin === origin &&
            !isBinaryOrNonHtmlUrl(parsed.normalizedUrl) &&
            !seenUrls.has(parsed.normalizedUrl)
          ) {
            seenUrls.add(parsed.normalizedUrl);
            discovered.push(parsed.normalizedUrl);
          }
        } catch {
          // Skip invalid or unsafe URLs inside sitemap.xml.
        }
        return undefined;
      });

      return {
        status: 'found',
        sitemapUrl,
        urls: discovered,
      };
    } catch {
      // Try next sitemap candidate or return unavailable.
    }
  }

  return {
    status: 'not_found',
    sitemapUrl: null,
    urls: [],
  };
};

export const fetchHtmlPage = async (url, deps = {}) => {
  const {
    timeoutMs = CRAWL_DEFAULTS.PER_REQUEST_TIMEOUT_MS,
    maxResponseBytes = CRAWL_DEFAULTS.MAX_HTML_WIRE_BYTES,
    maxDecompressedBytes = CRAWL_DEFAULTS.MAX_HTML_DECOMPRESSED_BYTES,
    acceptEncoding = CRAWL_DEFAULTS.ACCEPT_ENCODING,
    dnsLookup,
    transport,
    requestFn = safeHttpRequest,
  } = deps;

  try {
    const response = await requestFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': CRAWL_DEFAULTS.USER_AGENT,
        'Accept-Encoding': acceptEncoding,
      },
      timeoutMs,
      maxResponseBytes,
      maxDecompressedBytes,
      dnsLookup,
      transport,
    });

    const contentType = normalizeHeaderValue(response.headers, 'content-type');
    const contentEncoding =
      response.contentEncoding ?? normalizeHeaderValue(response.headers, 'content-encoding');
    const isHtml = isHtmlContentType(contentType);

    return {
      ok: response.status >= 200 && response.status < 300 && isHtml,
      url,
      finalUrl: response.finalUrl,
      status: response.status,
      contentType,
      contentEncoding,
      requestAcceptEncoding: response.requestAcceptEncoding || acceptEncoding,
      isHtml,
      bodyText: isHtml ? response.body.toString('utf8') : '',
      contentBytes: response.contentBytes,
      wireBytes: response.wireBytes ?? response.contentBytes,
      responseTimeMs: response.responseTimeMs,
      redirectCount: response.redirectCount,
      error:
        response.status >= 400
          ? { code: `HTTP_${response.status}`, message: `HTTP status ${response.status}` }
          : !isHtml
            ? {
                code: 'NON_HTML_CONTENT',
                message: `Unsupported content type: ${contentType || 'unknown'}`,
              }
            : null,
    };
  } catch (error) {
    return {
      ok: false,
      url,
      finalUrl: null,
      status: null,
      contentType: null,
      contentEncoding: null,
      isHtml: false,
      bodyText: '',
      contentBytes: 0,
      responseTimeMs: null,
      redirectCount: 0,
      error: {
        code: error?.code || 'FETCH_ERROR',
        message: error?.message || 'Failed to fetch page',
      },
    };
  }
};
