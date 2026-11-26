# Architectural Decisions — FlowPilot

This document records the core technical decisions, rationale, and trade-offs made in **FlowPilot**.

## 1. Frontend: React + Vite (JavaScript / JSX)

- **Why React + Vite:** Vite provides near-instant HMR, fast ES-module local development, and optimized production bundles with minimal configuration.
- **Tailwind CSS (`@tailwindcss/vite`):** Integrates directly as a Vite plugin without legacy PostCSS boilerplate.
- **Trade-offs:** Static type checking is absent compared to TypeScript; mitigated with modular boundaries, ESLint rules, and clear API service contracts.

## 2. Backend: Express.js + MongoDB (Mongoose)

- **Why Express.js:** Explicit middleware pipeline supporting a layered `routes -> validators/middleware -> controllers -> services -> models` architecture.
- **Why MongoDB Atlas + Mongoose:** Flexible document schemas suit upcoming audit snapshots and recommendations, while Mongoose provides schema validation, pre-save hooks, and TTL indexes.
- **Fail-Fast Startup:** Express binds its listening port only after `connectDB` verifies MongoDB connectivity and `env.js` validates required secrets.

## 3. Authentication Strategy & Token Lifecycle

- **Dual-Token Architecture:** Short-lived `HS256` access JWT (15m, kept strictly in React memory) and MongoDB-backed refresh JWT (7d, `HttpOnly` cookie scoped to `/api/auth`, SHA-256 `tokenHash`).
- **Rotation & Reuse Detection:** Single-flight frontend refresh prevents React `<StrictMode>` / concurrent-401 collisions; replaying a rotated token revokes the entire `familyId`.
- **Password Reset:** Single-use SHA-256 hashed opaque tokens (15m TTL), atomic claim on reset, revokes all active refresh tokens, dev-only mocked email logging.

## 4. Subscription Plans & Billing Model (Manual 30-Day Orders)

- **Centralized Plan Source of Truth:** `server/config/plans.js` defines `FREE` (1 website, 24h audits, AI off, normal priority), `PRO` (10 websites, 1h audits, AI on, normal priority), and `BUSINESS` (unlimited websites, 15m audits, AI on, high priority). Frontend consumes plans and `tierOrder` from `GET /api/billing/plans` without duplicating limits.
- **Razorpay Orders API (No Automatic Recurring Billing):** FlowPilot uses **Razorpay Orders API** (`createOrder`) with manually renewable **30-day** paid periods rather than Razorpay Subscriptions API.
- **Provider Abstraction (`BillingProvider`):** `RazorpayProvider` (Test Mode) and `MockBillingProvider` implement a shared interface behind `providerFactory.js`.

## 5. Payment Recovery, Webhook Idempotency & Lifecycle Synchronization

- **Recoverable Payment State:** Failed signature attempts or `payment.failed` webhooks leave `Payment` recoverable (`pending | failed -> captured`); `captured` never reverts to `failed`.
- **Raw Body Webhook Verification:** `/api/billing/webhook` uses `express.raw({ type: 'application/json' })` before `express.json()` and handles `payment.captured` and `payment.failed` only.
- **Idempotent Expiry Reversion & Cancellation Grace:** Cancelled paid subscriptions retain entitlements until `currentPeriodEnd`; expired subscriptions atomically revert to `FREE` (`status: 'active'`) and run `enforceWebsiteLimitOnDowngrade()`.

## 6. Downgrade Policy & Website Scheduling Synchronization

- **Data Preservation:** Downgrading or expiring never deletes websites, audit history, or reports. All websites remain in MongoDB.
- **Automatic Pausing & Selection:** `enforceWebsiteLimitOnDowngrade()` keeps active sites within limit, pauses excess sites (`pausedReason: 'plan_downgrade_limit'` or `'subscription_expired'`, `nextAuditAt: null`), and synchronizes `auditFrequencyMinutes` across both active and paused sites.
- **Upgrade & Selection Sync:** `activatePaidSubscription` / `syncActiveWebsitesOnPlanUpgrade` updates `auditFrequencyMinutes` across active sites, initializes `nextAuditAt` when `null` (preserving valid existing schedules), and reactivates downgrade/expiry-paused sites up to plan capacity without touching user-paused sites (`user_paused`). `selectActiveWebsiteForUser` clears `nextAuditAt: null` on displaced sites and sets `auditFrequencyMinutes` + `nextAuditAt` on the chosen active site.

