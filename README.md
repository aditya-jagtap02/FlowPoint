# FlowPilot

FlowPilot is a subscription-based website auditing SaaS platform built on the MERN stack.

> **Current Phase:** Foundation, MongoDB Atlas integration, Authentication/Authorization, Subscription & Billing (Phase 3.1), SSRF Security Layer (Phase 4A), and Website Management API (Phase 4B) are implemented. Website crawling, audit job scheduling/workers, AI recommendations, and website management UI are planned for subsequent phases.

## Project Overview

FlowPilot currently provides:
- Modular Express API + Mongoose persistence on MongoDB Atlas.
- User registration, login, session refresh with token rotation & reuse detection, logout, and password reset flows.
- Role-based access control (`user`, `admin`) and admin user-management endpoints.
- Subscription & billing system supporting **Free**, **Pro**, and **Business** plans using **Razorpay Orders API (Test Mode)** with manually renewable **30-day** paid periods (plus `MockBillingProvider` for local testing), signed raw-body webhooks, automatic reversion to Free on expiry, and downgrade website preservation.
- SSRF-protected URL validation, normalization, DNS pinning, and safe HTTP request layer (`ssrfGuard.js`).
- Authenticated Website CRUD, pause/resume, pagination/filtering, ownership isolation, and server-derived plan enforcement (`/api/websites`).
- React + Vite frontend with Tailwind CSS, in-memory access token storage, automatic single-flight refresh, protected/guest route guards, and billing management (`BillingPage`).

## Technology Stack

### Frontend (`client/`)
- **React** with **Vite** (JavaScript / JSX)
- **Tailwind CSS** (`@tailwindcss/vite`)
- **React Router DOM**
- **Axios**
- **Lucide React**

### Backend (`server/`)
- **Node.js** & **Express.js** (ES Modules)
- **MongoDB Atlas** & **Mongoose**
- **Razorpay SDK** (Test Mode Orders API) & `MockBillingProvider`
- **cheerio**, **node-cron**, **ipaddr.js**
- **bcryptjs**, **jsonwebtoken**, **cookie-parser**, **zod**, **express-rate-limit**, **helmet**, **dotenv**, **cors**

### Testing & Tooling
- **Node Test Runner** (`node --test`), **Supertest**, **mongodb-memory-server**
- **Nodemon**, **ESLint**, **Prettier**, **Concurrently**

## Installation

```bash
npm run install:all
```

## Environment Configuration

### Backend (`server/.env`)

Copy `server/.env.example` to `server/.env` and configure `PORT`, `MONGODB_URI`, `CLIENT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and billing variables (`BILLING_PROVIDER=mock` or `razorpay` with Test Mode keys).

### Frontend (`client/.env`)

Copy `client/.env.example` to `client/.env` (`VITE_API_URL=http://localhost:5000/api`).

## Creating the First Admin Account

```powershell
$env:ADMIN_NAME="FlowPilot Admin"
$env:ADMIN_EMAIL="admin@example.com"
$env:ADMIN_PASSWORD="StrongAdminPassword123"
npm --prefix server run seed:admin
```

## Development & Testing Commands

- `npm run dev` — Run both backend (`nodemon`) and frontend (`vite`) concurrently.
- `npm run dev:server` — Run only the backend development server.
- `npm run dev:client` — Run only the frontend development server.
- `npm run start` — Start the backend server with `node`.
- `npm run build` — Build the production frontend bundle (`client/dist`).
- `npm run lint` — Run ESLint across both `server/` and `client/`.
- `npm --prefix server test` — Run all backend authentication, billing, SSRF, website, crawler, analyzer, scoring, AI, and cross-module integration tests against isolated fixtures / `mongodb-memory-server`.
- `npm --prefix client test` — Run frontend Vitest + React Testing Library component, interceptor, and page integration tests.
- `npm run test:e2e` (also `test:e2e:ui`, `test:e2e:headed`) — Run Chromium Playwright browser E2E tests ([client/e2e/](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/client/e2e/)) against an isolated Vite dev server (`:5174`) and dedicated E2E Express fixture server (`server/scripts/e2eServer.js` on `:5005`) backed by ephemeral `MongoMemoryServer`, `BILLING_PROVIDER=mock`, `AI_PROVIDER=mock`, and deterministic `.e2e.example` crawl fixtures.

### CI Pipeline (`.github/workflows/ci.yml`)

