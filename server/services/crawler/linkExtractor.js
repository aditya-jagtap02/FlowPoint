import path from 'node:path';
import * as cheerio from 'cheerio';
import { parseAndNormalizeUrl } from '../security/ssrfGuard.js';
import { BINARY_OR_NON_HTML_EXTENSIONS } from './crawlerConstants.js';

const IGNORED_LINK_SCHEMES = ['mailto:', 'tel:', 'javascript:', 'data:', 'blob:', 'sms:'];

export const isBinaryOrNonHtmlUrl = (normalizedUrl) => {
  try {
    const parsed = new URL(normalizedUrl);
    const ext = path.posix.extname(parsed.pathname || '').toLowerCase();
    return Boolean(ext && BINARY_OR_NON_HTML_EXTENSIONS.has(ext));
  } catch {
    return false;
  }
};

export const resolveAndNormalizeLink = (href, baseUrl) => {
  if (typeof href !== 'string') {
    return { valid: false, reason: 'empty' };
  }

  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return { valid: false, reason: 'fragment_or_empty' };
  }

  const lower = trimmed.toLowerCase();
  if (IGNORED_LINK_SCHEMES.some((scheme) => lower.startsWith(scheme))) {
    return { valid: false, reason: 'non_http_scheme' };
  }

  let resolved;
  try {
    resolved = new URL(trimmed, baseUrl);
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  try {
    const parsed = parseAndNormalizeUrl(resolved.toString());
    return {
      valid: true,
      normalizedUrl: parsed.normalizedUrl,
      origin: parsed.origin,
      isBinary: isBinaryOrNonHtmlUrl(parsed.normalizedUrl),
    };
  } catch (error) {
    return {
      valid: false,
      reason: error?.code === 'SSRF_BLOCKED_PROTOCOL' ? 'non_http_scheme' : 'unsafe_or_invalid',
      errorCode: error?.code || 'INVALID_URL',
    };
  }
};

export const extractPageLinks = (htmlOrDoc, baseUrl, targetOrigin) => {
  const $ = typeof htmlOrDoc === 'function' ? htmlOrDoc : cheerio.load(htmlOrDoc || '');
  const sameOriginHtmlLinks = [];
  const internalLinks = [];
  const externalLinks = [];
  const unsafeLinksSkipped = [];
  const seenSameOriginHtml = new Set();
  const seenInternal = new Set();
  const seenExternal = new Set();

  $('a[href]').each((_, element) => {
    const rawHref = $(element).attr('href');
    const resolved = resolveAndNormalizeLink(rawHref, baseUrl);

    if (!resolved.valid) {
      if (resolved.reason === 'unsafe_or_invalid' && rawHref) {
        unsafeLinksSkipped.push({
          href: String(rawHref).slice(0, 300),
          reason: resolved.errorCode || resolved.reason,
        });
      }
      return;
    }

    const isSameOrigin = resolved.origin === targetOrigin;
    if (isSameOrigin) {
      if (!seenInternal.has(resolved.normalizedUrl)) {
        seenInternal.add(resolved.normalizedUrl);
        internalLinks.push(resolved.normalizedUrl);
      }
      if (!resolved.isBinary && !seenSameOriginHtml.has(resolved.normalizedUrl)) {
        seenSameOriginHtml.add(resolved.normalizedUrl);
        sameOriginHtmlLinks.push(resolved.normalizedUrl);
      }
    } else if (!seenExternal.has(resolved.normalizedUrl)) {
      seenExternal.add(resolved.normalizedUrl);
      externalLinks.push(resolved.normalizedUrl);
    }
  });

  return {
    sameOriginHtmlLinks,
    internalLinks,
    externalLinks,
    unsafeLinksSkipped,
  };
};