## 7. SSRF Guard, URL Normalization & Safe Request Strategy (Phase 4A)

- **URL Normalization Policy (`parseAndNormalizeUrl`):** Enforces `http:`/`https:`, rejects embedded credentials and non-default ports (`80`/`443` only), lowercases hostnames and strips trailing dots, removes `#fragments`, normalizes root empty path to `/` and strips redundant trailing slashes on non-root paths, while preserving meaningful paths and query parameters.
- **DNS Pinning Strategy (`resolveAndPinHost` + `createPinnedLookup`):** Resolves all DNS records, validates every IP via `ipaddr.js`, and pins the validated IP inside `http.Agent`/`https.Agent` (`keepAlive: false`).
- **Redirect Validation Strategy (`safeHttpRequest`):** Disables automatic redirects (`maxRedirects: 0`), manually resolving up to `5` hops, blocking redirect loops, and re-validating every hop.

## 8. Concurrency-Safe Per-User Quota Serialization (Phase 4B.1)

- **Strategy (`server/utils/quotaLock.js`):** Rather than relying on a process-local JS mutex (unsafe across multiple instances) or MongoDB multi-document transactions (unsupported on standalone `mongod` test environments), FlowPilot serializes per-user website quota mutations (`createWebsite`, `resumeWebsite`, `selectActiveWebsiteForUser`, `changeSubscriptionPlan`, `synchronizeSubscriptionExpiration`, and `activatePaidSubscription`) using an **atomic MongoDB lease lock** (`websiteQuotaLock: { token, expiresAt }`) stored on the user's `Subscription` document:
  1. **Isolation:** Different users lock distinct `Subscription` documents and never block each other.
  2. **Atomic Acquisition:** `Subscription.findOneAndUpdate` acquires the lock only when `token` is `null` or `expiresAt <= now`, writing a fresh UUID `token` and a 15-second lease `expiresAt`.
  3. **Crash Recovery & Stale-Owner Safety:** Crashed processes automatically release the lock after the 15s lease expires. `releaseUserQuotaLock` filters on `{ user, 'websiteQuotaLock.token': lock.token }` so an expired owner can never unset a newer owner's lock.
  4. **Pre-Write Lease Verification:** `assertQuotaLockHeld` verifies the token is still active and unexpired immediately prior to committing `Website.create()` or `website.save()`.
  5. **Guaranteed Cleanup:** `withUserWebsiteQuotaLock` releases the lock in `finally`, ensuring failed URL/SSRF validations or DB errors never leave permanent quota reservations.
- **Limitations & Trade-Offs:**
  - Competing requests for the *same* user poll with 20–45ms jittered backoff for up to 12s (`409` if contention exceeds timeout); acceptable because single-user concurrent website creation/resume is low-frequency.
  - Because standalone MongoDB lacks multi-document transactions, an unexpected process kill between `assertQuotaLockHeld` and `Website.create` relies on the 15s lease TTL rather than transaction rollback. If deployed on a multi-node replica set with heavy lock contention, this helper can be upgraded to `session.withTransaction()` or Redis Redlock behind the same `withUserWebsiteQuotaLock` boundary.

## Phase 4C — Website Crawler, Analyzers & Weighted Scoring

