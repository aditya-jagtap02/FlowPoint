import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { AppError } from '../../utils/AppError.js';
import { sanitizeSensitiveText } from '../../utils/sanitizeError.js';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SUPPORTED_CONTENT_ENCODINGS = new Set(['gzip', 'x-gzip', 'deflate', 'br']);
export const DEFAULT_ACCEPT_ENCODING = 'gzip, deflate, br';

const hasControlCharacters = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.azure.internal',
  '169.254.169.254',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.corp',
  '.lan',
  '.home',
  '.intranet',
];

const BLOCKED_IPV4_CIDRS = [
  ipaddr.parseCIDR('0.0.0.0/8'),
  ipaddr.parseCIDR('10.0.0.0/8'),
  ipaddr.parseCIDR('100.64.0.0/10'),
  ipaddr.parseCIDR('127.0.0.0/8'),
  ipaddr.parseCIDR('169.254.0.0/16'),
  ipaddr.parseCIDR('172.16.0.0/12'),
  ipaddr.parseCIDR('192.0.0.0/24'),
  ipaddr.parseCIDR('192.0.2.0/24'),
  ipaddr.parseCIDR('192.168.0.0/16'),
  ipaddr.parseCIDR('198.18.0.0/15'),
  ipaddr.parseCIDR('198.51.100.0/24'),
  ipaddr.parseCIDR('203.0.113.0/24'),
  ipaddr.parseCIDR('224.0.0.0/4'),
  ipaddr.parseCIDR('240.0.0.0/4'),
];

const RFC6052_WELL_KNOWN_CIDR = ipaddr.parseCIDR('64:ff9b::/96');

const BLOCKED_IPV6_CIDRS = [
  ipaddr.parseCIDR('::/128'),
  ipaddr.parseCIDR('::1/128'),
  // Block non-/96 subnets under 64:ff9b::/32 (including RFC 8215 64:ff9b:1::/48); 64:ff9b::/96 is unwrapped below.
  ipaddr.parseCIDR('64:ff9b::/32'),
  ipaddr.parseCIDR('100::/64'),
  ipaddr.parseCIDR('2001:10::/28'),
  ipaddr.parseCIDR('2001:db8::/32'),
  ipaddr.parseCIDR('fc00::/7'),
  ipaddr.parseCIDR('fe80::/10'),
  ipaddr.parseCIDR('ff00::/8'),
];

export class SsrfError extends AppError {
  constructor(message, code = 'SSRF_BLOCKED', statusCode = 400) {
    super(message, statusCode);
    this.name = 'SsrfError';
    this.code = code;
  }
}

const stripBrackets = (host) =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

export const normalizeHostname = (rawHostname) => {
  if (!rawHostname || typeof rawHostname !== 'string') {
    return '';
  }
  return stripBrackets(rawHostname.trim().toLowerCase()).replace(/\.+$/, '');
};

const assertSafeIpv4Address = (ipv4Addr, contextLabel = null) => {
  const ipv4Range = ipv4Addr.range();
  if (ipv4Range !== 'unicast') {
    throw new SsrfError(
      contextLabel
        ? `Destination ${contextLabel} address embeds blocked "${ipv4Range}" IPv4 range`
        : `Destination IP belongs to blocked "${ipv4Range}" address range`,
      'SSRF_BLOCKED_IP'
    );
  }

  const blocked = BLOCKED_IPV4_CIDRS.some((cidr) => ipv4Addr.match(cidr));
  if (blocked) {
    throw new SsrfError(
      contextLabel
        ? `Destination ${contextLabel} address embeds a blocked IPv4 range`
        : 'Destination IPv4 address is in a blocked range',
      'SSRF_BLOCKED_IP'
    );
  }

  return ipv4Range;
};

