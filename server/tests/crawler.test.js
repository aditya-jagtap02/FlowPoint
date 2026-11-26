import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crawlWebsite } from '../services/crawler/crawlerService.js';
import { extractPageLinks } from '../services/crawler/linkExtractor.js';
import { parseRobotsTxt } from '../services/crawler/pageFetcher.js';

const PUBLIC_IPV4 = '93.184.216.34';

const makePublicDns = () => async (hostname) => {
  if (hostname === 'internal.local' || hostname === '127.0.0.1') {
    return [{ address: '127.0.0.1', family: 4 }];
  }
  return [{ address: PUBLIC_IPV4, family: 4 }];
};

const makeRouteTransport = (routes, delayMs = 0) => async ({ parsedUrl }) => {
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const normalized = parsedUrl.normalizedUrl;
  const entry = routes[normalized];
  if (!entry) {
    return {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from('<html><body>Not Found</body></html>'),
    };
  }
  if (typeof entry === 'function') {
    return entry(normalized);
  }
  return {
    status: entry.status ?? 200,
    headers: entry.headers ?? { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(entry.body ?? ''),
  };
};

describe('Phase 4C — Website Crawler & SSRF Integration', () => {
  it('crawls multi-page site via BFS up to maxPages (6) and maxDepth (2) with deduplication', async () => {
    const routes = {
      'https://example.com/robots.txt': {
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: 'User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap.xml\n',
      },
      'https://example.com/sitemap.xml': {
        status: 200,
        headers: { 'content-type': 'application/xml' },
        body: '<urlset><url><loc>https://example.com/pricing</loc></url></urlset>',
      },
      'https://example.com/': {
        body: `<html><body>
          <a href="/about#team">About</a>
          <a href="/about#history">About Duplicate Fragment</a>
          <a href="/features">Features</a>
          <a href="/brochure.pdf">PDF</a>
          <a href="https://external.example.org/partner">External</a>
        </body></html>`,
      },
      'https://example.com/about': {
        body: '<html><body><a href="/contact">Contact</a><a href="/">Home</a></body></html>',
      },
      'https://example.com/features': {
        body: '<html><body><a href="/docs">Docs</a></body></html>',
      },
      'https://example.com/pricing': {
        body: '<html><body><a href="/deep-1">Deep 1</a></body></html>',
      },
      'https://example.com/contact': {
        body: '<html><body><a href="/too-deep">Depth 3</a></body></html>',
      },
      'https://example.com/docs': {
        body: '<html><body><p>Docs</p></body></html>',
      },
      'https://example.com/deep-1': {
        body: '<html><body><p>Extra</p></body></html>',
      },
      'https://example.com/too-deep': {
        body: '<html><body><p>Should not be crawled beyond depth 2</p></body></html>',
      },
    };

    const result = await crawlWebsite(
      'https://example.com',
      { maxPages: 6, maxDepth: 2 },
      { dnsLookup: makePublicDns(), transport: makeRouteTransport(routes) }
    );

    assert.equal(result.pages.length, 6);
    assert.equal(result.crawlStats.pagesSucceeded, 6);
    assert.equal(result.crawlStats.sitemapUrlsDiscovered, 1);

    const crawledUrls = result.pages.map((p) => p.url);
    assert.ok(crawledUrls.includes('https://example.com/'));
    assert.ok(crawledUrls.includes('https://example.com/about'));
    assert.ok(crawledUrls.includes('https://example.com/features'));
    assert.ok(crawledUrls.includes('https://example.com/pricing'));
    assert.ok(!crawledUrls.includes('https://example.com/too-deep'));
    assert.ok(!crawledUrls.includes('https://example.com/brochure.pdf'));
    assert.ok(!crawledUrls.includes('https://external.example.org/partner'));
  });

  it('parses and enforces robots.txt Disallow and Allow rules cleanly', async () => {
    const robots = parseRobotsTxt(`
      User-agent: *
      Disallow: /admin
      Disallow: /private/
      Allow: /private/public-info
    `);

    assert.equal(robots.isAllowed('https://example.com/'), true);
    assert.equal(robots.isAllowed('https://example.com/admin/users'), false);
    assert.equal(robots.isAllowed('https://example.com/private/secret'), false);
    assert.equal(robots.isAllowed('https://example.com/private/public-info'), true);

    const fetched = [];
    const routes = {
      'https://example.com/robots.txt': {
        headers: { 'content-type': 'text/plain' },
        body: 'User-agent: *\nDisallow: /admin\n',
      },
      'https://example.com/sitemap.xml': { status: 404, body: '' },
      'https://example.com/': {
        body: '<html><body><a href="/admin">Admin</a><a href="/public">Public</a></body></html>',
      },
      'https://example.com/public': {
        body: '<html><body><h1>Public</h1></body></html>',
      },
    };

    const result = await crawlWebsite(
      'https://example.com/',
      { maxPages: 6, maxDepth: 2 },
      {
        dnsLookup: makePublicDns(),
        transport: async (opts) => {
          fetched.push(opts.parsedUrl.normalizedUrl);
          return makeRouteTransport(routes)(opts);
        },
      }
    );

    assert.equal(result.crawlStats.robotsDisallowedCount, 1);
    assert.ok(!fetched.includes('https://example.com/admin'));
    assert.ok(fetched.includes('https://example.com/public'));
  });

  it('allows legitimate ~2.5 MB SSR HTML pages while rejecting redirects to SSRF destinations, >5 MB HTML overflow, and non-HTML resources', async () => {
    const largeWixStyleHtml = `<html><head><title>Large SSR Page</title></head><body><a href="/redirect-evil">Evil</a><a href="/file">Binary</a><a href="/huge">Huge</a><a href="/ok">OK</a><div>${'x'.repeat(2_550_000)}</div></body></html>`;
    const oversizedHtml = `<html><body>${'x'.repeat(5 * 1024 * 1024 + 128)}</body></html>`;
    const routes = {
      'https://example.com/robots.txt': { status: 500, body: 'Server Error' },
      'https://example.com/sitemap.xml': { status: 404, body: '' },
      'https://example.com/': {
        body: largeWixStyleHtml,
      },
      'https://example.com/redirect-evil': {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        body: '',
      },
      'https://example.com/file': {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
        body: '%PDF-1.4',
      },
      'https://example.com/huge': {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: oversizedHtml,
      },
      'https://example.com/ok': {
        body: '<html><body><p>Safe HTML</p></body></html>',
      },
    };

    const result = await crawlWebsite(
      'https://example.com/',
      { maxPages: 6, maxDepth: 2 },
      { dnsLookup: makePublicDns(), transport: makeRouteTransport(routes) }
    );

    const evilPage = result.pages.find((p) => p.url === 'https://example.com/redirect-evil');
    const binaryPage = result.pages.find((p) => p.url === 'https://example.com/file');
    const hugePage = result.pages.find((p) => p.url === 'https://example.com/huge');
    const okPage = result.pages.find((p) => p.url === 'https://example.com/ok');

    assert.equal(result.crawlStats.robotsTxtStatus, 'http_error');
    assert.equal(evilPage.ok, false);
    assert.match(evilPage.error.code, /^SSRF_/);
    assert.equal(binaryPage.ok, false);
    assert.equal(binaryPage.error.code, 'NON_HTML_CONTENT');
    assert.equal(hugePage.ok, false);
    assert.equal(hugePage.error.code, 'SSRF_RESPONSE_TOO_LARGE');
    assert.equal(okPage.ok, true);
    assert.equal(result.crawlStats.pagesSucceeded, 2);
  });

  it('handles overall crawl timeout gracefully without leaving partial failures unhandled', async () => {
    const routes = {
      'https://example.com/robots.txt': { status: 404, body: '' },
      'https://example.com/sitemap.xml': { status: 404, body: '' },
      'https://example.com/': {
        body: '<html><body><a href="/slow">Slow</a></body></html>',
      },
      'https://example.com/slow': {
        body: '<html><body>Slow page</body></html>',
      },
    };

    const result = await crawlWebsite(
      'https://example.com/',
      { maxPages: 6, maxDepth: 2, overallTimeoutMs: 220, perRequestTimeoutMs: 120 },
      { dnsLookup: makePublicDns(), transport: makeRouteTransport(routes, 80) }
    );

    assert.ok(result.crawlStats.durationMs <= 1000);
  });

  it('extracts and separates same-origin links, external links, and filters binary/unsafe links', () => {
    const html = `
      <a href="/pricing#top">Pricing</a>
      <a href="/asset.zip">Archive</a>
      <a href="https://partner.example.org/docs">Partner</a>
      <a href="http://127.0.0.1/admin">Localhost</a>
      <a href="mailto:test@example.com">Email</a>
    `;

    const extracted = extractPageLinks(html, 'https://example.com/', 'https://example.com');
    assert.deepEqual(extracted.sameOriginHtmlLinks, ['https://example.com/pricing']);
    assert.deepEqual(extracted.externalLinks, ['https://partner.example.org/docs']);
    assert.equal(extracted.unsafeLinksSkipped.length, 1);
  });
});