- **Cheerio Static Analysis vs. Headless Browser:** Phase 4C uses Cheerio + Node HTTP/TLS through `safeHttpRequest` instead of Playwright/Lighthouse so audits remain lightweight and strictly protected by SSRF DNS-pinning. Consequently, computed color contrast, JavaScript-rendered DOM mutations, and browser Core Web Vitals (`LCP`, `CLS`, `INP`, `FCP`, `TBT`) are omitted and surfaced explicitly in `manualReviewNotes`.
- **Robots.txt Failure Handling:** If `/robots.txt` returns `404`, `5xx`, or a transient timeout (`unreachable`), `crawlStats.robotsTxtStatus` records the exact failure state (`not_found`, `http_error`, `unreachable`) and the crawl continues against public pages (which remain individually protected by `safeHttpRequest`). If `/robots.txt` explicitly succeeds with `Disallow` rules, matching paths are skipped without consuming `maxPages` budget.
- **Scoring Methodology & Weights:** Overall score uses weighted categories (`45%` SEO, `30%` Accessibility, `25%` Performance). Within each category, explicit check families sum strictly to `100`:
  - **SEO (100):** `title` (15), `meta_description` (13), `h1` (12), `canonical` (9), `broken_links` (14), `duplicate_title` (7), `duplicate_meta_description` (6), `img_alt` (6), `heading_hierarchy` (4), `viewport` (4), `html_lang` (4), `noindex` (2), `open_graph` (2), `robots_txt` (1), `sitemap` (1).
  - **Accessibility (100):** `img_alt` (18), `html_lang` (15), `button_name` (15), `form_label` (15), `page_title` (12), `link_name` (8), `heading_hierarchy` (5), `empty_heading` (4), `viewport` (4), `table_headers` (2), `iframe_title` (2).
  - **Performance (100):** `response_time` (35), `html_size` (25), `render_blocking_scripts` (20), `excessive_scripts` (10), `excessive_stylesheets` (5), `images_missing_dimensions` (5). `safeHttpRequest` advertises `Accept-Encoding: gzip, deflate, br` and tracks wire bytes vs bounded decompressed bytes (`MAX_HTML_WIRE_BYTES` = 5 MB, `MAX_HTML_DECOMPRESSED_BYTES` = 8 MB), allowing the analyzer to distinguish enabled compression (`measured`), uncompressed responses (`not_detected`), and unverifiable encodings (`not_verifiable`).
  - Check families group related checks so single underlying issues or duplicate findings do not double-penalize a category, and performance measurements flagged `unavailable` are excluded from the category denominator rather than counted as passing.
- **No Raw HTML Persistence:** `AuditPage` persists extracted titles, HTTP metadata, structured findings, and asset counts while discarding raw `bodyText` HTML after analysis.
- **Phase 4D Contract:** `runWebsiteAudit({ userId, websiteId, triggerType }, deps)` and `executeClaimedAudit({ audit, workerId, ownershipGuard }, deps)` encapsulate audit execution, scoring, `AuditPage` persistence, and `Website` summary synchronization.

## Phase 4D & 4D.2 — MongoDB Audit Queue, Execution Fencing, Manual Quotas & Distributed Scheduler

- **MongoDB Queue vs. Redis/BullMQ:** FlowPilot uses the existing MongoDB `Audit` collection as a persistent queue (`status: queued|running|completed|failed|cancelled`) paired with the `uniq_active_audit_per_website` partial unique index and atomic `findOneAndUpdate` claiming. This preserves single-datastore operational simplicity while supporting atomic claiming, crash recovery, and priority ordering.
- **Execution-Scoped Worker Fencing & Stale-Worker Isolation (`executionId`):**
  - Every `claimNextAuditJob` generates a unique `executionId` (`exec-<uuid>`) stored on `Audit`.
  - Every staged `AuditPage` is stamped with that attempt's `executionId` and protected by unique compound index `{ audit: 1, executionId: 1, url: 1 }` (`uniq_page_url_per_execution`).
  - `commitCompletedAudit` stages pages isolated by `executionId`, runs an atomic `Audit.findOneAndUpdate({ _id, status: 'running', workerId, executionId, lockExpiresAt: { $gt: completedAt } }, { $set: { winningExecutionId: executionId, status: 'completed', ... } })`, and **only** deletes `{ audit, executionId: { $ne: executionId } }` on win (or **only** `{ audit, executionId }` on ownership loss). A stale worker can never delete or overwrite a winning worker's `AuditPage`s.
  - `getWinningAuditPages` queries strictly `{ audit, executionId: audit.winningExecutionId }`.
  - `reconcileWebsiteAuditMetadata` and bounded automatic `reconcileStaleWebsitesAuditMetadata` (run periodically by the scheduler) repair `Website` metadata idempotently if a crash occurs strictly after `Audit` commit and before `Website.findOneAndUpdate`, using only `winningExecutionId` pages and never letting older audits overwrite newer audits.
  - Conditional `Website` updates guard on `{ _id, status: 'active' }` and `latestAuditQueuedAt <= audit.queuedAt` (plus `$nor: [{ latestAudit: audit._id, latestAuditStatus: { $in: ['completed', 'failed'] } }]`), preventing stale `'running'`/`'completed'`/`'failed'` overwrites from older audits or updates to paused/deleted websites.
