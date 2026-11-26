import { createFinding, loadHtmlDocument } from './analyzerUtils.js';

export const PERFORMANCE_THRESHOLDS = Object.freeze({
  SLOW_RESPONSE_WARNING_MS: 1500,
  SLOW_RESPONSE_CRITICAL_MS: 4000,
  LARGE_HTML_WARNING_BYTES: 256 * 1024,
  LARGE_HTML_CRITICAL_BYTES: 512 * 1024,
  EXCESSIVE_SCRIPTS_COUNT: 15,
  EXCESSIVE_STYLESHEETS_COUNT: 8,
});

export const PERFORMANCE_LIMITATIONS = Object.freeze([
  'Performance analysis measures server HTML response timing, document payload size, and static asset tags rather than browser Core Web Vitals (LCP, CLS, INP) or Lighthouse scores.',
  'HTTP compression detection inspects the upstream Content-Encoding header after advertising gzip, deflate, and br; compression status reports not_verifiable if compression was not advertised or an unsupported encoding was returned.',
]);

const SUPPORTED_COMPRESSION_ENCODINGS = new Set(['gzip', 'x-gzip', 'deflate', 'br']);

const didRequestAdvertiseCompression = (acceptEncodingHeader) => {
  if (acceptEncodingHeader === undefined || acceptEncodingHeader === null) {
    return true;
  }
  const tokens = String(acceptEncodingHeader)
    .split(',')
    .map((part) => part.split(';')[0].trim().toLowerCase())
    .filter(Boolean);
  return tokens.some((token) => SUPPORTED_COMPRESSION_ENCODINGS.has(token));
};

const evaluateCompressionState = (page) => {
  const rawEncoding = page.contentEncoding
    ? String(page.contentEncoding).trim().toLowerCase()
    : null;
  const encodings = rawEncoding
    ? rawEncoding.split(',').map((item) => item.trim()).filter(Boolean)
    : [];

  if (encodings.length === 1 && SUPPORTED_COMPRESSION_ENCODINGS.has(encodings[0])) {
    return {
      compressionHeader: encodings[0],
      compressionStatus: 'measured',
      compressionEnabled: true,
    };
  }

  const isIdentityOrAbsent =
    encodings.length === 0 || (encodings.length === 1 && encodings[0] === 'identity');

  if (!isIdentityOrAbsent || page.compressionVerifiable === false) {
    return {
      compressionHeader: rawEncoding,
      compressionStatus: 'not_verifiable',
      compressionEnabled: null,
      reason: rawEncoding
        ? `Unsupported or non-standard Content-Encoding "${rawEncoding}" cannot be reliably evaluated.`
        : 'HTTP compression could not be reliably evaluated for this response.',
    };
  }

  const advertised = didRequestAdvertiseCompression(page.requestAcceptEncoding);
  if (!advertised) {
    return {
      compressionHeader: encodings[0] || null,
      compressionStatus: 'not_verifiable',
      compressionEnabled: null,
      reason: 'Compression was not advertised in the outbound Accept-Encoding request header.',
    };
  }

  return {
    compressionHeader: encodings[0] || null,
    compressionStatus: 'not_detected',
    compressionEnabled: false,
  };
};

const isExternalAssetUrl = (rawSrc, pageUrl) => {
  if (!rawSrc || !pageUrl) return false;
  try {
    const resolved = new URL(rawSrc, pageUrl);
    const pageOrigin = new URL(pageUrl).origin;
    return resolved.origin !== pageOrigin;
  } catch {
    return false;
  }
};

