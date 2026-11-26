import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeSiteAccessibility } from '../services/analyzers/accessibilityAnalyzer.js';
import { analyzeSitePerformance } from '../services/analyzers/performanceAnalyzer.js';
import { analyzeSiteSeo } from '../services/analyzers/seoAnalyzer.js';

const PUBLIC_IPV4 = '93.184.216.34';
const makeDns = () => async () => [{ address: PUBLIC_IPV4, family: 4 }];

describe('Phase 4C — SEO, Accessibility & Performance Analyzers', () => {
  it('detects SEO page checks, cross-page duplicates, and SSRF-safe bounded broken link checks', async () => {
    const manyLinks = Array.from({ length: 18 }, (_, i) => `<a href="https://ext.example.org/item-${i}">Item ${i}</a>`).join('');
    const crawlResult = {
      effectiveOrigin: 'https://example.com',
      robots: { status: 'not_found' },
      sitemap: { status: 'not_found', urlsDiscovered: 0 },
      pages: [
        {
          url: 'https://example.com/',
          finalUrl: 'https://example.com/',
          ok: true,
          httpStatus: 200,
          bodyText: `
            <html>
              <head>
                <title>Shared Duplicate Title For SEO Audit Checks</title>
                <meta name="description" content="This shared meta description exceeds fifty characters so length passes on both pages.">
                <meta name="robots" content="noindex">
              </head>
              <body>
                <h1>First Heading</h1>
                <h1>Second Heading</h1>
                <h3>Skipped Heading Level</h3>
                <img src="/no-alt.png">
                <a href="https://example.com/broken-internal">Broken</a>
                <a href="http://127.0.0.1/internal-secret">Unsafe Link</a>
                ${manyLinks}
              </body>
            </html>
          `,
          links: {
            internalLinks: ['https://example.com/broken-internal', 'https://example.com/about'],
            externalLinks: [
              ...Array.from({ length: 18 }, (_, i) => `https://ext.example.org/item-${i}`),
              'http://127.0.0.1/internal-secret',
            ],
          },
        },
        {
          url: 'https://example.com/about',
          finalUrl: 'https://example.com/about',
          ok: true,
          httpStatus: 200,
          bodyText: `
            <html lang="en">
              <head>
                <title>Shared Duplicate Title For SEO Audit Checks</title>
                <meta name="description" content="This shared meta description exceeds fifty characters so length passes on both pages.">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <link rel="canonical" href="https://other.example.org/about">
              </head>
              <body>
                <p>No H1 here</p>
              </body>
            </html>
          `,
          links: { internalLinks: [], externalLinks: [] },
        },
      ],
    };

    const seoResult = await analyzeSiteSeo(crawlResult, {
      maxLinksChecked: 15,
      dnsLookup: makeDns(),
      transport: async ({ parsedUrl }) => {
        if (parsedUrl.normalizedUrl === 'https://example.com/broken-internal') {
          return { status: 404, headers: {}, body: Buffer.alloc(0) };
        }
        return { status: 200, headers: {}, body: Buffer.alloc(0) };
      },
    });

    const homeIds = seoResult.pageResults.get('https://example.com/').findings.map((f) => f.checkId);
    const aboutIds = seoResult.pageResults.get('https://example.com/about').findings.map((f) => f.checkId);
    const siteIds = seoResult.siteFindings.map((f) => f.checkId);

    assert.ok(homeIds.includes('seo_missing_canonical'));
    assert.ok(homeIds.includes('seo_multiple_h1'));
    assert.ok(homeIds.includes('seo_heading_hierarchy'));
    assert.ok(homeIds.includes('seo_img_missing_alt'));
    assert.ok(homeIds.includes('seo_missing_viewport'));
    assert.ok(homeIds.includes('seo_missing_html_lang'));
    assert.ok(homeIds.includes('seo_noindex_directive'));
    assert.ok(homeIds.includes('seo_open_graph_incomplete'));
    assert.ok(homeIds.includes('seo_missing_structured_data'));
    assert.ok(aboutIds.includes('seo_missing_h1'));
    assert.ok(aboutIds.includes('seo_external_canonical'));

    assert.ok(siteIds.includes('seo_duplicate_title'));
    assert.ok(siteIds.includes('seo_duplicate_meta_description'));
    assert.ok(siteIds.includes('seo_robots_txt_missing'));
    assert.ok(siteIds.includes('seo_sitemap_missing'));
    assert.ok(siteIds.includes('seo_broken_link'));

    assert.equal(seoResult.brokenLinksSummary.checkedCount, 15);
    assert.equal(seoResult.brokenLinksSummary.brokenCount, 1);
    assert.ok(seoResult.brokenLinksSummary.uncheckedCount >= 4);
  });

  it('detects HTML accessibility issues while allowing decorative alt="" and reporting limitations', () => {
    const crawlResult = {
      pages: [
        {
          url: 'https://example.com/',
          finalUrl: 'https://example.com/',
          ok: true,
          bodyText: `
            <html>
              <head>
                <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
              </head>
              <body>
                <h1>Main Title</h1>
                <h3>Skipped H2</h3>
                <h2></h2>
                <img src="/hero.png">
                <img src="/spacer.png" alt="">
                <button></button>
                <a href="/more"></a>
                <form><input type="text" id="email"></form>
                <table><tr><td>Cell</td></tr></table>
                <iframe src="https://video.example.com/embed"></iframe>
              </body>
            </html>
          `,
        },
        {
          url: 'https://example.com/no-viewport',
          finalUrl: 'https://example.com/no-viewport',
          ok: true,
          bodyText: '<html lang="en"><head><title>No Viewport</title></head><body><h1>Hi</h1></body></html>',
        },
      ],
    };

    const a11y = analyzeSiteAccessibility(crawlResult);
    const findings = a11y.pageResults.get('https://example.com/').findings;
    const ids = findings.map((f) => f.checkId);
    const noViewportIds = a11y.pageResults
      .get('https://example.com/no-viewport')
      .findings.map((f) => f.checkId);

    assert.ok(noViewportIds.includes('a11y_missing_viewport'));

    assert.ok(ids.includes('a11y_missing_html_lang'));
    assert.ok(ids.includes('a11y_missing_page_title'));
    assert.ok(ids.includes('a11y_img_missing_alt'));
    assert.ok(ids.includes('a11y_button_missing_name'));
    assert.ok(ids.includes('a11y_link_missing_name'));
    assert.ok(ids.includes('a11y_form_control_missing_label'));
    assert.ok(ids.includes('a11y_empty_heading'));
    assert.ok(ids.includes('a11y_heading_hierarchy_skip'));
    assert.ok(ids.includes('a11y_viewport_zoom_disabled'));
    assert.ok(ids.includes('a11y_table_missing_headers'));
    assert.ok(ids.includes('a11y_iframe_missing_title'));

    const altFinding = findings.find((f) => f.checkId === 'a11y_img_missing_alt');
    assert.equal(altFinding.evidence.missingAltCount, 1);
    assert.equal(altFinding.evidence.decorativeAltCount, 1);
    assert.ok(a11y.manualReviewNotes.some((note) => /color contrast/i.test(note)));
  });

  it('extracts honest HTTP and HTML performance metrics without fabricating Core Web Vitals', () => {
    const crawlResult = {
      pages: [
        {
          url: 'https://example.com/',
          finalUrl: 'https://example.com/',
          ok: true,
          responseTimeMs: 2100,
          contentBytes: 300 * 1024,
          contentEncoding: null,
          bodyText: `
            <html>
              <head>
                <script src="/blocking.js"></script>
                <script src="/deferred.js" defer></script>
                <link rel="stylesheet" href="https://cdn.example.net/site.css">
              </head>
              <body>
                <img src="https://cdn.example.net/photo.jpg" alt="Photo">
                <img src="/sized.jpg" alt="Sized" width="200" height="100">
              </body>
            </html>
          `,
        },
      ],
    };

    const perf = analyzeSitePerformance(crawlResult);
    const pagePerf = perf.pageResults.get('https://example.com/');
    const ids = pagePerf.findings.map((f) => f.checkId);

    assert.ok(ids.includes('perf_slow_response'));
    assert.ok(ids.includes('perf_large_html'));
    assert.ok(ids.includes('perf_render_blocking_scripts'));
    assert.ok(ids.includes('perf_images_missing_dimensions'));
    assert.ok(ids.includes('perf_compression_not_detected'));

    assert.equal(pagePerf.measurements.responseTimeMs, 2100);
    assert.equal(pagePerf.measurements.renderBlockingHeadScripts, 1);
    assert.equal(pagePerf.measurements.externalResourceCount, 2);
    assert.equal(pagePerf.measurements.imagesMissingDimensions, 1);
    assert.equal(pagePerf.measurements.compressionStatus, 'not_detected');
    assert.equal(pagePerf.measurements.lcp, undefined);
    assert.ok(perf.limitations.some((note) => /Core Web Vitals/i.test(note)));
  });

  it('distinguishes enabled compression, identity/uncompressed responses, and not_verifiable states accurately', () => {
    const baseHtml = '<html lang="en"><head><title>OK</title></head><body><h1>Hello</h1></body></html>';
    const crawlResult = {
      pages: [
        {
          url: 'https://compressed-gzip.example.com/',
          ok: true,
          responseTimeMs: 120,
          contentBytes: 1200,
          wireBytes: 420,
          contentEncoding: 'gzip',
          requestAcceptEncoding: 'gzip, deflate, br',
          bodyText: baseHtml,
        },
        {
          url: 'https://compressed-br.example.com/',
          ok: true,
          responseTimeMs: 95,
          contentBytes: 1500,
          wireBytes: 380,
          contentEncoding: 'br',
          requestAcceptEncoding: 'gzip, deflate, br',
          bodyText: baseHtml,
        },
        {
          url: 'https://identity-explicit.example.com/',
          ok: true,
          responseTimeMs: 110,
          contentBytes: 1200,
          wireBytes: 1200,
          contentEncoding: 'identity',
          requestAcceptEncoding: 'gzip, deflate, br',
          bodyText: baseHtml,
        },
        {
          url: 'https://unverified-identity-req.example.com/',
          ok: true,
          responseTimeMs: 110,
          contentBytes: 1200,
          wireBytes: 1200,
          contentEncoding: null,
          requestAcceptEncoding: 'identity',
          bodyText: baseHtml,
        },
        {
          url: 'https://unsupported-encoding.example.com/',
          ok: true,
          responseTimeMs: 110,
          contentBytes: 1200,
          wireBytes: 500,
          contentEncoding: 'zstd',
          requestAcceptEncoding: 'gzip, deflate, br',
          bodyText: baseHtml,
        },
      ],
    };

    const perf = analyzeSitePerformance(crawlResult);

    const gzipPerf = perf.pageResults.get('https://compressed-gzip.example.com/');
    assert.equal(gzipPerf.measurements.compressionEnabled, true);
    assert.equal(gzipPerf.measurements.compressionStatus, 'measured');
    assert.equal(gzipPerf.measurements.compressionHeader, 'gzip');
    assert.equal(gzipPerf.measurements.wireBytes, 420);
    assert.equal(gzipPerf.measurements.htmlSizeBytes, 1200);
    assert.ok(!gzipPerf.findings.some((f) => f.checkId.startsWith('perf_compression_')));

    const brPerf = perf.pageResults.get('https://compressed-br.example.com/');
    assert.equal(brPerf.measurements.compressionEnabled, true);
    assert.equal(brPerf.measurements.compressionStatus, 'measured');
    assert.equal(brPerf.measurements.compressionHeader, 'br');
    assert.ok(!brPerf.findings.some((f) => f.checkId.startsWith('perf_compression_')));

    // Explicit identity response MUST NOT count as compressed!
    const identityPerf = perf.pageResults.get('https://identity-explicit.example.com/');
    assert.equal(identityPerf.measurements.compressionEnabled, false);
    assert.equal(identityPerf.measurements.compressionStatus, 'not_detected');
    assert.equal(identityPerf.measurements.compressionHeader, 'identity');
    assert.ok(identityPerf.findings.some((f) => f.checkId === 'perf_compression_not_detected'));

    // Requests that only advertised identity or returned unsupported zstd must report not_verifiable.
    const unverifiedReqPerf = perf.pageResults.get('https://unverified-identity-req.example.com/');
    assert.equal(unverifiedReqPerf.measurements.compressionEnabled, null);
    assert.equal(unverifiedReqPerf.measurements.compressionStatus, 'not_verifiable');
    assert.ok(unverifiedReqPerf.findings.some((f) => f.checkId === 'perf_compression_not_verifiable'));

    const unsupportedPerf = perf.pageResults.get('https://unsupported-encoding.example.com/');
    assert.equal(unsupportedPerf.measurements.compressionEnabled, null);
    assert.equal(unsupportedPerf.measurements.compressionStatus, 'not_verifiable');
    assert.ok(unsupportedPerf.findings.some((f) => f.checkId === 'perf_compression_not_verifiable'));
  });
});