- **Manual Audit Quota Policy (`plans.js` / `queueManualWebsiteAudit`):**
  - Scheduled frequencies (`24h` Free, `1h` Pro, `15m` Business) remain decoupled from on-demand manual triggers so users can re-test fixes immediately within explicit account limits using a **24-hour fixed window anchored at the first manual audit**: **Free: `2`**, **Pro: `20`**, **Business: `100`** (`429 MANUAL_AUDIT_QUOTA_EXCEEDED`).
  - Enforced via single-statement atomic conditional updates on `Subscription.manualAuditUsage` (`windowStart`, `count`), pre-checked for active duplicates (`409`), and safely refunded on duplicate/enqueue errors (`refundManualAuditQuota` scoped to `windowStart` so newer windows cannot be decremented).
- **Scheduler Starvation Prevention, Reactivation & Lease Consistency (`auditScheduler.js`):**
  - Disabled-user or ineligible-subscription due websites are skipped AND advanced forward by `SKIP_BACKOFF_MINUTES` (`30m`) with `schedulerSkippedAt` marked under active scheduler lease verification so they never pin the top `BATCH_LIMIT` (`50`) slots.
  - Re-enabling a user (`adminService.updateUserStatus`), activating/upgrading a subscription (`syncActiveWebsitesOnPlanUpgrade`), or periodic bounded recovery (`promoteNewlyEligibleSkippedWebsites`) clears `schedulerSkippedAt` and restores `nextAuditAt` immediately so previously skipped sites do not wait out the backoff delay.
  - Cycles maintain a coherent `getCycleNow()` clock base and re-verify `SchedulerLock` ownership immediately before both `enqueueAuditJob` and `Website.updateOne`. Enqueue failures do not advance `nextAuditAt`.
- **Phase 4B.1 Quota-Lock Hardening & MongoDB Deployment Requirements:**
  - External DNS validation in `createWebsite` now runs *before* `withUserWebsiteQuotaLock` so slow DNS never consumes lease TTL.
  - `pauseWebsite` and `cancelUserSubscription` are now serialized via `withUserWebsiteQuotaLock`.
  - `resumeWebsite` uses atomic forward transitions (`status: 'paused'`, `quotaRevision`), per-operation `lastQuotaTransitionToken` values, and conditional rollbacks matching both `quotaRevision` and `lastQuotaTransitionToken` so a stale expired-lock rollback can never overwrite a subsequent concurrent activation or plan transition.
  - `createWebsite` enforces minimum lease remaining headroom (`assertQuotaLockHeld`) and performs post-write lock-ownership + quota-count verification with compensating deletion scoped to `{ _id: created._id, user }` if the lock expired mid-write.
  - *Remaining Standalone MongoDB Limitation:* On standalone `mongod` topologies (local dev / `MongoMemoryServer`), cross-collection operations across `Subscription`, `Website`, `Audit`, and `AuditPage` cannot execute inside multi-document ACID transactions. While `executionId` fencing, `quotaRevision`/`lastQuotaTransitionToken` rollbacks, `latestAuditQueuedAt` metadata fencing, and `reconcileStaleWebsitesAuditMetadata` prevent silent corruption and enable repair, true ACID isolation requires MongoDB replica-set transactions (MongoDB Atlas) plus Redis for shared multi-instance rate limiting.