GitHub Actions automatically runs on every `push` and `pull_request` targeting `main`:
1. **`verify` job:** Installs backend and frontend dependencies strictly from lockfiles (`npm ci`) with npm cache, runs backend and frontend ESLint, runs full backend tests (`mongodb-memory-server`) and frontend Vitest suites with mock providers, and builds the Vite production bundle.
2. **`e2e` job (`needs: verify`):** Installs Playwright Chromium + system deps, launches the isolated Vite + `e2eServer.js` stack (`NODE_ENV=test`, `FLOWPILOT_E2E_FIXTURE_MODE=true`), executes the full Chromium browser E2E suite, and uploads HTML reports + traces/screenshots (`client/playwright-report/`, `client/test-results/`) as artifacts on failure.

## Website Management API Endpoints (Phase 4B)

All `/api/websites` endpoints require authentication (`Authorization: Bearer <token>`) and strict user ownership:
- `GET /api/websites` — Paginated website list (`page`, `limit`, `status=active|paused`, `sortBy`, `sortOrder`).
- `POST /api/websites` — Add website (`name`, `url`); enforces plan website limit (`1` Free / `10` Pro / unlimited Business), SSRF validation, URL normalization, duplicate detection (`409`), and server-derived `auditFrequencyMinutes` (`1440` / `60` / `15`).
- `GET /api/websites/:id` — Fetch single owned website.
- `PATCH /api/websites/:id` — Edit `name` and/or `url` (re-runs SSRF validation and duplicate detection).
- `PATCH /api/websites/:id/pause` — Idempotently pause website and clear `nextAuditAt`.
- `PATCH /api/websites/:id/resume` — Recheck subscription/active-slot limits, derive plan audit interval, and set `nextAuditAt`.
- `DELETE /api/websites/:id` — Delete owned website and cascade-delete dependent `Audit` and `AuditPage` records while cancelling any active queued/running audit.
- `POST /api/websites/:id/audits` — Enqueue a manual website audit (`202 Accepted`); enforces authentication, website ownership, active subscription/website eligibility, duplicate-active-audit conflict protection (`409`), request rate limiting (`15 req / 15m`), and **per-plan manual daily quotas using a 24-hour fixed window anchored at the first manual audit** (`Free`: `2`, `Pro`: `20`, `Business`: `100`; `429` when exhausted, with duplicate `409` or failed enqueues refunded cleanly). Never runs crawling inline in the HTTP handler.

## Auditing, Crawling & Scoring Engine (Phase 4C)

- **Crawler (`server/services/crawler/`)**: Bounded same-origin BFS crawler (`maxPages=6`, `maxDepth=2`, concurrency `3`, `10s` per-request timeout, `45s` overall crawl budget, `5 MB` per-page HTML limit), honoring `robots.txt` rules (recording missing/unreachable `robots.txt` statuses in `crawlStats` while continuing public-origin HTML checks through `safeHttpRequest`) and bounded `sitemap.xml` discovery.
- **Analyzers (`server/services/analyzers/`)**: Cheerio-based HTML inspection covering SEO (titles, meta descriptions, canonicals including external/invalid checks, H1s, heading hierarchy, missing image `alt`, viewport, `html[lang]`, `noindex`, Open Graph, JSON-LD, cross-page duplicates, bounded SSRF-safe broken-link checks), HTML accessibility heuristics (with explicit color-contrast / non-WCAG caveats), and HTTP/HTML performance indicators (server response time, HTML size, external/blocking script/stylesheet/image tags, image dimensions, compression header observation — explicitly excluding fabricated Lighthouse or Core Web Vitals metrics).
- **Scoring & Storage (`server/services/scoring/`, `server/services/audits/auditService.js`, `Audit` / `AuditPage`)**: Weighted deterministic scoring (`45%` SEO, `30%` Accessibility, `25%` Performance) with `unavailable` measurement exclusion, execution-scoped `AuditPage` persistence (`executionId` / `winningExecutionId`), and `reconcileWebsiteAuditMetadata` crash recovery.

## Background Audit Queue, Workers & Scheduler (Phase 4D / 4D.2)