export const classifyAndValidateIp = (rawIp) => {
  if (!rawIp || typeof rawIp !== 'string') {
    throw new SsrfError('IP address is required for validation', 'SSRF_BLOCKED_IP');
  }

  const trimmed = stripBrackets(rawIp.trim());
  if (trimmed.includes('%')) {
    throw new SsrfError('Scoped IPv6 zone identifiers are not permitted', 'SSRF_BLOCKED_IP');
  }

  if (!ipaddr.isValid(trimmed)) {
    throw new SsrfError(`Invalid IP address: ${trimmed}`, 'SSRF_BLOCKED_IP');
  }

  let addr = ipaddr.parse(trimmed);
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) {
    addr = addr.toIPv4Address();
  }

  const kind = addr.kind();
  const range = addr.range();

  if (kind === 'ipv4') {
    assertSafeIpv4Address(addr);
    return {
      ip: addr.toString(),
      family: 4,
      range,
    };
  }

  // RFC 6052 Well-Known Prefix (64:ff9b::/96) embeds the target IPv4 in the final 32 bits.
  // Unwrap and strictly validate the embedded IPv4 rather than blindly blocking DNS64/NAT64 public targets.
  if (addr.match(RFC6052_WELL_KNOWN_CIDR)) {
    const embeddedIpv4 = ipaddr.fromByteArray(addr.toByteArray().slice(12, 16));
    assertSafeIpv4Address(embeddedIpv4, 'RFC6052');
    return {
      ip: addr.toString(),
      family: 6,
      range,
      embeddedIpv4: embeddedIpv4.toString(),
    };
  }

  if (range !== 'unicast') {
    throw new SsrfError(
      `Destination IP belongs to blocked "${range}" address range`,
      'SSRF_BLOCKED_IP'
    );
  }

  const blockedV6 = BLOCKED_IPV6_CIDRS.some((cidr) => addr.match(cidr));
  if (blockedV6) {
    throw new SsrfError('Destination IPv6 address is in a blocked range', 'SSRF_BLOCKED_IP');
  }

  return {
    ip: addr.toString(),
    family: 6,
    range,
  };
};

export const validateHostname = (rawHostname) => {
  const hostname = normalizeHostname(rawHostname);
  if (!hostname) {
    throw new SsrfError('URL hostname is required', 'SSRF_INVALID_URL');
  }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new SsrfError(`Hostname "${hostname}" is not permitted`, 'SSRF_BLOCKED_HOST');
  }

  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new SsrfError(`Internal hostname "${hostname}" is not permitted`, 'SSRF_BLOCKED_HOST');
  }

  if (ipaddr.isValid(hostname)) {
    const classified = classifyAndValidateIp(hostname);
    return {
      hostname,
      isIpLiteral: true,
      ipDetails: classified,
    };
  }

  // Reject single-label hostnames (e.g., "redis", "metadata", "intranet-api") to block internal DNS lookups.
  const labels = hostname.split('.');
  if (labels.length < 2) {
    throw new SsrfError(
      `Single-label hostname "${hostname}" is not permitted`,
      'SSRF_BLOCKED_HOST'
    );
  }

  if (hostname.length > 253 || labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
    throw new SsrfError(`Malformed hostname "${hostname}"`, 'SSRF_INVALID_URL');
  }

  return {
    hostname,
    isIpLiteral: false,
    ipDetails: null,
  };
};

export const validatePort = (protocol, rawPort) => {
  if (!rawPort) {
    return protocol === 'https:' ? 443 : 80;
  }

  const numericPort = Number(rawPort);
  if (protocol === 'http:' && numericPort === 80) {
    return 80;
  }
  if (protocol === 'https:' && numericPort === 443) {
    return 443;
  }

  throw new SsrfError(`Port "${rawPort}" is not permitted for ${protocol}`, 'SSRF_BLOCKED_PORT');
};

export const parseAndNormalizeUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string') {
    throw new SsrfError('URL must be a string', 'SSRF_INVALID_URL');
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlCharacters(trimmed)) {
    throw new SsrfError('URL is empty or contains invalid control characters', 'SSRF_INVALID_URL');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfError('Malformed URL', 'SSRF_INVALID_URL');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new SsrfError(
      `Protocol "${parsed.protocol}" is not supported; only HTTP and HTTPS are allowed`,
      'SSRF_BLOCKED_PROTOCOL'
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError('Embedded credentials in URLs are not permitted', 'SSRF_EMBEDDED_CREDENTIALS');
  }

  const port = validatePort(parsed.protocol, parsed.port);
  const hostInfo = validateHostname(parsed.hostname);

  // Normalize canonical URL: lowercase host without trailing dots, default ports stripped, no fragments.
  parsed.hostname = hostInfo.isIpLiteral && hostInfo.ipDetails.family === 6
    ? `[${hostInfo.hostname}]`
    : hostInfo.hostname;
  parsed.port = '';
  parsed.hash = '';

  if (!parsed.pathname) {
    parsed.pathname = '/';
  } else if (parsed.pathname.length > 1) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  }

  return {
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
    protocol: parsed.protocol,
    hostname: hostInfo.hostname,
    port,
    isIpLiteral: hostInfo.isIpLiteral,
    ipDetails: hostInfo.ipDetails,
  };
};