- **Phase 4E Read APIs, Page Drilldown & Honest UI Boundaries (`auditReadService.js`, `Audit.js`, `client/src/pages/`):**
  - Read queries reuse `getWinningAuditPages` and `reconcileWebsiteAuditMetadata` directly from `auditService.js` instead of reimplementing persistence or reconciliation logic, keeping worker-fencing guarantees intact across `/api/audits`, `/api/audits/:id`, `/api/audits/:id/pages`, and `/api/dashboard/summary`.
  - Added compound `Audit` indexes (`{ user: 1, status: 1, createdAt: -1 }` and `{ user: 1, website: 1, createdAt: -1 }`) so user-scoped audit history filters and dashboard aggregations remain index-backed as audit volume grows.
  - Paginated page-level inspection (`/api/audits/:id/pages`) enforces strict `winningExecutionId` isolation and filters in MongoDB on `{ audit, executionId, url, 'findings.severity', 'findings.category' }` rather than mixing or leaking transient attempt records.
  - `GET /api/dashboard/summary` caps opportunistic stale-metadata reconciliation to at most `5` running websites per request so dashboard reads never trigger unbounded synchronous repair work.
  - The frontend Audit Report UI intentionally displays deterministic analyzer findings, deductions, and automated inspection scope limitations rather than placeholder Lighthouse metrics or fabricated AI recommendations.
- **Phase 4E.1 AI Provider Abstraction & Data Model (`server/services/ai/`, `AiRecommendation.js`):**
  - Modeled after FlowPilot's `BillingProvider` / `providerFactory` design: `AiProvider` isolates external LLM integrations (`OpenAiProvider` using `openai` SDK strict `json_schema` structured outputs on `gpt-4o-mini`, replaceable with other providers later) from `MockAiProvider` so CI/automated tests execute deterministically without external keys or network calls.
  - AI recommendations are strictly advisory, grounded in existing deterministic findings (`findingRef`/`checkId`), and never alter `Audit.overallScore` or `categoryScores`.
  - `AiRecommendation` keys uniqueness per `{ audit: 1, auditExecutionId: 1 }` and omits raw HTML, prompts, and keys from persistence, ensuring website deletion (`cleanupWebsiteDependents`) cascades to remove AI records.
  - Production startup fails fast if `AI_PROVIDER` is omitted (`validateAiConfig` / `createAiProvider` never silently fall back to `MockAiProvider` in production) or if `AI_PROVIDER=openai` lacks `OPENAI_API_KEY`.
  - Phase 4E.2 relationship-integrity enforcement (`recommendationService.js`): every `GET`/`POST /api/audits/:id/recommendations` call verifies `User.isActive`, owned `Audit.findOne({ _id, user })`, matching `Website.exists({ _id: audit.website, user })`, live unexpired Pro/Business subscription eligibility (`requireAiAccess` + service check), `audit.status === 'completed'`, and `Boolean(audit.winningExecutionId)`.
  - On-demand generation uses unique `{ audit, auditExecutionId }` plus a `45s` `activeGenerationLock` lease instead of running AI during scheduled cron crawls: concurrent `POST` requests execute at most one provider call, crashed locks recover cleanly on lease expiry, failed regenerations preserve previous `'ready'` recommendations intact, and Pro vs. Business regeneration budgets (`5` vs. `15` per audit execution) cap repeated spend without altering plan prices.
- **Phase 4E.3 Frontend AI Insights Integration (`client/src/components/ai/`, `AuditReportPage.jsx`):**
  - Renders `AiInsightsSection` cleanly between Audit Metadata and Findings by Severity on `/audits/:id` using `getSubscriptionRequest()` plus `GET`/`POST /api/audits/:id/recommendations` via `api.js` (no `localStorage`/`sessionStorage`, no HTML injection/`dangerouslySetInnerHTML`).
  - Uses bounded `3s` polling (`MAX_POLL_ATTEMPTS = 12`) cleaned up via `AbortController` and `clearTimeout` on unmount or audit navigation, transitioning to a manual `Check Status` control if generation runs longer.
  - Uses an inline accessible `Confirm Regenerate` / `Cancel` disclosure rather than `window.confirm()`, preserves previously loaded `'ready'` recommendations when a regeneration attempt fails, and keeps backend DTO contracts untouched (reporting actual `generationCount` while surfacing server `429` messages rather than hardcoding `maxGenerations` on the client).