- **Persistent MongoDB Queue (`server/workers/auditQueueService.js`)**: Reuses the `Audit` collection (`uniq_active_audit_per_website` partial unique index prevents duplicate queued/running audits per website) with atomic `findOneAndUpdate` claiming, per-attempt `executionId` fencing tokens (`workerId`, `executionId`, `lockedAt`, `lockExpiresAt`, `heartbeatAt`, `attempts`, `maxAttempts`), and strict `executionId`-isolated `AuditPage` cleanup.
- **Workers (`server/workers/auditWorker.js`)**: Polls for due or lease-expired audits every `2s` (`30s` lease, `8s` heartbeat), rechecks live user/website/subscription eligibility immediately before staging and committing results, applies exponential backoff + jitter for transient failures (`5xx`, network/DNS timeouts) up to `3` attempts, and fails fast on non-retryable errors (`SSRF_*`, `4xx`, paused/deleted website, disabled user).
- **Multi-Instance Scheduler (`server/jobs/auditScheduler.js`)**: Uses `node-cron` (`* * * * *`) with a single coherent cycle clock coordinated across instances via MongoDB distributed lease (`SchedulerLock`, `50s` lease), runs bounded stale metadata recovery (`reconcileStaleWebsitesAuditMetadata`), promotes newly reactivated skipped websites (`promoteNewlyEligibleSkippedWebsites`), verifies lease ownership immediately prior to writes, applies `SKIP_BACKOFF_MINUTES` (`30m`) backoff to disabled/ineligible sites so they never starve healthy websites beyond `BATCH_LIMIT` (`50`), and enqueues active due websites according to live subscription plans (`Free` 24h normal, `Pro` 1h normal, `Business` 15m high priority).
- **Runtime Lifecycle (`server/services/audits/auditRuntime.js`)**: Automatically starts workers/scheduler after MongoDB connects when running `npm start` / `npm run dev` (set `ENABLE_AUDIT_WORKER=false` or `ENABLE_AUDIT_SCHEDULER=false` to disable independently) and drains cleanly on `SIGINT`/`SIGTERM`.

## Audit Read APIs & Dashboard Frontend (Phase 4E)

- **Audit History & Report APIs (`server/routes/auditRoutes.js`, `server/services/audits/auditReadService.js`)**:
  - `GET /api/audits` — Paginated audit history for the authenticated user (`page`, `limit`, `websiteId`, `status`, `startDate`, `endDate`, `sortOrder=asc|desc`) returning sanitized DTOs and website summaries.
  - `GET /api/audits/:id` — Full owned audit report including category scores, deductions/score explanation, crawl statistics, automated inspection scope notes, and winning-execution pages resolved strictly via `getWinningAuditPages` (`executionId: winningExecutionId`).
  - `GET /api/audits/:id/pages` — Paginated page-level inspection records restricted strictly to `winningExecutionId`, supporting `url`, `severity`, and `category` filters.
- **Dashboard Summary API (`server/routes/dashboardRoutes.js`)**:
  - `GET /api/dashboard/summary` — Real MongoDB-backed portfolio KPIs (`totalWebsites`, `activeWebsites`, `pausedWebsites`, `totalAudits`, `completedAudits`, `failedAudits`, `activeAudits`, `averageOverallScore`, `categoryAverages`, `totalIssuesDetected`), `recentAudits`, `websitesNeedingAttention`, and bounded opportunistic metadata reconciliation for stuck `'running'` sites.
- **Frontend Views (`client/src/pages/`)**:
  - `/dashboard` (`DashboardPage.jsx`) — Live KPI summary cards, category score bars, websites needing attention, and recent audit activity table integrated with the memory-token/cookie Axios client.
  - `/audits` (`AuditsPage.jsx`) — Filterable, paginated Audit History view linked to individual reports.
  - `/audits/:id` (`AuditReportPage.jsx`) — Audit Report view presenting overall/category scores, severity-grouped findings, score deductions, scope caveats (without fabricated metrics or AI advice), and paginated page-level issue drilldown.

## AI Recommendations Foundation & Engine (Phase 4E.1 / 4E.2)

- **Pluggable AI Provider Abstraction (`server/services/ai/`)**: Defines `AiProvider` base interface, `MockAiProvider` (offline deterministic output strictly grounded in supplied audit findings for tests/dev), `OpenAiProvider` (official `openai` Node.js SDK configured for `gpt-4o-mini` structured `json_schema` outputs with a 20s timeout and bounded output tokens), and `aiProviderFactory.js`.
- **Configuration (`server/config/env.js`, `server/.env.example`)**:
  - `NODE_ENV=test` defaults cleanly to `MockAiProvider` without requiring `OPENAI_API_KEY`; `development` also permits `AI_PROVIDER=mock` as default; `production` requires `AI_PROVIDER` to be set explicitly (failing startup cleanly if omitted, unsupported, or missing `OPENAI_API_KEY` when `AI_PROVIDER=openai`). Use `AI_MODEL=gpt-4o-mini`.
