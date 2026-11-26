import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  classifyAndValidateIp,
  createPinnedLookup,
  createSafeAgents,
  parseAndNormalizeUrl,
  resolveAndPinHost,
  safeHttpRequest,
  SsrfError,
} from '../services/security/ssrfGuard.js';

const PUBLIC_IPV4 = '93.184.216.34';
const PUBLIC_IPV6 = '2606:2800:220:1:248:1893:25c8:1946';

const makeDns = (mapping) => async (hostname) => {
  const entry = mapping[hostname];
  if (!entry) {
    const err = new Error(`ENOTFOUND ${hostname}`);
    err.code = 'ENOTFOUND';
    throw err;
  }
  return entry;
};

describe('Phase 4A — SSRF Guard & Safe HTTP Request Helper', () => {
  it('parses and normalizes valid http and https URLs while preserving meaningful paths and queries', () => {
    const httpParsed = parseAndNormalizeUrl('HTTP://Example.COM:80/');
    assert.equal(httpParsed.normalizedUrl, 'http://example.com/');
    assert.equal(httpParsed.protocol, 'http:');
    assert.equal(httpParsed.hostname, 'example.com');
    assert.equal(httpParsed.port, 80);

    const httpsParsed = parseAndNormalizeUrl('https://SUB.Example.com:443/pricing/?plan=pro#hero');
    assert.equal(httpsParsed.normalizedUrl, 'https://sub.example.com/pricing?plan=pro');
    assert.equal(httpsParsed.port, 443);

    const pathA = parseAndNormalizeUrl('https://example.com/blog');
    const pathB = parseAndNormalizeUrl('https://example.com/docs');
    assert.notEqual(pathA.normalizedUrl, pathB.normalizedUrl);

    const queryA = parseAndNormalizeUrl('https://example.com/search?q=seo');
    const queryB = parseAndNormalizeUrl('https://example.com/search?q=a11y');
    assert.notEqual(queryA.normalizedUrl, queryB.normalizedUrl);

    const rootA = parseAndNormalizeUrl('https://example.com');
    const rootB = parseAndNormalizeUrl('https://example.com/');
    assert.equal(rootA.normalizedUrl, rootB.normalizedUrl);
  });

  it('rejects unsupported protocols such as file://, ftp://, javascript:, and gopher://', () => {
    for (const badUrl of [
      'file:///etc/passwd',
      'ftp://files.example.com/archive.zip',
      'gopher://example.com:70/1',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'not-a-url',
      '',
    ]) {
      assert.throws(() => parseAndNormalizeUrl(badUrl), SsrfError);
    }
  });

  it('rejects localhost, localhost subdomains, and trailing-dot localhost variants', () => {
    for (const hostUrl of [
      'http://localhost/',
      'http://localhost./',
      'https://api.localhost/health',
      'http://localhost.localdomain/',
      'http://ip6-localhost/',
    ]) {
      assert.throws(() => parseAndNormalizeUrl(hostUrl), SsrfError);
    }
  });

  it('rejects loopback IPv4/IPv6, RFC1918, link-local, metadata, CGNAT, and reserved IP ranges', () => {
    const blockedIps = [
      'http://127.0.0.1/',
      'http://127.0.1.1/',
      'http://0.0.0.0/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://[::1]/',
      'http://[::]/',
      'http://10.0.0.1/',
      'http://10.255.255.254/',
      'http://172.16.0.1/',
      'http://172.31.255.254/',
      'http://192.168.0.1/',
      'http://192.168.1.250/',
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.1.1/',
      'http://100.64.0.1/',
      'http://100.127.255.254/',
      'http://[fc00::1]/',
      'http://[fd12:3456:789a::1]/',
      'http://[fe80::1]/',
      'http://[ff02::1]/',
      'http://[2001:db8::1]/',
    ];

    for (const url of blockedIps) {
      assert.throws(() => parseAndNormalizeUrl(url), SsrfError, `Expected rejection for ${url}`);
    }

    assert.throws(() => classifyAndValidateIp('fe80::1%eth0'), SsrfError);
  });

  it('rejects IPv4-mapped IPv6 addresses pointing to blocked IPv4 ranges while allowing public ones', () => {
    for (const mappedBlocked of [
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:10.0.0.5]/',
      'http://[::ffff:192.168.1.1]/',
      'http://[::ffff:100.64.0.1]/',
    ]) {
      assert.throws(() => parseAndNormalizeUrl(mappedBlocked), SsrfError);
    }

    const mappedPublic = classifyAndValidateIp(`::ffff:${PUBLIC_IPV4}`);
    assert.equal(mappedPublic.ip, PUBLIC_IPV4);
    assert.equal(mappedPublic.family, 4);
  });

  it('rejects internal hostnames, unsafe ports, and embedded credentials', () => {
    for (const badTarget of [
      'http://redis/',
      'http://metadata/',
      'http://internal-service.local/',
      'http://db.internal/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'https://example.com:8443/',
      'http://example.com:3000/',
      'http://example.com:22/',
      'http://example.com:6379/',
      'http://example.com:443/',
      'https://example.com:80/',
      'http://user:secret@example.com/',
      'https://token@example.com/',
    ]) {
      assert.throws(() => parseAndNormalizeUrl(badTarget), SsrfError, `Expected rejection for ${badTarget}`);
    }
  });

  it('rejects DNS resolving to a private address or a mixture of public and private addresses', async () => {
    await assert.rejects(
      () =>
        resolveAndPinHost('private.example.com', {
          dnsLookup: makeDns({
            'private.example.com': [{ address: '10.10.0.5', family: 4 }],
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );

    await assert.rejects(
      () =>
        resolveAndPinHost('mixed.example.com', {
          dnsLookup: makeDns({
            'mixed.example.com': [
              { address: PUBLIC_IPV4, family: 4 },
              { address: '192.168.1.50', family: 4 },
            ],
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );

    const validResult = await resolveAndPinHost('public.example.com', {
      dnsLookup: makeDns({
        'public.example.com': [
          { address: PUBLIC_IPV6, family: 6 },
          { address: PUBLIC_IPV4, family: 4 },
        ],
      }),
    });
    assert.equal(validResult.pinned.ip, PUBLIC_IPV4);
    assert.equal(validResult.validatedAddresses.length, 2);
  });

  it('pins the validated IP in custom lookup without a second DNS call (DNS rebinding defense)', async () => {
    let dnsCalls = 0;
    const rebindingDns = async () => {
      dnsCalls += 1;
      if (dnsCalls === 1) {
        return [{ address: PUBLIC_IPV4, family: 4 }];
      }
      // Subsequent unguarded DNS resolution would return loopback!
      return [{ address: '127.0.0.1', family: 4 }];
    };

    const parsed = parseAndNormalizeUrl('https://rebinding.example.com/check');
    const pinnedResolution = await resolveAndPinHost(parsed.hostname, { dnsLookup: rebindingDns });
    const { httpAgent, httpsAgent } = createSafeAgents(parsed, pinnedResolution);

    assert.equal(httpsAgent.options.servername, 'rebinding.example.com');

    // Simulate Node net.Socket invoking lookup with both single and { all: true } signatures.
    const singleResult = await new Promise((resolve, reject) => {
      let invocations = 0;
      httpAgent.options.lookup('rebinding.example.com', {}, (err, address, family) => {
        invocations += 1;
        if (err) return reject(err);
        return resolve({ address, family, invocations });
      });
    });
    assert.equal(singleResult.address, PUBLIC_IPV4);
    assert.equal(singleResult.family, 4);
    assert.equal(singleResult.invocations, 1);

    const allResult = await new Promise((resolve, reject) => {
      httpAgent.options.lookup('rebinding.example.com', { all: true }, (err, list) => {
        if (err) return reject(err);
        return resolve(list);
      });
    });
    assert.deepEqual(allResult, [{ address: PUBLIC_IPV4, family: 4 }]);
    assert.equal(dnsCalls, 1, 'Custom lookup must never invoke DNS a second time');

    // Requesting unavailable IPv6 family or mismatched hostname must fail closed.
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          httpAgent.options.lookup('rebinding.example.com', { family: 6 }, (err, addr) =>
            err ? reject(err) : resolve(addr)
          );
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_DNS_FAMILY_MISMATCH'
    );

    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          httpAgent.options.lookup('other.example.com', {}, (err, addr) =>
            err ? reject(err) : resolve(addr)
          );
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_DNS_MISMATCH'
    );

    httpAgent.destroy();
    httpsAgent.destroy();
  });

  it('verifies actual Node http.Agent socket creation passes the pinned validated address', async () => {
    const lookupFn = createPinnedLookup('pinned-socket.example.com', {
      pinned: { ip: PUBLIC_IPV4, family: 4 },
      validatedAddresses: [{ ip: PUBLIC_IPV4, family: 4 }],
    });
    const directSingle = await new Promise((resolve, reject) => {
      lookupFn('pinned-socket.example.com', { family: 4 }, (err, ip, family) =>
        err ? reject(err) : resolve({ ip, family })
      );
    });
    assert.deepEqual(directSingle, { ip: PUBLIC_IPV4, family: 4 });

    const observedLookups = [];
    const transportSocketCheck = ({ agents, parsedUrl }) =>
      new Promise((resolve) => {
        const originalCreateConnection = agents.httpAgent.createConnection;
        agents.httpAgent.createConnection = (options) => {
          const fakeSocket = new PassThrough();
          fakeSocket.setTimeout = () => {};
          fakeSocket.setNoDelay = () => {};
          fakeSocket.setKeepAlive = () => {};
          fakeSocket.destroy = () => {};
          options.lookup(parsedUrl.hostname, { all: true }, (err, addresses) => {
            observedLookups.push({ err, addresses, hostHeader: options.host });
            resolve({
              status: 200,
              headers: { 'content-type': 'text/html' },
              body: Buffer.from('<html><body>Pinned OK</body></html>'),
              contentBytes: 35,
            });
          });
          return fakeSocket;
        };

        // Trigger createConnection directly using http.Agent API.
        const req = http.request({
          hostname: parsedUrl.hostname,
          port: parsedUrl.port,
          path: '/',
          agent: agents.httpAgent,
        });
        req.on('error', () => {});
        req.abort();
        agents.httpAgent.createConnection = originalCreateConnection;
      });

    const res = await safeHttpRequest('http://pinned-socket.example.com/health', {
      dnsLookup: makeDns({
        'pinned-socket.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      }),
      transport: transportSocketCheck,
    });

    assert.equal(res.status, 200);
    assert.equal(res.pinnedAddress, PUBLIC_IPV4);
    assert.equal(observedLookups.length, 1);
    assert.equal(observedLookups[0].err, null);
    assert.deepEqual(observedLookups[0].addresses, [{ address: PUBLIC_IPV4, family: 4 }]);
  });

  it('rejects redirects to localhost, private IPs, redirect loops, and >5 redirect hops', async () => {
    const publicDns = makeDns({
      'start.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop1.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop2.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop3.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop4.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop5.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
      'hop6.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
    });

    // 1. Redirect to localhost.
    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: publicDns,
          transport: async () => ({
            status: 302,
            headers: { location: 'http://localhost:80/admin' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_HOST'
    );

    // 2. Redirect to metadata endpoint and private IP.
    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: publicDns,
          transport: async () => ({
            status: 301,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError
    );

    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: publicDns,
          transport: async () => ({
            status: 301,
            headers: { location: 'http://10.0.0.1/internal' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );

    // 3. Redirect loop (start -> hop1 -> start).
    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: publicDns,
          transport: async ({ parsedUrl }) => ({
            status: 302,
            headers: {
              location:
                parsedUrl.hostname === 'start.example.com'
                  ? 'https://hop1.example.com/'
                  : 'https://start.example.com/',
            },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_REDIRECT_LOOP'
    );

    // 4. DNS rebinding across a redirect hop.
    let hopCount = 0;
    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: async (host) => {
            hopCount += 1;
            if (host === 'start.example.com' && hopCount === 1) {
              return [{ address: PUBLIC_IPV4, family: 4 }];
            }
            return [{ address: '10.0.0.1', family: 4 }];
          },
          transport: async () => ({
            status: 302,
            headers: { location: 'https://hop1.example.com/next' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );

    // 5. Exactly 5 redirects succeeds; >5 redirects fails.
    const chainMap = {
      'start.example.com': 'https://hop1.example.com/',
      'hop1.example.com': 'https://hop2.example.com/',
      'hop2.example.com': 'https://hop3.example.com/',
      'hop3.example.com': 'https://hop4.example.com/',
      'hop4.example.com': 'https://hop5.example.com/',
    };

    const fiveHopsRes = await safeHttpRequest('https://start.example.com/', {
      dnsLookup: publicDns,
      transport: async ({ parsedUrl }) => {
        const next = chainMap[parsedUrl.hostname];
        if (next) {
          return { status: 302, headers: { location: next }, body: Buffer.alloc(0) };
        }
        return { status: 200, headers: {}, body: Buffer.from('Done') };
      },
    });
    assert.equal(fiveHopsRes.status, 200);
    assert.equal(fiveHopsRes.redirectCount, 5);
    assert.equal(fiveHopsRes.finalUrl, 'https://hop5.example.com/');

    const sixHopMap = { ...chainMap, 'hop5.example.com': 'https://hop6.example.com/' };
    await assert.rejects(
      () =>
        safeHttpRequest('https://start.example.com/', {
          dnsLookup: publicDns,
          transport: async ({ parsedUrl }) => ({
            status: 302,
            headers: { location: sixHopMap[parsedUrl.hostname] || 'https://hop6.example.com/' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_TOO_MANY_REDIRECTS'
    );
  });

  it('enforces response size limits safely', async () => {
    await assert.rejects(
      () =>
        safeHttpRequest('https://public.example.com/', {
          maxResponseBytes: 64,
          dnsLookup: makeDns({ 'public.example.com': [{ address: PUBLIC_IPV4, family: 4 }] }),
          transport: async () => ({
            status: 200,
            headers: {},
            body: Buffer.alloc(128, 'a'),
            contentBytes: 128,
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
    );
  });

  it('validates RFC6052 Well-Known Prefix (64:ff9b::/96) by unwrapping embedded IPv4 and blocking unsafe/unsupported ranges', async () => {
    // 1. Public IPv4 embedded in RFC6052 Well-Known Prefix (including 172.66.3.8 near RFC1918 boundary).
    const rfc6052CloudflareA = classifyAndValidateIp('64:ff9b::ac42:308');
    assert.equal(rfc6052CloudflareA.family, 6);
    assert.equal(rfc6052CloudflareA.range, 'rfc6052');
    assert.equal(rfc6052CloudflareA.embeddedIpv4, '172.66.3.8');

    const rfc6052CloudflareB = classifyAndValidateIp('64:ff9b::a29f:8f0c');
    assert.equal(rfc6052CloudflareB.family, 6);
    assert.equal(rfc6052CloudflareB.embeddedIpv4, '162.159.143.12');

    const rfc6052Dotted = classifyAndValidateIp(`[64:ff9b::${PUBLIC_IPV4}]`);
    assert.equal(rfc6052Dotted.family, 6);
    assert.equal(rfc6052Dotted.embeddedIpv4, PUBLIC_IPV4);

    // 2. Private, loopback, link-local/metadata, CGNAT, unspecified, multicast, reserved embedded IPv4s must fail.
    for (const blockedNat64 of [
      '64:ff9b::10.0.0.1',
      '64:ff9b::0a00:0001',
      '64:ff9b::172.16.0.1',
      '64:ff9b::192.168.1.1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::7f00:1',
      '64:ff9b::169.254.169.254',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b::100.64.0.1',
      '64:ff9b::0.0.0.0',
      '64:ff9b::224.0.0.1',
      '64:ff9b::240.0.0.1',
      'http://[64:ff9b::169.254.169.254]/latest/meta-data/',
    ]) {
      const checkFn = blockedNat64.startsWith('http')
        ? () => parseAndNormalizeUrl(blockedNat64)
        : () => classifyAndValidateIp(blockedNat64);
      assert.throws(
        checkFn,
        (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP',
        `Expected RFC6052 rejection for ${blockedNat64}`
      );
    }

    // 3. Unsupported local-use / non-/96 / transition prefixes remain blocked.
    for (const unsupported of [
      '64:ff9b:1::93.184.216.34', // RFC 8215 local-use NAT64 prefix
      '64:ff9b:1::127.0.0.1',
      '64:ff9b:0:1::93.184.216.34', // Outside 64:ff9b::/96 (non-zero middle hextet)
      '2001:0:5db8:d822::1', // Teredo
      '2002:5db8:d822::1', // 6to4
    ]) {
      assert.throws(
        () => classifyAndValidateIp(unsupported),
        SsrfError,
        `Expected unsupported prefix rejection for ${unsupported}`
      );
    }

    // 4. Dual-stack DNS64/NAT64 resolution succeeds when all records resolve to public IPs and pins IPv4 first.
    const dualStackPinned = await resolveAndPinHost('nat64-dual.example.com', {
      dnsLookup: makeDns({
        'nat64-dual.example.com': [
          { address: '64:ff9b::ac42:308', family: 6 },
          { address: '64:ff9b::a29f:8f0c', family: 6 },
          { address: '162.159.143.12', family: 4 },
          { address: '172.66.3.8', family: 4 },
        ],
      }),
    });
    assert.equal(dualStackPinned.pinned.ip, '162.159.143.12');
    assert.equal(dualStackPinned.pinned.family, 4);
    assert.equal(dualStackPinned.validatedAddresses.length, 4);

    // 5. NAT64-only resolution preserves family 6 pinned socket lookup and TLS SNI.
    const parsedNat64Only = parseAndNormalizeUrl('https://nat64-only.example.com/');
    const nat64OnlyPinned = await resolveAndPinHost(parsedNat64Only.hostname, {
      dnsLookup: makeDns({
        'nat64-only.example.com': [{ address: '64:ff9b::5db8:d822', family: 6 }],
      }),
    });
    assert.equal(nat64OnlyPinned.pinned.family, 6);
    assert.equal(nat64OnlyPinned.pinned.ip, '64:ff9b::5db8:d822');

    const { httpsAgent } = createSafeAgents(parsedNat64Only, nat64OnlyPinned);
    assert.equal(httpsAgent.options.servername, 'nat64-only.example.com');
    const pinnedV6Lookup = await new Promise((resolve, reject) => {
      httpsAgent.options.lookup('nat64-only.example.com', {}, (err, address, family) =>
        err ? reject(err) : resolve({ address, family })
      );
    });
    assert.deepEqual(pinnedV6Lookup, { address: '64:ff9b::5db8:d822', family: 6 });
    httpsAgent.destroy();

    // 6. Mixed safe + unsafe RFC6052 DNS records must reject the host.
    await assert.rejects(
      () =>
        resolveAndPinHost('nat64-mixed.example.com', {
          dnsLookup: makeDns({
            'nat64-mixed.example.com': [
              { address: '162.159.143.12', family: 4 },
              { address: '64:ff9b::ac42:308', family: 6 },
              { address: '64:ff9b::10.0.0.1', family: 6 },
            ],
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );

    // 7. Redirect to an RFC6052-embedded loopback/metadata IP literal must fail.
    await assert.rejects(
      () =>
        safeHttpRequest('https://nat64-dual.example.com/', {
          dnsLookup: makeDns({
            'nat64-dual.example.com': [{ address: '64:ff9b::ac42:308', family: 6 }],
          }),
          transport: async () => ({
            status: 302,
            headers: { location: 'http://[64:ff9b::127.0.0.1]/admin' },
            body: Buffer.alloc(0),
          }),
        }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );
  });

  it('enforces streamed wire limits, missing/misleading Content-Length, chunked streams, redirect size bounds, and gzip decompression limits', async () => {
    const htmlUnderLimit = `<html><body>${'a'.repeat(512)}</body></html>`;
    const gzipValid = zlib.gzipSync(Buffer.from(htmlUnderLimit));
    const gzipBomb = zlib.gzipSync(Buffer.alloc(64 * 1024, 'b')); // Compresses well under 2 KB wire size, expands to 64 KB!

    const server = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlUnderLimit);
        return;
      }
      if (req.url === '/chunked-missing-length') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.write('<html><body>');
        res.write('chunk-one-');
        res.write('chunk-two-'.repeat(40));
        res.end('</body></html>');
        return;
      }
      if (req.url === '/lying-small-length') {
        // Sends raw chunked/unframed oversized stream while lying about Content-Length is ignored for safety;
        // omit Content-Length from headers or write oversized chunks exceeding maxResponseBytes cleanly.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        for (let i = 0; i < 10; i += 1) {
          res.write('x'.repeat(256));
        }
        res.end();
        return;
      }
      if (req.url === '/declared-oversized') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '50000' });
        res.end('ok');
        return;
      }
      if (req.url === '/redirect-to-oversized') {
        res.writeHead(302, { Location: 'http://stream-test.example.com/chunked-oversized' });
        res.end();
        return;
      }
      if (req.url === '/chunked-oversized') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        for (let i = 0; i < 20; i += 1) {
          res.write('y'.repeat(256));
        }
        res.end();
        return;
      }
      if (req.url === '/gzip-ok') {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gzipValid.length),
        });
        res.end(gzipValid);
        return;
      }
      if (req.url === '/gzip-bomb') {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gzipBomb.length),
        });
        res.end(gzipBomb);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    // Test-only agent factory routing sockets to our ephemeral local fixture while preserving SSRF DNS validation above.
    const localFixtureAgents = () => {
      const httpAgent = new http.Agent({ keepAlive: false });
      httpAgent.createConnection = (_opts, cb) => net.connect(port, '127.0.0.1', cb);
      return { httpAgent, httpsAgent: null };
    };

    const dnsFixture = makeDns({
      'stream-test.example.com': [{ address: PUBLIC_IPV4, family: 4 }],
    });

    try {
      // 1. Normal chunked response with missing Content-Length under limit succeeds.
      const okChunked = await safeHttpRequest('http://stream-test.example.com/chunked-missing-length', {
        maxResponseBytes: 4096,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(okChunked.status, 200);
      assert.ok(okChunked.contentBytes > 0 && okChunked.contentBytes <= 4096);

      // 2. Chunked stream with missing Content-Length exceeding maxResponseBytes aborts cleanly.
      await assert.rejects(
        () =>
          safeHttpRequest('http://stream-test.example.com/lying-small-length', {
            maxResponseBytes: 1024,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // 3. Declared Content-Length exceeding limit aborts immediately before buffering.
      await assert.rejects(
        () =>
          safeHttpRequest('http://stream-test.example.com/declared-oversized', {
            maxResponseBytes: 2048,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // 4. Redirect to an oversized chunked response preserves maxResponseBytes across hops.
      await assert.rejects(
        () =>
          safeHttpRequest('http://stream-test.example.com/redirect-to-oversized', {
            maxResponseBytes: 2048,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // 5. Transport mismatching small Content-Length (lying header) is caught by wire chunk/buffer enforcement.
      await assert.rejects(
        () =>
          safeHttpRequest('http://stream-test.example.com/ok', {
            maxResponseBytes: 128,
            dnsLookup: dnsFixture,
            transport: async () => ({
              status: 200,
              headers: { 'content-type': 'text/html', 'content-length': '16' },
              body: Buffer.alloc(512, 'z'),
            }),
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // 6. Compressed gzip response within maxDecompressedBytes decodes cleanly.
      const gzipOkRes = await safeHttpRequest('http://stream-test.example.com/gzip-ok', {
        maxResponseBytes: 2048,
        maxDecompressedBytes: 4096,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(gzipOkRes.status, 200);
      assert.equal(gzipOkRes.body.toString('utf8'), htmlUnderLimit);
      assert.equal(gzipOkRes.contentBytes, Buffer.byteLength(htmlUnderLimit));
      assert.equal(gzipOkRes.wireBytes, gzipValid.length);

      // 7. Gzip bomb under wire limit (gzipBomb.length < 2 KB) but exceeding maxDecompressedBytes rejects safely.
      assert.ok(gzipBomb.length < 2048);
      await assert.rejects(
        () =>
          safeHttpRequest('http://stream-test.example.com/gzip-bomb', {
            maxResponseBytes: 2048,
            maxDecompressedBytes: 8192,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('advertises gzip/deflate/br, handles br/gzip/identity/unsupported/malformed encodings, and enforces separate streaming limits', async () => {
    const { fetchHtmlPage } = await import('../services/crawler/pageFetcher.js');
    const htmlPayload = `<!doctype html><html lang="en"><head><title>Compression OK</title></head><body><p>${'Hello compression! '.repeat(60)}</p></body></html>`;
    const htmlBuffer = Buffer.from(htmlPayload, 'utf8');
    const gzipPayload = zlib.gzipSync(htmlBuffer);
    const brotliPayload = zlib.brotliCompressSync(htmlBuffer);
    const deflatePayload = zlib.deflateSync(htmlBuffer);
    const brotliBomb = zlib.brotliCompressSync(Buffer.alloc(128 * 1024, 'a'));
    const recordedAcceptEncodings = [];

    const server = http.createServer((req, res) => {
      recordedAcceptEncodings.push({ url: req.url, acceptEncoding: req.headers['accept-encoding'] });

      if (req.url === '/gzip') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip' });
        res.end(gzipPayload);
        return;
      }
      if (req.url === '/br') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'br' });
        res.end(brotliPayload);
        return;
      }
      if (req.url === '/deflate') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'deflate' });
        res.end(deflatePayload);
        return;
      }
      if (req.url === '/identity') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'identity' });
        res.end(htmlBuffer);
        return;
      }
      if (req.url === '/uncompressed') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlBuffer);
        return;
      }
      if (req.url === '/unsupported-zstd') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'zstd' });
        res.end(Buffer.from('fake-zstd-binary-bytes'));
        return;
      }
      if (req.url === '/malformed-gzip') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
        res.end(Buffer.from('not-valid-gzip-stream-data'));
        return;
      }
      if (req.url === '/compressed-wire-overflow') {
        const incompressibleGzip = zlib.gzipSync(
          Buffer.from(`<html><body>${crypto.randomBytes(2048).toString('base64')}</body></html>`)
        );
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
        res.end(incompressibleGzip);
        return;
      }
      if (req.url === '/br-bomb') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'br' });
        res.end(brotliBomb);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const localFixtureAgents = () => {
      const httpAgent = new http.Agent({ keepAlive: false });
      httpAgent.createConnection = (_opts, cb) => net.connect(port, '127.0.0.1', cb);
      return { httpAgent, httpsAgent: null };
    };
    const dnsFixture = makeDns({ 'codec.example.com': [{ address: PUBLIC_IPV4, family: 4 }] });

    try {
      // 1. Gzip fetch via fetchHtmlPage advertises gzip, deflate, br and tracks wireBytes vs decoded contentBytes.
      const gzipPage = await fetchHtmlPage('http://codec.example.com/gzip', {
        dnsLookup: dnsFixture,
        agentFactory: undefined,
        requestFn: (targetUrl, opts) =>
          safeHttpRequest(targetUrl, { ...opts, agentFactory: localFixtureAgents }),
      });
      assert.equal(gzipPage.ok, true);
      assert.equal(gzipPage.contentEncoding, 'gzip');
      assert.equal(gzipPage.bodyText, htmlPayload);
      assert.equal(gzipPage.wireBytes, gzipPayload.length);
      assert.equal(gzipPage.contentBytes, htmlBuffer.length);
      assert.ok(gzipPage.wireBytes < gzipPage.contentBytes);
      assert.equal(gzipPage.requestAcceptEncoding, 'gzip, deflate, br');
      assert.equal(recordedAcceptEncodings[0].acceptEncoding, 'gzip, deflate, br');

      // 2. Brotli fetch decodes cleanly.
      const brRes = await safeHttpRequest('http://codec.example.com/br', {
        maxResponseBytes: 4096,
        maxDecompressedBytes: 8192,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(brRes.contentEncoding, 'br');
      assert.equal(brRes.body.toString('utf8'), htmlPayload);
      assert.equal(brRes.wireBytes, brotliPayload.length);
      assert.equal(brRes.contentBytes, htmlBuffer.length);

      // 3. Deflate decodes cleanly.
      const defRes = await safeHttpRequest('http://codec.example.com/deflate', {
        maxResponseBytes: 4096,
        maxDecompressedBytes: 8192,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(defRes.contentEncoding, 'deflate');
      assert.equal(defRes.body.toString('utf8'), htmlPayload);

      // 4. Server ignores Accept-Encoding and returns identity / omitted header.
      const idRes = await safeHttpRequest('http://codec.example.com/identity', {
        maxResponseBytes: 4096,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(idRes.contentEncoding, 'identity');
      assert.equal(idRes.body.toString('utf8'), htmlPayload);

      const plainRes = await safeHttpRequest('http://codec.example.com/uncompressed', {
        maxResponseBytes: 4096,
        dnsLookup: dnsFixture,
        agentFactory: localFixtureAgents,
      });
      assert.equal(plainRes.contentEncoding, null);
      assert.equal(plainRes.body.toString('utf8'), htmlPayload);

      // 5. Unsupported Content-Encoding fails safely without passing corrupted text downstream.
      await assert.rejects(
        () =>
          safeHttpRequest('http://codec.example.com/unsupported-zstd', {
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_UNSUPPORTED_ENCODING'
      );

      const zstdPage = await fetchHtmlPage('http://codec.example.com/unsupported-zstd', {
        dnsLookup: dnsFixture,
        requestFn: (targetUrl, opts) =>
          safeHttpRequest(targetUrl, { ...opts, agentFactory: localFixtureAgents }),
      });
      assert.equal(zstdPage.ok, false);
      assert.equal(zstdPage.error.code, 'SSRF_UNSUPPORTED_ENCODING');

      // 6. Malformed gzip stream fails safely.
      await assert.rejects(
        () =>
          safeHttpRequest('http://codec.example.com/malformed-gzip', {
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_DECOMPRESSION_FAILED'
      );

      // 7. Compressed response exceeding wire limit aborts safely.
      await assert.rejects(
        () =>
          safeHttpRequest('http://codec.example.com/compressed-wire-overflow', {
            maxResponseBytes: 512,
            maxDecompressedBytes: 16384,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // 8. Brotli bomb under wire limit but exceeding decompressed limit aborts safely.
      assert.ok(brotliBomb.length < 1024);
      await assert.rejects(
        () =>
          safeHttpRequest('http://codec.example.com/br-bomb', {
            maxResponseBytes: 1024,
            maxDecompressedBytes: 8192,
            dnsLookup: dnsFixture,
            agentFactory: localFixtureAgents,
          }),
        (err) => err instanceof SsrfError && err.code === 'SSRF_RESPONSE_TOO_LARGE'
      );

      // Assert every request sent Expect-Encoding / Accept-Encoding advertising gzip, deflate, br.
      for (const reqLog of recordedAcceptEncodings) {
        assert.equal(reqLog.acceptEncoding, 'gzip, deflate, br');
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
