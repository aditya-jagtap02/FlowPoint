import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';

if (process.env.NODE_ENV !== 'test' || process.env.FLOWPILOT_E2E_FIXTURE_MODE !== 'true') {
  throw new Error(
    'Refusing to start FlowPilot E2E server outside NODE_ENV=test with FLOWPILOT_E2E_FIXTURE_MODE=true.'
  );
}

if (process.env.MONGODB_URI?.startsWith('mongodb+srv://')) {
  throw new Error('Refusing to start FlowPilot E2E server against a mongodb+srv:// URI.');
}

// Configure isolated runtime secrets dynamically if omitted so no static credentials live in code.
process.env.PORT = process.env.PORT || '5005';
process.env.CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5174';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || crypto.randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || crypto.randomBytes(32).toString('hex');
if (process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) {
  process.env.JWT_REFRESH_SECRET = crypto.randomBytes(32).toString('hex');
}
process.env.BILLING_PROVIDER = 'mock';
process.env.AI_PROVIDER = 'mock';
process.env.AI_MODEL = 'gpt-4o-mini';

const { default: app } = await import('../app.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { env } = await import('../config/env.js');
const { startAuditRuntime, stopAuditRuntime } = await import('../services/audits/auditRuntime.js');

const FIXTURE_PUBLIC_IP = '93.184.216.34';

const isE2eFixtureHostname = (hostname = '') => {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  return normalized === 'e2e.example' || normalized.endsWith('.e2e.example');
};

const e2eDnsLookup = async (hostname) => {
  if (isE2eFixtureHostname(hostname)) {
    return [{ address: FIXTURE_PUBLIC_IP, family: 4 }];
  }
  return dns.lookup(hostname, { all: true });
};

const FIXTURE_HOME_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>FlowPilot E2E Fixture Home</title>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <script src="/assets/blocking.js"></script>
  </head>
  <body>
    <h1>FlowPilot E2E Verified Landing Page</h1>
    <img src="/assets/hero.png">
    <a href="/pricing">View Pricing</a>
  </body>
</html>`;

const FIXTURE_PRICING_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Pricing — FlowPilot E2E Fixture</title>
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body>
    <h1>Plans and Pricing</h1>
    <button type="button"></button>
  </body>
</html>`;

const e2eFixtureTransport = async ({ parsedUrl }) => {
  const url = parsedUrl.normalizedUrl;
  if (!isE2eFixtureHostname(parsedUrl.hostname)) {
    throw new Error(`Refused outbound fixture crawl for non-E2E host: ${parsedUrl.hostname}`);
  }

  if (url.endsWith('/robots.txt')) {
    return {
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from('User-agent: *\nAllow: /\n'),
    };
  }
  if (url.endsWith('/sitemap.xml')) {
    return {
      status: 404,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.alloc(0),
    };
  }
  if (url.includes('/pricing')) {
    return {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
      },
      body: Buffer.from(FIXTURE_PRICING_HTML),
    };
  }
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(FIXTURE_HOME_HTML),
  };
};

let mongod = null;
let server = null;
let shuttingDown = false;

const shutdown = async (signal) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.info(`[e2e-server] Received ${signal}. Shutting down...`);
  await stopAuditRuntime({ graceMs: 2_000 }).catch(() => {});
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await disconnectDB().catch(() => {});
  if (mongod) {
    await mongod.stop().catch(() => {});
  }
  process.exit(0);
};

const startE2eServer = async () => {
  const mongoUri = process.env.MONGODB_URI?.trim();
  if (mongoUri) {
    await connectDB(mongoUri);
  } else {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  }

  // Inject test-only DNS lookup for .e2e.example while leaving ssrfGuard blocking rules untouched.
  app.locals.ssrfDnsLookup = e2eDnsLookup;

  startAuditRuntime({
    enableWorker: true,
    enableScheduler: false,
    workerOptions: {
      pollIntervalMs: 150,
      crawlDeps: {
        dnsLookup: e2eDnsLookup,
        transport: e2eFixtureTransport,
      },
    },
  });

  server = app.listen(env.PORT, () => {
    console.info(
      `[e2e-server] FlowPilot E2E API listening on port ${env.PORT} (mock billing + mock AI + fixture crawler)`
    );
  });

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

startE2eServer().catch(async (error) => {
  console.error(`[e2e-server] Startup aborted: ${error.message}`);
  await stopAuditRuntime({ graceMs: 1_000 }).catch(() => {});
  await disconnectDB().catch(() => {});
  if (mongod) {
    await mongod.stop().catch(() => {});
  }
  process.exit(1);
});