export const resolveAndPinHost = async (hostname, { dnsLookup = dns.lookup } = {}) => {
  const hostInfo = validateHostname(hostname);
  if (hostInfo.isIpLiteral) {
    return {
      hostname: hostInfo.hostname,
      isIpLiteral: true,
      pinned: hostInfo.ipDetails,
      validatedAddresses: [hostInfo.ipDetails],
    };
  }

  let records;
  try {
    records = await dnsLookup(hostInfo.hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new SsrfError(
      `DNS lookup failed for ${hostInfo.hostname}: ${sanitizeSensitiveText(error?.message || 'unknown error')}`,
      'SSRF_DNS_FAILED',
      502
    );
  }

  const normalizedRecords = Array.isArray(records) ? records : records ? [records] : [];
  if (normalizedRecords.length === 0) {
    throw new SsrfError(`DNS resolution returned no addresses for ${hostInfo.hostname}`, 'SSRF_DNS_FAILED', 502);
  }

  // Validate every resolved address; reject the host if even one record points to a blocked range.
  const validatedAddresses = normalizedRecords.map((entry) => classifyAndValidateIp(entry?.address));
  const pinned = validatedAddresses.find((entry) => entry.family === 4) || validatedAddresses[0];

  return {
    hostname: hostInfo.hostname,
    isIpLiteral: false,
    pinned,
    validatedAddresses,
  };
};

export const createPinnedLookup = (expectedHostname, pinnedResolution) => {
  const expectedHost = normalizeHostname(expectedHostname);

  return (requestedHostname, optionsOrCallback, maybeCallback) => {
    const callback =
      typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
    const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback || {};

    let settled = false;
    const invokeOnce = (err, address, family) => {
      if (settled) {
        return;
      }
      settled = true;
      callback(err, address, family);
    };

    if (typeof callback !== 'function') {
      return;
    }

    if (normalizeHostname(requestedHostname) !== expectedHost) {
      process.nextTick(() =>
        invokeOnce(new SsrfError('Socket lookup hostname mismatch', 'SSRF_DNS_MISMATCH'))
      );
      return;
    }

    const requestedFamily = typeof options === 'number' ? options : options?.family;
    const wantsAll = typeof options === 'object' && options !== null && Boolean(options.all);

    const candidates =
      requestedFamily === 4 || requestedFamily === 6
        ? pinnedResolution.validatedAddresses.filter((entry) => entry.family === requestedFamily)
        : [pinnedResolution.pinned];

    if (!candidates || candidates.length === 0) {
      process.nextTick(() =>
        invokeOnce(
          new SsrfError(
            `No validated address available for IPv${requestedFamily} family`,
            'SSRF_DNS_FAMILY_MISMATCH'
          )
        )
      );
      return;
    }

    const chosen = candidates[0];
    process.nextTick(() => {
      if (wantsAll) {
        invokeOnce(null, [{ address: chosen.ip, family: chosen.family }]);
      } else {
        invokeOnce(null, chosen.ip, chosen.family);
      }
    });
  };
};

export const createSafeAgents = (parsedUrl, pinnedResolution) => {
  const lookup = createPinnedLookup(parsedUrl.hostname, pinnedResolution);
  const httpAgent = new http.Agent({
    keepAlive: false,
    lookup,
  });
  const httpsAgent = new https.Agent({
    keepAlive: false,
    lookup,
    servername: parsedUrl.isIpLiteral ? undefined : parsedUrl.hostname,
  });

  return { httpAgent, httpsAgent };
};

const getHeaderIgnoreCase = (headersObj, targetKey) => {
  if (!headersObj || typeof headersObj !== 'object') {
    return undefined;
  }
  const lower = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(headersObj)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
};

const resolveContentEncoding = (rawHeader) => {
  if (!rawHeader || typeof rawHeader !== 'string') {
    return { isCompressed: false, encoding: null, supported: true };
  }
  const parts = rawHeader
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === 'identity')) {
    return { isCompressed: false, encoding: parts[0] || null, supported: true };
  }
  if (parts.length === 1 && SUPPORTED_CONTENT_ENCODINGS.has(parts[0])) {
    return { isCompressed: true, encoding: parts[0], supported: true };
  }
  return { isCompressed: true, encoding: parts.join(', '), supported: false };
};

