import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Info,
  RefreshCw,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { AiInsightsSection } from '../components/ai/AiInsightsSection';
import { ScoreRing } from '../components/audits/ScoreRing';
import { AuditStatusBadge, SeverityBadge } from '../components/audits/StatusBadge';
import {
  getAuditDetailRequest,
  getAuditPagesRequest,
} from '../services/auditService';
import { getSubscriptionRequest } from '../services/billingService';
import { triggerWebsiteAuditRequest } from '../services/websiteService';
import {
  formatBytes,
  formatDateTime,
  formatDurationMs,
  getScoreTextClass,
} from '../utils/formatters';

const describeOverallHealth = (score) => {
  if (score === null || score === undefined) {
    return 'Score will be calculated once automated inspection finishes.';
  }
  if (score >= 85) {
    return 'Strong overall site health. Review minor recommendations below to polish remaining pages.';
  }
  if (score >= 65) {
    return 'Moderate site health with actionable SEO, accessibility, or response improvements available.';
  }
  return 'Low health score detected. Prioritize resolving critical findings listed below first.';
};

export default function AuditReportPage() {
  const { id } = useParams();
  const [audit, setAudit] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const [pageFilters, setPageFilters] = useState({
    url: '',
    severity: '',
    category: '',
    page: 1,
    limit: 6,
  });
  const [urlInput, setUrlInput] = useState('');
  const [pagesData, setPagesData] = useState({
    pages: [],
    pagination: { page: 1, limit: 6, total: 0, pages: 0 },
  });
  const [isPagesLoading, setIsPagesLoading] = useState(false);
  const [pagesError, setPagesError] = useState('');
  const [subscriptionData, setSubscriptionData] = useState(null);
  const [subscriptionError, setSubscriptionError] = useState('');
  const [isSubscriptionLoading, setIsSubscriptionLoading] = useState(true);
  const [isRetryingAudit, setIsRetryingAudit] = useState(false);
  const [retryAuditError, setRetryAuditError] = useState('');
  const [retriedAudit, setRetriedAudit] = useState(null);
  const pageResultsSectionRef = useRef(null);

  const loadAuditDetail = useCallback(
    async (signalRef = { cancelled: false }) => {
      setIsLoading(true);
      setError('');
      try {
        const res = await getAuditDetailRequest(id);
        if (!signalRef.cancelled) {
          setAudit(res.audit);
        }
      } catch (err) {
        if (!signalRef.cancelled) {
          setError(err.message || 'Unable to load audit report.');
        }
      } finally {
        if (!signalRef.cancelled) {
          setIsLoading(false);
        }
      }
    },
    [id]
  );

  const loadAuditPages = useCallback(
    async (activeFilters, signalRef = { cancelled: false }) => {
      setIsPagesLoading(true);
      setPagesError('');
      try {
        const res = await getAuditPagesRequest(id, activeFilters);
        if (!signalRef.cancelled) {
          setPagesData({
            pages: res.pages || [],
            pagination: res.pagination || { page: 1, limit: 6, total: 0, pages: 0 },
          });
        }
      } catch (err) {
        if (!signalRef.cancelled) {
          setPagesError(err.message || 'Unable to load crawled page results.');
        }
      } finally {
        if (!signalRef.cancelled) {
          setIsPagesLoading(false);
        }
      }
    },
    [id]
  );

  const loadSubscription = useCallback(async (signalRef = { cancelled: false }) => {
    setIsSubscriptionLoading(true);
    setSubscriptionError('');
    try {
      const res = await getSubscriptionRequest();
      if (!signalRef.cancelled) {
        setSubscriptionData(res);
      }
    } catch (err) {
      if (!signalRef.cancelled) {
        setSubscriptionData(null);
        setSubscriptionError(err.message || 'Unable to verify your subscription plan.');
      }
    } finally {
      if (!signalRef.cancelled) {
        setIsSubscriptionLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const signalRef = { cancelled: false };
    loadAuditDetail(signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [loadAuditDetail]);

  useEffect(() => {
    const signalRef = { cancelled: false };
    loadSubscription(signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [loadSubscription]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPageFilters((prev) =>
        prev.url === urlInput ? prev : { ...prev, url: urlInput, page: 1 }
      );
    }, 300);

    return () => clearTimeout(timer);
  }, [urlInput]);

  const handleFilterPageFromAi = useCallback((url) => {
    if (!url) return;
    setUrlInput(url);
    setPageFilters((prev) => ({
      ...prev,
      url,
      page: 1,
    }));
    pageResultsSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }, []);

  const handleRetryFailedAudit = async () => {
    const websiteId = audit?.website?.id;
    if (!websiteId || isRetryingAudit) {
      return;
    }

    setIsRetryingAudit(true);
    setRetryAuditError('');
    setRetriedAudit(null);
    try {
      const res = await triggerWebsiteAuditRequest(websiteId);
      setRetriedAudit(res.audit || null);
    } catch (err) {
      setRetryAuditError(err.message || 'Unable to queue retry audit.');
    } finally {
      setIsRetryingAudit(false);
    }
  };

  useEffect(() => {
    if (!audit || audit.status !== 'completed') {
      return undefined;
    }
    const signalRef = { cancelled: false };
    loadAuditPages(pageFilters, signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [audit, pageFilters, loadAuditPages]);

  const groupedFindings = useMemo(() => {
    const groups = { critical: [], warning: [], info: [] };
    for (const item of audit?.findings || []) {
      if (groups[item.severity]) {
        groups[item.severity].push(item);
      } else {
        groups.info.push(item);
      }
    }
    return groups;
  }, [audit]);

  const updatePageFilter = (key, value) => {
    setPageFilters((prev) => ({
      ...prev,
      [key]: value,
      page: key === 'page' ? value : 1,
    }));
  };

  if (isLoading && !audit) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-slate-200" />
        <div className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white" />
      </div>
    );
  }

  if (error && !audit) {
    return (
      <div className="space-y-4">
        <Link
          to="/audits"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-600 hover:text-indigo-700"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Audit History</span>
        </Link>
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-red-900">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <h2 className="font-semibold">Audit Report Unavailable</h2>
              <p className="mt-1 text-sm text-red-700">{error}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const summary = audit.summary || {};
  const crawlStats = audit.crawlStats || {};
  const manualNotes = summary.manualReviewNotes || [];
  const recommendations = summary.topRecommendations || [];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link
            to="/audits"
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Audit History</span>
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold text-slate-900">
              {audit.website?.name || 'Website Audit Report'}
            </h1>
            <AuditStatusBadge status={audit.status} />
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
            <span>{audit.targetUrl}</span>
            <a
              href={audit.targetUrl}
              target="_blank"
              rel="noreferrer"
              className="text-slate-400 hover:text-slate-600"
              aria-label="Open target website"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadAuditDetail()}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh Report</span>
        </button>
      </div>

      {audit.status === 'failed' && audit.error && (
        <div className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="font-semibold">
                Audit did not complete cleanly ({audit.error.code || 'ERROR'})
              </p>
              <p className="mt-1 text-red-700">{audit.error.message}</p>
            </div>
            {audit.website?.id && (
              <button
                type="button"
                onClick={handleRetryFailedAudit}
                disabled={isRetryingAudit}
                className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg bg-red-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRetryingAudit ? 'animate-spin' : ''}`} />
                <span>{isRetryingAudit ? 'Queueing retry...' : 'Retry Audit'}</span>
              </button>
            )}
          </div>

          {retryAuditError && (
            <div
              role="alert"
              className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs text-red-800"
            >
              {retryAuditError}
            </div>
          )}

          {retriedAudit && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
            >
              <span>
                A new audit has been queued for{' '}
                <strong>{audit.website?.name || 'this website'}</strong>.
              </span>
              {retriedAudit.id && (
                <Link
                  to={`/audits/${retriedAudit.id}`}
                  className="font-semibold text-emerald-800 underline hover:text-emerald-950"
                >
                  View Queued Audit
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      {(audit.status === 'queued' || audit.status === 'running') && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
          <div className="flex items-center gap-2 font-medium">
            <Clock className="h-4 w-4" />
            <span>
              This audit is currently <strong>{audit.status}</strong>. Refresh shortly to view completed scores and page findings.
            </span>
          </div>
        </div>
      )}

      {/* 1. Overall & Category Scores */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col items-center justify-center border-b border-slate-100 pb-4 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-4">
            <ScoreRing score={audit.overallScore} label="Overall Score" size="lg" />
            <p className="mt-2 text-center text-xs text-slate-500">
              {describeOverallHealth(audit.overallScore)}
            </p>
          </div>
          <div className="flex items-center justify-center">
            <ScoreRing
              score={audit.categoryScores?.seo}
              label="SEO"
              subtitle="45% of overall score"
            />
          </div>
          <div className="flex items-center justify-center">
            <ScoreRing
              score={audit.categoryScores?.accessibility}
              label="Accessibility"
              subtitle="30% of overall score"
            />
          </div>
          <div className="flex items-center justify-center">
            <ScoreRing
              score={audit.categoryScores?.performance}
              label="Performance"
              subtitle="25% of overall score"
            />
          </div>
        </div>
      </section>

      {/* 2. Issue Summary & Audit Metadata */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-2">
          <h2 className="text-base font-semibold text-slate-900">Summary of Issues</h2>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="text-xs text-slate-500">Total Issues</p>
              <p className="mt-1 text-xl font-semibold text-slate-900">
                {summary.totalIssues ?? (audit.findings || []).length}
              </p>
            </div>
            <div className="rounded-lg border border-red-200 bg-red-50/60 p-3">
              <p className="text-xs text-red-700">Critical</p>
              <p className="mt-1 text-xl font-semibold text-red-800">
                {summary.criticalCount ?? groupedFindings.critical.length}
              </p>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
              <p className="text-xs text-amber-800">Warnings</p>
              <p className="mt-1 text-xl font-semibold text-amber-900">
                {summary.warningCount ?? groupedFindings.warning.length}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="text-xs text-slate-600">Informational</p>
              <p className="mt-1 text-xl font-semibold text-slate-800">
                {summary.infoCount ?? groupedFindings.info.length}
              </p>
            </div>
          </div>

          {recommendations.length > 0 && (
            <div className="mt-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Priority Next Actions
              </h3>
              <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                {recommendations.map((rec, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-600" />
                    <span>{rec}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {manualNotes.length > 0 && (
            <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-700">
                <Info className="h-4 w-4 text-slate-500" />
                <span>Automated Analysis Scope</span>
              </div>
              <ul className="space-y-1">
                {manualNotes.map((note, idx) => (
                  <li key={idx}>• {note}</li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">Audit Metadata</h2>
          <dl className="mt-4 space-y-2.5 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Trigger</dt>
              <dd className="font-medium capitalize text-slate-900">{audit.triggerType}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Created</dt>
              <dd className="text-right text-slate-800">{formatDateTime(audit.createdAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Started</dt>
              <dd className="text-right text-slate-800">{formatDateTime(audit.startedAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Completed</dt>
              <dd className="text-right text-slate-800">{formatDateTime(audit.completedAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Duration</dt>
              <dd className="text-slate-800">{formatDurationMs(audit.durationMs)}</dd>
            </div>
            <div className="flex justify-between gap-2 border-t border-slate-100 pt-2.5">
              <dt className="text-slate-500">Pages Analyzed</dt>
              <dd className="font-medium text-slate-900">{crawlStats.pagesAnalyzed ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">robots.txt</dt>
              <dd className="text-slate-800">{crawlStats.robotsTxtStatus ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Broken Links Found</dt>
              <dd className="text-slate-800">
                {crawlStats.brokenLinksFound ?? 0} ({crawlStats.brokenLinksChecked ?? 0} checked)
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* AI Insights */}
      <AiInsightsSection
        auditId={audit.id}
        auditStatus={audit.status}
        subscriptionData={subscriptionData}
        isSubscriptionLoading={isSubscriptionLoading}
        subscriptionError={subscriptionError}
        onRetrySubscription={() => loadSubscription()}
        onSelectAffectedPage={handleFilterPageFromAi}
      />

      {/* 3. Findings Grouped by Severity */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Findings by Severity</h2>

        {(audit.findings || []).length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            No findings recorded for this audit.
          </div>
        ) : (
          (['critical', 'warning', 'info']).map((sevKey) => {
            const list = groupedFindings[sevKey];
            if (list.length === 0) return null;
            return (
              <div
                key={sevKey}
                className="rounded-xl border border-slate-200 bg-white shadow-xs"
              >
                <div className="flex items-center justify-between border-b border-slate-200 px-6 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <SeverityBadge severity={sevKey} />
                    <span className="text-sm font-semibold text-slate-900 capitalize">
                      {sevKey} Issues ({list.length})
                    </span>
                  </div>
                </div>
                <ul className="divide-y divide-slate-200">
                  {list.map((finding, idx) => (
                    <li key={`${finding.checkId}-${idx}`} className="px-6 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-medium text-slate-900">{finding.title}</p>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium uppercase text-slate-600">
                          {finding.category}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-slate-600">{finding.description}</p>
                      {finding.affectedUrl && (
                        <p className="mt-1 text-xs text-slate-500">Page: {finding.affectedUrl}</p>
                      )}
                      <p className="mt-2 text-xs text-indigo-700">
                        <strong>How to fix:</strong> {finding.recommendation}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </section>

      {/* 4. Page-Level Audit Results */}
      {audit.status === 'completed' && (
        <section
          ref={pageResultsSectionRef}
          className="rounded-xl border border-slate-200 bg-white shadow-xs"
        >
          <div className="border-b border-slate-200 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900">Page-Level Results</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Filter verified page results from the winning audit execution.
            </p>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <input
                type="text"
                placeholder="Filter by page URL…"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
              <select
                value={pageFilters.severity}
                onChange={(e) => updatePageFilter('severity', e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">All severities</option>
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
              <select
                value={pageFilters.category}
                onChange={(e) => updatePageFilter('category', e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">All categories</option>
                <option value="seo">SEO</option>
                <option value="accessibility">Accessibility</option>
                <option value="performance">Performance</option>
              </select>
            </div>
          </div>

          {pagesError && (
            <div
              role="alert"
              className="mx-6 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800"
            >
              <span>{pagesError}</span>
              <button
                type="button"
                onClick={() => loadAuditPages(pageFilters)}
                className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-700 hover:bg-red-50"
              >
                Retry
              </button>
            </div>
          )}

          {isPagesLoading && pagesData.pages.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">Loading crawled pages…</div>
          ) : pagesData.pages.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No crawled pages match the selected filters.
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-200">
                {pagesData.pages.map((pageItem) => {
                  const combinedFindings = [
                    ...(pageItem.seoFindings || []),
                    ...(pageItem.accessibilityFindings || []),
                    ...(pageItem.performanceFindings || []),
                  ];

                  return (
                    <div key={pageItem.id} className="space-y-2 p-6">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-900">
                            {pageItem.title || pageItem.url}
                          </p>
                          <p className="truncate text-xs text-slate-500">{pageItem.url}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                          <span>HTTP {pageItem.httpStatus ?? '—'}</span>
                          <span>{formatDurationMs(pageItem.responseTimeMs)}</span>
                          <span>{formatBytes(pageItem.pageSizeBytes)}</span>
                          <span
                            className={`font-semibold ${getScoreTextClass(
                              pageItem.pageScore?.overall
                            )}`}
                          >
                            Score:{' '}
                            {pageItem.pageScore?.overall !== undefined
                              ? `${pageItem.pageScore.overall}/100`
                              : '—'}
                          </span>
                        </div>
                      </div>

                      {combinedFindings.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {combinedFindings.map((f, idx) => (
                            <span
                              key={`${f.checkId}-${idx}`}
                              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700"
                            >
                              <SeverityBadge severity={f.severity} />
                              <span>{f.title}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
                <span>
                  Page <strong>{pagesData.pagination.page}</strong> of{' '}
                  <strong>{Math.max(1, pagesData.pagination.pages)}</strong> (
                  {pagesData.pagination.total} pages)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={pagesData.pagination.page <= 1 || isPagesLoading}
                    onClick={() => updatePageFilter('page', pagesData.pagination.page - 1)}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    disabled={
                      pagesData.pagination.page >= pagesData.pagination.pages || isPagesLoading
                    }
                    onClick={() => updatePageFilter('page', pagesData.pagination.page + 1)}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