- **Phase 5A.1 Integration & Reliability Hardening (`api.js`, `AiInsightsSection.jsx`, `BillingPage.jsx`, `AuditReportPage.jsx`, `server/app.js`):**
  - Keeps retried Axios requests outside the 401 refresh `try/catch` boundary (`api.js`) so non-auth retry errors (`403`/`404`/`409`/`429`/`500`) and cancellations never revoke valid refreshed sessions, while preserving `status`, `code`, `name`, and `isCanceled`.
  - Operational 4xx domain error codes (`errorMiddleware.js`) are exposed safely on `<500` responses so `AiInsightsSection.jsx` only polls `GET` on active-generation conflicts (`AI_GENERATION_IN_PROGRESS`, `AI_GENERATION_CONFLICT`) and never masks transient subscription failures as Free-plan gating.
  - Assumes single-hop reverse proxy ingress (`app.set('trust proxy', 1)`) for Render production compatibility; `BillingPage.jsx` keeps `busyAction` locked throughout non-blocking `rzp.open()` until `handler` (guarded against double invocation), `payment.failed`, or `modal.ondismiss`.
- **Phase 5A.2 Disabled-User Webhook Policy & CI Reliability (`SubscriptionService.js`, `.github/workflows/ci.yml`):**
  - *Policy for valid payment webhooks on disabled users (`isActive: false`):* A valid `payment.captured` webhook settles the `Payment` (`status: 'captured'`) and updates the `Subscription` entitlement term (`plan`, `currentPeriodStart`, `currentPeriodEnd`, `status: 'active'`) so billing and payment ledgers never diverge or falsely drop collected funds. However, `syncActiveWebsitesOnPlanUpgrade` preserves `schedulerSkippedAt` and refuses to unpause websites while `isUserActive` is false, and existing `isActive: false` barriers across auth, refresh, billing routes, manual audits, AI generation, workers, and scheduler prevent the disabled user from regaining access. `WebhookEvent` deduplication and idempotent `Payment` state prevent duplicate payment processing if an admin later re-enables the account.
  - `.github/workflows/ci.yml` uses `npm ci` + npm cache + explicit isolated mock test env vars and executes backend ESLint, frontend ESLint, full backend Node tests (`mongodb-memory-server`), full frontend Vitest suite, and Vite build on `main` pushes and PRs.
  - *Honest limitations:* CI runs against mock billing/AI providers, in-memory `MongoMemoryServer`, and `jsdom`; real browser session/cookie flows (Playwright) and live deployment configs (Vercel/Render) remain outside Phase 5A.2 scope.
- **Phase 5A.3 Playwright Browser E2E Architecture (`client/playwright.config.js`, `client/e2e/`, `server/scripts/e2eServer.js`):**
  - Orchestrates real React + Vite (`:5174`) and Express + Mongoose + Worker (`:5005`) via Playwright `webServer` (`workers: 1`, Chromium project) using isolated `MongoMemoryServer`, `BILLING_PROVIDER=mock`, and `AI_PROVIDER=mock`.
  - To run full audit-to-AI browser flows without weakening `ssrfGuard.js`, `e2eServer.js` injects existing crawl/DNS DI hooks (`app.locals.ssrfDnsLookup` + `workerOptions.crawlDeps`) strictly for `.e2e.example` fixture domains while leaving private/loopback/metadata/port blocking active.
  - Gated `e2e` CI job behind `verify` (`needs: verify`) using Chromium only (`--with-deps chromium`) to keep PR/push CI feedback practical, uploading Playwright HTML reports and traces on failure.
- **Phase 6 Production Fail-Closed Env & Cross-Origin Deployment (`server/config/env.js`, `client/src/services/api.js`, `render.yaml`, `vercel.json`):**
  - `validateBillingConfig` mirrors `validateAiConfig` by throwing in `NODE_ENV=production` if `BILLING_PROVIDER` is omitted rather than silently defaulting to `mock`; `parseCorsOrigins` strips trailing slashes from `CLIENT_URL`.
  - `client/src/services/api.js#resolveApiBaseUrl` fails fast in production builds (`import.meta.env.PROD`) when `VITE_API_URL` is omitted instead of falling back to `http://localhost:5000/api`.
  - Both [vercel.json](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/vercel.json) (repo-root deploys: `npm --prefix client ci` -> `client/dist`) and [client/vercel.json](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/client/vercel.json) (`Root directory: client` deploys: `npm ci` -> `dist`) are kept in sync with `framework: "vite"` and SPA fallback rewrites so `client/package-lock.json` works cleanly in either Vercel root-directory mode.