const createDecompressor = (encoding) => {
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    return zlib.createGunzip();
  }
  if (encoding === 'deflate') {
    return zlib.createInflate();
  }
  if (encoding === 'br') {
    return zlib.createBrotliDecompress();
  }
  return null;
};

const buildRequestHeaders = (urlObj, callerHeaders = {}) => {
  const merged = {
    Host: urlObj.host,
    'User-Agent': 'FlowPilotAuditBot/1.0 (+https://flowpilot.local/bot)',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Encoding': DEFAULT_ACCEPT_ENCODING,
  };

  for (const [key, value] of Object.entries(callerHeaders || {})) {
    const lower = key.toLowerCase();
    if (lower === 'accept-encoding') {
      delete merged['Accept-Encoding'];
      merged['Accept-Encoding'] = value;
    } else if (lower === 'user-agent') {
      merged['User-Agent'] = value;
    } else if (lower === 'accept') {
      merged.Accept = value;
    } else if (lower === 'host') {
      merged.Host = value;
    } else {
      merged[key] = value;
    }
  }

  return merged;
};

const defaultNodeTransport = ({
  parsedUrl,
  method,
  headers,
  timeoutMs,
  maxResponseBytes,
  maxDecompressedBytes = maxResponseBytes,
  agents,
}) =>
  new Promise((resolve, reject) => {
    const isHttps = parsedUrl.protocol === 'https:';
    const transportModule = isHttps ? https : http;
    const agent = isHttps ? agents.httpsAgent : agents.httpAgent;

    const urlObj = new URL(parsedUrl.normalizedUrl);
    const requestHeaders = buildRequestHeaders(urlObj, headers);
    const requestOptions = {
      protocol: urlObj.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: `${urlObj.pathname}${urlObj.search}`,
      method,
      agent,
      timeout: timeoutMs,
      headers: requestHeaders,
      ...(isHttps && !parsedUrl.isIpLiteral ? { servername: parsedUrl.hostname } : {}),
    };

    let settled = false;
    let decompressor = null;
    let activeRes = null;

    const fail = (err) => {
      if (settled) {
        return;
      }
      settled = true;
      if (decompressor) {
        decompressor.destroy();
      }
      if (activeRes) {
        activeRes.destroy();
      }
      reject(err);
    };

    const req = transportModule.request(requestOptions, (res) => {
      activeRes = res;

      const contentLengthHeader = Number(res.headers['content-length']);
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxResponseBytes) {
        req.destroy();
        fail(
          new SsrfError(
            `Response Content-Length exceeds maximum allowed ${maxResponseBytes} bytes`,
            'SSRF_RESPONSE_TOO_LARGE',
            413
          )
        );
        return;
      }

      const status = res.statusCode || 0;
      const isRedirectResponse =
        REDIRECT_STATUS_CODES.has(status) && Boolean(getHeaderIgnoreCase(res.headers, 'location'));
      const rawContentEncoding = getHeaderIgnoreCase(res.headers, 'content-encoding');
      const encodingInfo = resolveContentEncoding(rawContentEncoding);

      if (!isRedirectResponse && method !== 'HEAD' && encodingInfo.isCompressed && !encodingInfo.supported) {
        req.destroy();
        fail(
          new SsrfError(
            `Unsupported response Content-Encoding "${rawContentEncoding}"`,
            'SSRF_UNSUPPORTED_ENCODING',
            415
          )
        );
        return;
      }

      const shouldDecompressStream =
        !isRedirectResponse && method !== 'HEAD' && encodingInfo.isCompressed && encodingInfo.supported;

      const chunks = [];
      let wireBytes = 0;
      let decompressedBytes = 0;
      let resEnded = false;

      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve({
          status,
          headers: res.headers,
          body: Buffer.concat(chunks),
          contentBytes: shouldDecompressStream ? decompressedBytes : wireBytes,
          wireBytes,
          alreadyDecompressed: true,
        });
      };

      if (shouldDecompressStream) {
        decompressor = createDecompressor(encodingInfo.encoding);
        decompressor.on('data', (decodedChunk) => {
          decompressedBytes += decodedChunk.length;
          if (decompressedBytes > maxDecompressedBytes) {
            req.destroy();
            fail(
              new SsrfError(
                `Decompressed response body exceeded maximum allowed ${maxDecompressedBytes} bytes`,
                'SSRF_RESPONSE_TOO_LARGE',
                413
              )
            );
            return;
          }
          chunks.push(decodedChunk);
        });
        decompressor.on('drain', () => {
          if (!settled && activeRes) {
            activeRes.resume();
          }
        });
        decompressor.on('end', () => {
          finish();
        });
        decompressor.on('error', (err) => {
          req.destroy();
          fail(
            new SsrfError(
              `Malformed compressed response stream (${encodingInfo.encoding}): ${sanitizeSensitiveText(err?.message || 'decode error')}`,
              'SSRF_DECOMPRESSION_FAILED',
              502
            )
          );
        });
      }

      res.on('data', (chunk) => {
        if (settled) {
          return;
        }
        wireBytes += chunk.length;
        if (wireBytes > maxResponseBytes) {
          req.destroy();
          fail(
            new SsrfError(
              `Response body exceeded maximum allowed ${maxResponseBytes} bytes`,
              'SSRF_RESPONSE_TOO_LARGE',
              413
            )
          );
          return;
        }

        if (shouldDecompressStream) {
          const canContinue = decompressor.write(chunk);
          if (!canContinue) {
            res.pause();
          }
        } else {
          if (wireBytes > maxDecompressedBytes) {
            req.destroy();
            fail(
              new SsrfError(
                `Response body exceeded maximum allowed ${maxDecompressedBytes} bytes`,
                'SSRF_RESPONSE_TOO_LARGE',
                413
              )
            );
            return;
          }
          chunks.push(chunk);
        }
      });

      res.on('end', () => {
        resEnded = true;
        if (settled) {
          return;
        }
        if (!shouldDecompressStream) {
          finish();
        } else if (wireBytes === 0) {
          decompressor.destroy();
          finish();
        } else {
          decompressor.end();
        }
      });

      res.on('error', (err) => {
        fail(
          new SsrfError(
            `Response stream error: ${sanitizeSensitiveText(err.message)}`,
            'SSRF_NETWORK_ERROR',
            502
          )
        );
      });

      res.on('aborted', () => {
        if (!resEnded && !settled) {
          fail(new SsrfError('Response stream aborted prematurely', 'SSRF_NETWORK_ERROR', 502));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      fail(new SsrfError(`Request timed out after ${timeoutMs}ms`, 'SSRF_TIMEOUT', 504));
    });

    req.on('error', (err) => {
      if (err instanceof SsrfError) {
        fail(err);
        return;
      }
      fail(
        new SsrfError(
          `Network request failed: ${sanitizeSensitiveText(err.message)}`,
          err.code || 'SSRF_NETWORK_ERROR',
          502
        )
      );
    });

    req.end();
  });

const decompressBoundedBuffer = (buffer, contentEncodingHeader, maxDecompressedBytes) =>
  new Promise((resolve, reject) => {
    const encodingInfo = resolveContentEncoding(contentEncodingHeader);
    if (!encodingInfo.isCompressed) {
      if (buffer.length > maxDecompressedBytes) {
        reject(
          new SsrfError(
            `Response body exceeded maximum allowed ${maxDecompressedBytes} bytes`,
            'SSRF_RESPONSE_TOO_LARGE',
            413
          )
        );
        return;
      }
      resolve(buffer);
      return;
    }

    if (!encodingInfo.supported) {
      reject(
        new SsrfError(
          `Unsupported response Content-Encoding "${contentEncodingHeader}"`,
          'SSRF_UNSUPPORTED_ENCODING',
          415
        )
      );
      return;
    }

    if (!buffer || buffer.length === 0) {
      resolve(Buffer.alloc(0));
      return;
    }

    const decompressor = createDecompressor(encodingInfo.encoding);
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) {
        return;
      }
      settled = true;
      decompressor.destroy();
      reject(err);
    };

    decompressor.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxDecompressedBytes) {
        fail(
          new SsrfError(
            `Decompressed response body exceeded maximum allowed ${maxDecompressedBytes} bytes`,
            'SSRF_RESPONSE_TOO_LARGE',
            413
          )
        );
        return;
      }
      chunks.push(chunk);
    });

    decompressor.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });

    decompressor.on('error', (err) => {
      fail(
        new SsrfError(
          `Malformed compressed response stream (${encodingInfo.encoding}): ${sanitizeSensitiveText(err?.message || 'decode error')}`,
          'SSRF_DECOMPRESSION_FAILED',
          502
        )
      );
    });

    decompressor.end(buffer);
  });

