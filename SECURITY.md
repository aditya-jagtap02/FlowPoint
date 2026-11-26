# Security Architecture & Controls — FlowPilot

> **Implementation Status:** Authentication, password hashing, JWT issuance/rotation, cookie protections, CSRF checks, rate limiting, admin RBAC, subscription/payment/webhook security controls, Phase 4A **SSRF Guard**, and Phase 4B **Website Management Ownership & Validation** are **implemented**. Crawler orchestration, background audit workers, and AI recommendations are pending subsequent phases.

## 1. Environment Variable Protection & Startup Validation

- Backend secrets (`MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) reside exclusively in `server/.env` and are excluded via `.gitignore`.
- When `BILLING_PROVIDER=razorpay`, `server/config/env.js` strictly requires `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` at startup and blocks `rzp_live_` keys outside `production`.

## 2. Error & Log Sanitization

- `server/utils/sanitizeError.js` redacts Razorpay keys, HTTP `Basic`/`Bearer` tokens, and MongoDB URI credentials.
- `errorMiddleware.js` logs only `{ statusCode, message, code, correlationId }` on 5xx errors instead of raw error objects.

## 3. Password Hashing, JWT & Cookie Security

- `zod` enforces password complexity; `User` pre-save hooks hash with `bcryptjs` (cost factor 12) and strip `password` via `select: false` + `toSafeObject()`.
- Distinct `HS256` secrets for 15m access JWTs (React memory only; zero `localStorage`/`sessionStorage`) and 7d refresh JWTs (`HttpOnly`, `SameSite=Lax`, `Secure` in production, `path: '/api/auth'`).
- Refresh/logout endpoints enforce `X-Requested-With: XMLHttpRequest` and `Origin`/`Referer` validation (`csrfMiddleware.js`).

## 4. Payment, Webhook & Entitlement Security

- Checkout reads pricing strictly from `server/config/plans.js` (`FREE` blocked); `POST /api/billing/verify` enforces ownership (`403`) and `crypto.timingSafeEqual` HMAC-SHA256 verification.
- `/api/billing/webhook` mounts `express.raw` before `express.json()`, deduplicates via `WebhookEvent`, and guards against delayed failure/capture races.
- `subscriptionMiddleware.js` enforces website limits, AI access, audit intervals, subscription status, and Business priority server-side.

## 5. SSRF Threat Model & Protections (`server/services/security/ssrfGuard.js`)

- Permits only `http:`/`https:`, rejects embedded credentials, unsafe ports (`80`/`443` only), `localhost`/`.local`/`.internal`/single-label hostnames, and all non-public IPv4/IPv6/IPv4-mapped CIDR ranges (`ipaddr.js`).
- `resolveAndPinHost()` validates all DNS records (`all: true`) and `createPinnedLookup()` pins the validated IP directly inside `http.Agent`/`https.Agent` while preserving `Host` and TLS SNI `servername`.
- `safeHttpRequest()` disables automatic redirects and validates/pins every redirect hop (max 5, loop-protected, 10s timeout, default 2 MB streamed wire/decompression byte limit with per-caller HTML crawl cap up to 5 MB).

## 6. Website Management Security Controls (Phase 4B)

- **Strict Ownership Isolation:** Every `/api/websites` query scopes by `{ _id: websiteId, user: req.user.id }`, returning a uniform `404 Website not found` without disclosing whether another user owns an ID.
- **Pre-Persistence SSRF Validation:** `createWebsite` and `updateWebsite` both run `parseAndNormalizeUrl()` and `resolveAndPinHost()` before writing to MongoDB, preventing storage of internal/private targets or credentials.
- **Anti-Tampering Validation:** `websiteValidators.js` uses `.strict()` Zod schemas so client payloads cannot inject `user`, `auditFrequencyMinutes`, `nextAuditAt`, `latestScore`, `latestAudit`, `crawlConfig`, `plan`, or `status`.
- **Safe Query Controls:** Listing validates `page`, `limit` (`<= 50`), `status`, `sortBy` (allowlisted fields only), and `sortOrder`, rejecting unapproved parameters (`400`).
- **Account & Subscription Gates:** Disabled users (`isActive: false`) and expired/ineligible subscriptions cannot create or resume websites (`403`).

## 7. Known Security Limitations

- **In-Memory Rate Limiter Store:** `express-rate-limit` uses the default in-memory store; migrate to Redis before multi-instance horizontal scaling.
- **DNS Validation Timing on Stored Websites:** `createWebsite` and `updateWebsite` validate DNS at registration/edit time, while future crawler execution (Phase 4C/4D) must still invoke `safeHttpRequest` at crawl time to defend against post-registration DNS changes.
- **Egress Firewall Defense-in-Depth:** Application-level SSRF checks should be paired with VPC/egress firewall rules in production.

## Phase 4C — Crawler & Link Checker Isolation

- **Mandatory `safeHttpRequest` Enforcement:** All crawler requests (`robots.txt`, `sitemap.xml`, HTML pages) and SEO broken-link checks execute exclusively through `server/services/security/ssrfGuard.js#safeHttpRequest` with DNS pinning and redirect validation.
- **Resource Exhaustion Bounds:** Crawls are bounded at `maxPages = 6`, `maxDepth = 2`, concurrency `3`, `10s` per request, `45s` overall crawl budget, `5 MB` per HTML response (both wire-streamed and bounded-decompression enforced), `256 KB` for `robots.txt`, `1 MB` / `50` URLs for `sitemap.xml`, and max `15` external/internal broken-link probes per audit.
- **Untrusted Link Handling:** Broken-link probes that target internal/private IPs or blocked hostnames/ports are caught via `SsrfError` and classified as `unchecked` without executing network I/O or failing valid site audits.

## Phase 4D — Background Workers, Scheduler & Manual Triggers

- **Pre-Execution Live Entitlement & SSRF Recheck:** Queued audits never trust stale entitlements recorded at enqueue time. Before crawling, `executeClaimedAudit` re-verifies `User.isActive`, synchronizes current subscription expiration, verifies active website state (`status === 'active'`), and routes all crawler/link-check traffic exclusively through `safeHttpRequest`.
- **Safe Manual Audit Endpoint (`POST /api/websites/:id/audits`):** Protected by JWT authentication, strict `website` ownership enforcement, active subscription middleware, per-user rate limiting (`15` requests / `15m`), and atomic per-plan **24-hour fixed-window manual quotas anchored at the first manual audit** (`Free: 2`, `Pro: 20`, `Business: 100`). Returns a sanitized DTO excluding internal worker coordination and transition-fencing fields (`workerId`, `executionId`, `winningExecutionId`, `lockedAt`, `lockExpiresAt`, `heartbeatAt`, `activeLock`, `priorityWeight`, `quotaRevision`, `lastQuotaTransitionToken`, `schedulerSkippedAt`, `latestAuditQueuedAt`).
- **Execution-Scoped Worker Isolation:** `AuditPage` persistence is scoped by per-attempt `executionId` tokens with conditional `Audit` finalization and `Website.status === 'active'` guards so stale workers cannot overwrite or delete winning report pages.
- **Sanitized Structured Telemetry:** Worker and scheduler lifecycle events (`auditLogger.js`) redact sensitive field names (`password`, `token`, `authorization`, `cookie`, `secret`) and apply `sanitizeSensitiveText` before logging.
- **Phase 4E Read Isolation & DTO Sanitization:**
  - All Phase 4E audit and dashboard endpoints (`/api/audits`, `/api/audits/:id`, `/api/audits/:id/pages`, `/api/dashboard/summary`) enforce JWT authentication and scope every database lookup to `{ _id, user: req.user._id }` (returning `404` for both non-existent and unowned IDs to prevent cross-tenant existence probing).
  - Read serializers (`auditReadService.js`) project explicit DTO allowlists and omit internal queue/worker/lock/quota fields (`workerId`, `executionId`, `winningExecutionId`, `lockedAt`, `lockExpiresAt`, `heartbeatAt`, `activeLock`, `priorityWeight`, `quotaRevision`, `lastQuotaTransitionToken`) as well as raw fetched HTML.
  - Query parameters (`page`, `limit`, `websiteId`, `status`, `startDate`, `endDate`, `sortOrder`, `url`, `severity`, `category`) are schema-validated via Zod (`auditValidators.js`), and user-supplied `url` substring filters escape regex metacharacters (`escapeRegex`) before constructing MongoDB case-insensitive regex predicates.
  - Frontend audit pages reuse the existing Axios instance (`client/src/services/api.js`) with HTTP-only refresh cookies and in-memory access tokens rather than storing credentials in `localStorage` or `sessionStorage`.
- **RFC 6052 Well-Known Prefix (`64:ff9b::/96`) DNS64/NAT64 Handling (`ssrfGuard.js`):**
  - Addresses in `64:ff9b::/96` returned by DNS64/NAT64 resolvers are unwrapped (`bytes[12..15]`) and evaluated through the same IPv4 unicast & `BLOCKED_IPV4_CIDRS` checks as direct IPv4 targets; only globally routable embedded IPv4 addresses are allowed, while embedded loopback, private, link-local/metadata, CGNAT, multicast, reserved IPv4 addresses, and RFC 8215 local-use (`64:ff9b:1::/48`) prefixes remain blocked (`SSRF_BLOCKED_IP`).
- **Phase 4E.1 AI Key Protection & Data Minimization (`server/config/env.js`, `OpenAiProvider.js`, `AiRecommendation.js`):**
  - `OPENAI_API_KEY` and model selection (`AI_MODEL=gpt-4o-mini`) live strictly in server-side `env.js` validation (production requires explicit `AI_PROVIDER` and fails closed without `OPENAI_API_KEY` when `AI_PROVIDER=openai`; never falls back silently to `mock` in production or exposes secrets to `client/`).
  - `sanitizeSensitiveText` (`sanitizeError.js`) and `AiRecommendation.error.message` schema setters redact `sk-...` API key patterns and `Bearer` headers so SDK/network errors cannot leak keys into logs or MongoDB documents.
  - Data minimization & Prompt Injection Controls (`promptBuilderService.js`, `recommendationService.js`): only structured, length-capped, control/bidi-stripped findings (max `15`) and URLs inside `<UNTRUSTED_AUDIT_DATA>` are sent to AI providers—never raw HTML, cookies, credentials, or internal execution IDs (`toSafeObject()` omits `auditExecutionId`). Output validation cross-checks every recommendation against real audit `checkId`, `category`, `severity`, and `affectedPages` subsets before persistence and rate-limits generation (`15 req / 15m` per user).
- **Phase 5A.1 Proxy, Validation & Client Error Hardening:**
  - `server/app.js` configures `app.set('trust proxy', 1)` so ingress proxies (e.g., Render) resolve client IPs accurately for rate limiters without trusting spoofable arbitrary proxy chains.
  - `GET /api/admin/users` enforces strict Zod query validation (`listUsersQuerySchema`) and escapes regex metacharacters on admin user search filters alongside existing `authorizeRoles('admin')` RBAC.
  - `errorMiddleware.js` emits sanitized operational domain error `code` strings only on `<500` errors while still masking `>=500` details in production, and `api.js` propagates errors without leaking stack traces or revoking sessions on valid non-auth failures.
- **Phase 5A.2 Webhook Access Isolation & CI Secret Hygiene:**
  - When a verified `payment.captured` webhook arrives for a previously disabled user (`User.isActive === false`), `processWebhook` settles the `Payment` and `Subscription` ledger accurately (`captured`) and logs a `billing.webhook.captured_for_disabled_user` audit warning, while skipping website reactivation/schedule restoration (`isUserActive: false`) so account disablement cannot be bypassed via payment capture; missing/deleted user accounts cause webhook capture to be safely ignored (`outcomeStatus = 'ignored'`). Replaying webhooks after re-enablement remains blocked by `WebhookEvent` uniqueness and captured `Payment` guards.
  - CI (`.github/workflows/ci.yml`) runs strictly with ephemeral test-only JWT strings, mock providers (`BILLING_PROVIDER=mock`, `AI_PROVIDER=mock`), and isolated `mongodb-memory-server` instances—never referencing production credentials or `.env` files.
- **Phase 5A.3 E2E Fixture Isolation (`server/scripts/e2eServer.js`):**
  - The E2E harness refuses to start unless **both** `NODE_ENV=test` AND `FLOWPILOT_E2E_FIXTURE_MODE=true` are set cleanly, rejects `mongodb+srv://` URIs, generates ephemeral random 256-bit JWT secrets dynamically (zero hardcoded credentials committed), and never alters `server/server.js`, `server/app.js`, or `ssrfGuard.js`.
  - Fixture DNS resolution inside `e2eServer.js` applies solely to `.e2e.example` domains; loopback (`127.0.0.1`), link-local metadata (`169.254.169.254`), and unapproved ports (`:5005`) continue failing `ssrfGuard` validation cleanly in end-to-end browser tests.
- **Phase 6 Production Env & Cross-Origin Cookie Controls:**
  - Both `AI_PROVIDER` and `BILLING_PROVIDER` fail closed in `NODE_ENV=production` if omitted, preventing unintended fallback to `mock` billing or `mock` AI in live deployments.
  - Cross-origin Vercel + Render production requires `NODE_ENV=production` (`secure: true`), `HttpOnly`, `path: '/api/auth'`, `COOKIE_SAMESITE=none`, and exact `CLIENT_URL` origins in CORS/CSRF checks (`parseCorsOrigins` normalizes trailing slashes safely without wildcard `*`).
  - Frontend contains only `VITE_API_URL` (no secrets); production runtime rejects missing `VITE_API_URL` instead of falling back to `localhost`.