export const analyzePagePerformance = (page, doc = null) => {
  const $ = doc || loadHtmlDocument(page.bodyText);
  const pageUrl = page.finalUrl || page.url;
  const findings = [];

  const responseTimeMs =
    typeof page.responseTimeMs === 'number' && Number.isFinite(page.responseTimeMs)
      ? page.responseTimeMs
      : null;
  const htmlSizeBytes =
    typeof page.contentBytes === 'number' && Number.isFinite(page.contentBytes)
      ? page.contentBytes
      : Buffer.byteLength(page.bodyText || '', 'utf8');

  let scriptCount = 0;
  let externalScriptCount = 0;
  $('script[src]').each((_, el) => {
    scriptCount += 1;
    if (isExternalAssetUrl($(el).attr('src'), pageUrl)) {
      externalScriptCount += 1;
    }
  });

  let renderBlockingHeadScripts = 0;
  $('head script[src]').each((_, el) => {
    const $el = $(el);
    const isAsync = $el.attr('async') !== undefined;
    const isDefer = $el.attr('defer') !== undefined;
    const isModule = ($el.attr('type') || '').trim().toLowerCase() === 'module';
    if (!isAsync && !isDefer && !isModule) {
      renderBlockingHeadScripts += 1;
    }
  });

  let stylesheetCount = 0;
  let externalStylesheetCount = 0;
  $('link[rel="stylesheet"][href]').each((_, el) => {
    stylesheetCount += 1;
    if (isExternalAssetUrl($(el).attr('href'), pageUrl)) {
      externalStylesheetCount += 1;
    }
  });

  let imageCount = 0;
  let externalImageCount = 0;
  let imagesMissingDimensions = 0;
  $('img').each((_, el) => {
    imageCount += 1;
    const src = $(el).attr('src');
    if (src && isExternalAssetUrl(src, pageUrl)) {
      externalImageCount += 1;
    }
    const width = ($(el).attr('width') || '').trim();
    const height = ($(el).attr('height') || '').trim();
    if (!width || !height) {
      imagesMissingDimensions += 1;
    }
  });

  const externalResourceCount =
    externalScriptCount + externalStylesheetCount + externalImageCount;

  const wireBytes =
    typeof page.wireBytes === 'number' && Number.isFinite(page.wireBytes) ? page.wireBytes : null;
  const compressionState = evaluateCompressionState(page);

  if (responseTimeMs !== null) {
    if (responseTimeMs > PERFORMANCE_THRESHOLDS.SLOW_RESPONSE_CRITICAL_MS) {
      findings.push(
        createFinding({
          checkId: 'perf_slow_response',
          category: 'performance',
          severity: 'critical',
          title: 'Very slow HTML response time',
          description: `Server took ${responseTimeMs}ms to return the HTML document.`,
          affectedUrl: pageUrl,
          recommendation: 'Optimize server rendering, database queries, or edge caching to reduce TTFB/response latency.',
          evidence: { responseTimeMs, measurementType: 'measured' },
        })
      );
    } else if (responseTimeMs > PERFORMANCE_THRESHOLDS.SLOW_RESPONSE_WARNING_MS) {
      findings.push(
        createFinding({
          checkId: 'perf_slow_response',
          category: 'performance',
          severity: 'warning',
          title: 'Slow HTML response time',
          description: `Server took ${responseTimeMs}ms to return the HTML document (recommended <= ${PERFORMANCE_THRESHOLDS.SLOW_RESPONSE_WARNING_MS}ms).`,
          affectedUrl: pageUrl,
          recommendation: 'Review backend processing and page caching to speed up initial HTML delivery.',
          evidence: { responseTimeMs, measurementType: 'measured' },
        })
      );
    }
  }

  if (htmlSizeBytes > PERFORMANCE_THRESHOLDS.LARGE_HTML_CRITICAL_BYTES) {
    findings.push(
      createFinding({
        checkId: 'perf_large_html',
        category: 'performance',
        severity: 'critical',
        title: 'Excessively large HTML payload',
        description: `HTML document size is ${Math.round(htmlSizeBytes / 1024)} KB.`,
        affectedUrl: pageUrl,
        recommendation: 'Reduce inline payloads, bloated DOM markup, or large embedded JSON/state blobs.',
        evidence: { htmlSizeBytes, measurementType: 'measured' },
      })
    );
  } else if (htmlSizeBytes > PERFORMANCE_THRESHOLDS.LARGE_HTML_WARNING_BYTES) {
    findings.push(
      createFinding({
        checkId: 'perf_large_html',
        category: 'performance',
        severity: 'warning',
        title: 'Large HTML payload',
        description: `HTML document size is ${Math.round(htmlSizeBytes / 1024)} KB (recommended <= 256 KB).`,
        affectedUrl: pageUrl,
        recommendation: 'Trim unnecessary DOM nodes or move large inline assets into cacheable external bundles.',
        evidence: { htmlSizeBytes, measurementType: 'measured' },
      })
    );
  }

  if (renderBlockingHeadScripts > 0) {
    findings.push(
      createFinding({
        checkId: 'perf_render_blocking_scripts',
        category: 'performance',
        severity: 'warning',
        title: 'Render-blocking scripts in <head>',
        description: `Found ${renderBlockingHeadScripts} <script src> tag(s) in <head> without async, defer, or type="module".`,
        affectedUrl: pageUrl,
        recommendation: 'Add defer or async attributes to non-critical head scripts to avoid blocking initial HTML parsing.',
        evidence: { count: renderBlockingHeadScripts, measurementType: 'heuristic' },
      })
    );
  }

  if (scriptCount > PERFORMANCE_THRESHOLDS.EXCESSIVE_SCRIPTS_COUNT) {
    findings.push(
      createFinding({
        checkId: 'perf_excessive_scripts',
        category: 'performance',
        severity: 'warning',
        title: 'High number of external script tags',
        description: `Page references ${scriptCount} external script tags.`,
        affectedUrl: pageUrl,
        recommendation: 'Bundle, tree-shake, or lazy-load non-essential JavaScript files.',
        evidence: { scriptCount, measurementType: 'measured' },
      })
    );
  }

  if (stylesheetCount > PERFORMANCE_THRESHOLDS.EXCESSIVE_STYLESHEETS_COUNT) {
    findings.push(
      createFinding({
        checkId: 'perf_excessive_stylesheets',
        category: 'performance',
        severity: 'warning',
        title: 'High number of stylesheet requests',
        description: `Page references ${stylesheetCount} external stylesheet links.`,
        affectedUrl: pageUrl,
        recommendation: 'Consolidate stylesheets to reduce request overhead.',
        evidence: { stylesheetCount, measurementType: 'measured' },
      })
    );
  }

  if (imagesMissingDimensions > 0) {
    findings.push(
      createFinding({
        checkId: 'perf_images_missing_dimensions',
        category: 'performance',
        severity: 'info',
        title: 'Images missing explicit width and height attributes',
        description: `Found ${imagesMissingDimensions} <img> element(s) without explicit HTML width/height dimensions.`,
        affectedUrl: pageUrl,
        recommendation: 'Set width and height attributes on images to reserve layout space during loading.',
        evidence: { imagesMissingDimensions, measurementType: 'heuristic' },
      })
    );
  }

  if (compressionState.compressionStatus === 'not_detected') {
    findings.push(
      createFinding({
        checkId: 'perf_compression_not_detected',
        category: 'performance',
        severity: 'info',
        title: 'HTTP compression header not detected',
        description:
          compressionState.compressionHeader === 'identity'
            ? 'Server returned Content-Encoding: identity after crawler advertised gzip, deflate, br.'
            : 'No supported Content-Encoding header (gzip/deflate/br) was returned after crawler advertised compression.',
        affectedUrl: pageUrl,
        recommendation: 'Enable gzip or Brotli compression at your web server or CDN for compressed HTML delivery.',
        evidence: {
          compressionHeader: compressionState.compressionHeader,
          requestAcceptEncoding: page.requestAcceptEncoding || null,
          measurementType: 'header_observation',
        },
      })
    );
  } else if (compressionState.compressionStatus === 'not_verifiable') {
    findings.push(
      createFinding({
        checkId: 'perf_compression_not_verifiable',
        category: 'performance',
        severity: 'info',
        title: 'HTTP compression could not be verified',
        description: compressionState.reason,
        affectedUrl: pageUrl,
        recommendation: 'Serve standard gzip, deflate, or Brotli Content-Encoding for compressed text/html responses.',
        evidence: {
          compressionHeader: compressionState.compressionHeader,
          requestAcceptEncoding: page.requestAcceptEncoding || null,
          measurementType: 'header_observation',
        },
      })
    );
  }

  return {
    findings,
    measurements: {
      responseTimeMs,
      responseTimeStatus: responseTimeMs !== null ? 'measured' : 'unavailable',
      htmlSizeBytes,
      wireBytes,
      htmlSizeStatus: 'measured',
      externalResourceCount,
      scriptCount,
      stylesheetCount,
      imageCount,
      imagesMissingDimensions,
      renderBlockingHeadScripts,
      compressionEnabled: compressionState.compressionEnabled,
      compressionHeader: compressionState.compressionHeader,
      compressionStatus: compressionState.compressionStatus,
    },
  };
};

export const analyzeSitePerformance = (crawlResult) => {
  const analyzablePages = (crawlResult.pages || []).filter((p) => p.ok);
  const pageResults = new Map();

  for (const page of analyzablePages) {
    const doc = loadHtmlDocument(page.bodyText);
    pageResults.set(page.url, analyzePagePerformance(page, doc));
  }

  return {
    pageResults,
    crawledPagesCount: (crawlResult.pages || []).length,
    analyzablePagesCount: analyzablePages.length,
    limitations: [...PERFORMANCE_LIMITATIONS],
  };
};