export const safeHttpRequest = async (
  rawUrl,
  {
    method = 'GET',
    headers = {},
    timeoutMs = 10_000,
    maxResponseBytes = 2 * 1024 * 1024,
    maxDecompressedBytes = maxResponseBytes,
    maxRedirects = 5,
    dnsLookup = dns.lookup,
    transport = defaultNodeTransport,
    agentFactory = createSafeAgents,
  } = {}
) => {
  const initialParsed = parseAndNormalizeUrl(rawUrl);
  let currentParsed = initialParsed;
  let currentMethod = method.toUpperCase();
  const visitedUrls = new Set();
  const startedAt = Date.now();
  const effectiveAcceptEncoding =
    getHeaderIgnoreCase(headers, 'accept-encoding') ?? DEFAULT_ACCEPT_ENCODING;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (visitedUrls.has(currentParsed.normalizedUrl)) {
      throw new SsrfError('Redirect loop detected', 'SSRF_REDIRECT_LOOP', 400);
    }
    visitedUrls.add(currentParsed.normalizedUrl);

    const pinnedResolution = await resolveAndPinHost(currentParsed.hostname, { dnsLookup });
    const agents = agentFactory(currentParsed, pinnedResolution);

    let response;
    try {
      response = await transport({
        parsedUrl: currentParsed,
        pinnedResolution,
        method: currentMethod,
        headers,
        timeoutMs,
        maxResponseBytes,
        maxDecompressedBytes,
        agents,
      });
    } finally {
      agents?.httpAgent?.destroy?.();
      agents?.httpsAgent?.destroy?.();
    }

    const { status, headers: responseHeaders = {}, body = Buffer.alloc(0) } = response;
    const rawBuffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const wireBytes = Number.isFinite(response.wireBytes)
      ? Number(response.wireBytes)
      : Math.max(Number(response.contentBytes || 0), rawBuffer.length);

    if (wireBytes > maxResponseBytes) {
      throw new SsrfError(
        `Response body exceeded maximum allowed ${maxResponseBytes} bytes`,
        'SSRF_RESPONSE_TOO_LARGE',
        413
      );
    }

    const locationHeader = getHeaderIgnoreCase(responseHeaders, 'location');
    if (REDIRECT_STATUS_CODES.has(status) && locationHeader) {
      if (hop >= maxRedirects) {
        throw new SsrfError(
          `Maximum redirect limit (${maxRedirects}) exceeded`,
          'SSRF_TOO_MANY_REDIRECTS',
          400
        );
      }

      let resolvedRedirectUrl;
      try {
        resolvedRedirectUrl = new URL(String(locationHeader), currentParsed.normalizedUrl).toString();
      } catch {
        throw new SsrfError('Malformed redirect Location header', 'SSRF_INVALID_URL', 400);
      }

      currentParsed = parseAndNormalizeUrl(resolvedRedirectUrl);
      if (status === 303 || ((status === 301 || status === 302) && currentMethod !== 'HEAD')) {
        currentMethod = 'GET';
      }
      continue;
    }

    const rawContentEncoding = getHeaderIgnoreCase(responseHeaders, 'content-encoding');
    const encodingInfo = resolveContentEncoding(rawContentEncoding);

    let decodedBody = rawBuffer;
    if (!response.alreadyDecompressed && currentMethod !== 'HEAD') {
      decodedBody = await decompressBoundedBuffer(
        rawBuffer,
        rawContentEncoding,
        maxDecompressedBytes
      );
    } else if (decodedBody.length > maxDecompressedBytes) {
      throw new SsrfError(
        `Decompressed response body exceeded maximum allowed ${maxDecompressedBytes} bytes`,
        'SSRF_RESPONSE_TOO_LARGE',
        413
      );
    }

    return {
      url: initialParsed.normalizedUrl,
      finalUrl: currentParsed.normalizedUrl,
      status,
      headers: responseHeaders,
      body: decodedBody,
      contentBytes: decodedBody.length,
      wireBytes,
      contentEncoding: encodingInfo.encoding,
      requestAcceptEncoding: effectiveAcceptEncoding,
      responseTimeMs: Date.now() - startedAt,
      redirectCount: hop,
      pinnedAddress: pinnedResolution.pinned.ip,
    };
  }

  throw new SsrfError(
    `Maximum redirect limit (${maxRedirects}) exceeded`,
    'SSRF_TOO_MANY_REDIRECTS',
    400
  );
};