- **Prompt Builder & Output Validation (`server/services/ai/promptBuilderService.js`, `recommendationService.js`)**: Builds compact, delimiter-isolated (`<UNTRUSTED_AUDIT_DATA>`) prompts from up to `15` prioritized structured findings (without raw HTML or credentials), strips control/bidi characters, and validates every AI item against the verified audit's real `checkId`, `category`, `severity`, and `affectedPages` before persistence.
- **Caching, Concurrency & API Endpoints (`server/routes/auditRoutes.js`, `server/models/AiRecommendation.js`)**:
  - `GET /api/audits/:id/recommendations` — Returns cached or in-progress recommendations for owned completed audits with active Pro/Business AI eligibility (`403` Free/expired/downgraded, `404` unowned, `409` incomplete audit). Never triggers AI generation automatically.
  - `POST /api/audits/:id/recommendations` (`{ regenerate?: boolean }`) — Uses unique `{ audit, auditExecutionId }` indexing plus lease-based `activeGenerationLock` to deduplicate concurrent requests, recover crashed locks cleanly, preserve prior `'ready'` results on failed regeneration, and track `generationCount` and `tokenUsage`. Cascade-deleted when a monitored website is removed.

- **Frontend AI Insights Integration (Phase 4E.3)**:
  - `/audits/:id` (`AuditReportPage.jsx`) integrates `AiInsightsSection`, `AiRecommendationList`, and `AiRecommendationCard` (`client/src/components/ai/`) alongside `aiRecommendationService.js` using FlowPilot's existing cookie/memory-token Axios client (`api.js`).
  - Free-plan accounts see an inline upgrade card linking to `/billing` without firing unnecessary AI requests (with HTTP `403` server enforcement handled identically as a fallback).
  - Completed audits for active Pro and Business users display cached `ready` recommendations immediately, provide explicit `Generate Recommendations` and confirmation-gated `Regenerate` controls (preserving prior ready recommendations if regeneration fails), support bounded `3s` polling (`MAX_POLL_ATTEMPTS = 12`) with `Check Status` fallback for `generating` / `409` conflicts, expand structured `Implementation Guidance` accordions cleanly, and allow clicking Affected Pages to filter the Page-Level Results section.
  - Note: The backend Phase 4E.2 `AiRecommendation` DTO tracks `generationCount` and enforces per-plan caps (`5` Pro / `15` Business) with HTTP `429`, without returning `maxGenerations` or remaining quota counts; the UI displays actual `generationCount` and clear `429` messaging without guessing quota totals.

## Deployment & Reliability Hardening (Phase 5A.1)

- **Reverse Proxy (`server/app.js`)**: Configures `app.set('trust proxy', 1)` assuming a single reverse-proxy hop (Render ingress load balancer) so `req.ip` and `express-rate-limit` identify client IPs accurately without trusting spoofed multi-hop `X-Forwarded-For` headers.
- **Admin Query Validation (`GET /api/admin/users`)**: Enforces strict Zod validation (`listUsersQuerySchema`: `page`, `limit <= 100`, `search`, `status=active|disabled`, `sortBy`, `sortOrder`) via `validateQuery`.
- **Frontend Auth, Billing & Report Resilience (`client/src/`)**: Preserves retry error statuses/codes outside the Axios 401 refresh `try/catch` (`api.js`), distinguishes pollable (`AI_GENERATION_IN_PROGRESS`, `AI_GENERATION_CONFLICT`) from non-pollable (`AUDIT_NOT_COMPLETED`, `AUDIT_EXECUTION_UNAVAILABLE`) HTTP `409` responses, separates subscription load errors from Free-plan gating, hardens Razorpay checkout modal lifecycle events (`handler`, `payment.failed`, `modal.ondismiss`), debounces report page URL filtering (`300ms`), and supports retrying failed audits cleanly from `/audits/:id`.

## Production Deployment Architecture (Phase 6 — Render + Vercel + MongoDB Atlas)

- **Backend ([render.yaml](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/render.yaml)):** Deploys `server/` (`buildCommand: npm ci`, `startCommand: npm start`, `healthCheckPath: /api/health`) binding to `process.env.PORT` after `connectDB(env.MONGODB_URI)`. Requires explicit `NODE_ENV=production`, `AI_PROVIDER`, and `BILLING_PROVIDER` (failing fast instead of falling back silently to `mock`), sets `app.set('trust proxy', 1)`, normalizes trailing slashes in `CLIENT_URL`, and uses `COOKIE_SAMESITE=none` + `secure: true` for cross-origin Vercel refresh cookies.
- **Frontend ([client/vercel.json](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/client/vercel.json) & [vercel.json](file:///c:/Users/yoges/OneDrive/Desktop/FlowPilot/vercel.json)):** Supports Vercel `Root directory: client` deployments via `client/vercel.json` (`npm ci` -> `npm run build` -> `dist`) as well as repo-root deployments via root `vercel.json` (`npm --prefix client ci` -> `npm --prefix client run build` -> `client/dist`), configures SPA fallback rewrites (`/(.*) -> /index.html`), and requires `VITE_API_URL` in production (`resolveApiBaseUrl` forbids any `localhost` fallback when `import.meta.env.PROD` is true).
