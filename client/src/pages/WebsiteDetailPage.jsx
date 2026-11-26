import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AuditStatusBadge } from '../components/audits/StatusBadge';
import { WebsiteActionConfirmModal } from '../components/websites/WebsiteActionConfirmModal';
import { WebsiteFormModal } from '../components/websites/WebsiteFormModal';
import { WebsiteStatusBadges } from '../components/websites/WebsiteStatusBadge';
import { getAuditsRequest } from '../services/auditService';
import { getSubscriptionRequest } from '../services/billingService';
import {
  deleteWebsiteRequest,
  getWebsiteByIdRequest,
  pauseWebsiteRequest,
  resumeWebsiteRequest,
  triggerWebsiteAuditRequest,
} from '../services/websiteService';
import {
  formatDateTime,
  formatDurationMs,
  formatFrequencyMinutes,
  getFriendlyErrorMessage,
  getPausedReasonLabel,
  getScoreTextClass,
} from '../utils/formatters';

export default function WebsiteDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [website, setWebsite] = useState(null);
  const [audits, setAudits] = useState([]);
  const [auditPagination, setAuditPagination] = useState({ page: 1, limit: 10, total: 0, pages: 0 });
  const [historyPage, setHistoryPage] = useState(1);
  const [subscriptionData, setSubscriptionData] = useState(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [notFoundError, setNotFoundError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isTriggeringAudit, setIsTriggeringAudit] = useState(false);
  const [confirmState, setConfirmState] = useState({
    actionType: null,
    isBusy: false,
    error: '',
  });

  const loadWebsiteDetail = useCallback(
    async ({ silent = false } = {}, signalRef = { cancelled: false }) => {
      if (!silent) {
        setIsRefreshing(true);
        setLoadError('');
        setNotFoundError('');
      }

      try {
        const [siteRes, auditsRes, subRes] = await Promise.all([
          getWebsiteByIdRequest(id),
          getAuditsRequest({
            websiteId: id,
            page: historyPage,
            limit: 10,
            sortOrder: 'desc',
          }),
          getSubscriptionRequest(),
        ]);

        if (signalRef.cancelled) {
          return;
        }

        setWebsite(siteRes.website);
        setAudits(auditsRes.audits || []);
        setAuditPagination(auditsRes.pagination || { page: 1, limit: 10, total: 0, pages: 0 });
        setSubscriptionData(subRes);
      } catch (err) {
        if (signalRef.cancelled) {
          return;
        }
        if (err.status === 404 || err.status === 400) {
          setNotFoundError(
            err.status === 400
              ? 'Invalid website identifier.'
              : 'This website could not be found or is no longer accessible.'
          );
          setWebsite(null);
        } else if (!silent) {
          setLoadError(
            getFriendlyErrorMessage(err, 'Unable to load website details. Please try again.')
          );
        }
      } finally {
        if (!signalRef.cancelled) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [id, historyPage]
  );

  useEffect(() => {
    setIsLoading(true);
    const signalRef = { cancelled: false };
    loadWebsiteDetail({ silent: false }, signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [loadWebsiteDetail]);

  const hasPendingAudit = useMemo(
    () =>
      website?.latestAuditStatus === 'queued' ||
      website?.latestAuditStatus === 'running' ||
      audits.some((a) => a.status === 'queued' || a.status === 'running'),
    [website, audits]
  );

  useEffect(() => {
    if (!hasPendingAudit || !website) {
      return undefined;
    }
    const signalRef = { cancelled: false };
    const interval = setInterval(() => {
      loadWebsiteDetail({ silent: true }, signalRef);
    }, 4000);
    return () => {
      signalRef.cancelled = true;
      clearInterval(interval);
    };
  }, [hasPendingAudit, website, loadWebsiteDetail]);

  const subscription = subscriptionData?.subscription || null;
  const planDetails = subscriptionData?.planDetails || null;
  const isSubscriptionEligible = Boolean(
    subscription &&
      (subscription.status === 'active' || subscription.isCancelledInGracePeriod)
  );

  const canRunManualAudit = Boolean(
    website &&
      website.status === 'active' &&
      !hasPendingAudit &&
      !isTriggeringAudit &&
      isSubscriptionEligible
  );

  const handleRunManualAudit = async () => {
    if (!website || !canRunManualAudit) {
      return;
    }
    setFeedback(null);
    setIsTriggeringAudit(true);
    try {
      const res = await triggerWebsiteAuditRequest(website.id);
      setFeedback({
        type: 'success',
        message: `Manual audit queued (status: ${res.audit?.status || 'queued'}). This page refreshes automatically while the audit runs.`,
      });
      await loadWebsiteDetail({ silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: getFriendlyErrorMessage(err, 'Unable to queue manual audit.'),
      });
    } finally {
      setIsTriggeringAudit(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!website || !confirmState.actionType || confirmState.isBusy) {
      return;
    }
    setConfirmState((prev) => ({ ...prev, isBusy: true, error: '' }));
    try {
      if (confirmState.actionType === 'pause') {
        await pauseWebsiteRequest(website.id);
        setFeedback({ type: 'success', message: `Paused monitoring for "${website.name}".` });
      } else if (confirmState.actionType === 'resume') {
        await resumeWebsiteRequest(website.id);
        setFeedback({ type: 'success', message: `Resumed monitoring for "${website.name}".` });
      } else if (confirmState.actionType === 'delete') {
        await deleteWebsiteRequest(website.id);
        navigate('/websites', { replace: true });
        return;
      }

      setConfirmState({ actionType: null, isBusy: false, error: '' });
      await loadWebsiteDetail({ silent: true });
    } catch (err) {
      setConfirmState((prev) => ({
        ...prev,
        isBusy: false,
        error: getFriendlyErrorMessage(err, `Failed to ${confirmState.actionType} website.`),
      }));
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
        <div className="h-24 animate-pulse rounded-xl bg-slate-200" />
        <div className="grid gap-4 md:grid-cols-3">
          <div className="h-36 animate-pulse rounded-xl bg-slate-200" />
          <div className="h-36 animate-pulse rounded-xl bg-slate-200" />
          <div className="h-36 animate-pulse rounded-xl bg-slate-200" />
        </div>
      </div>
    );
  }

  if (notFoundError) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-xs">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-600">
          <Globe className="h-5 w-5" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-slate-900">Website Unavailable</h1>
        <p className="mt-1 text-sm text-slate-600">{notFoundError}</p>
        <Link
          to="/websites"
          className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Websites</span>
        </Link>
      </div>
    );
  }

  if (loadError && !website) {
    return (
      <div className="space-y-4">
        <Link
          to="/websites"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Websites</span>
        </Link>
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-700 sm:flex-row sm:items-center">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => loadWebsiteDetail({ silent: false })}
            className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const pausedLabel = getPausedReasonLabel(website?.pausedReason);

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <div>
        <Link
          to="/websites"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-indigo-600"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Websites</span>
        </Link>
      </div>

      {/* Overview Header */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold text-slate-900">{website.name}</h1>
              <WebsiteStatusBadges
                status={website.status}
                pausedReason={website.pausedReason}
                latestAuditStatus={website.latestAuditStatus}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
              <a
                href={website.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-700"
              >
                <span>{website.url}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <span className="text-slate-300">·</span>
              <span className="text-xs text-slate-500">
                Added {formatDateTime(website.createdAt)}
              </span>
            </div>

            {website.status === 'paused' && pausedLabel && (
              <p className="text-xs text-amber-800">
                Status note: {pausedLabel}. Scheduled and manual audits are paused while inactive.
              </p>
            )}
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadWebsiteDetail({ silent: false })}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleRunManualAudit}
              disabled={!canRunManualAudit}
              title={
                website.status !== 'active'
                  ? 'Resume this website before running a manual audit'
                  : !isSubscriptionEligible
                    ? 'Subscription is not active for audits'
                    : hasPendingAudit
                      ? 'An audit is already queued or running'
                      : 'Queue an immediate audit'
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              {isTriggeringAudit || hasPendingAudit ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>
                {isTriggeringAudit
                  ? 'Queueing...'
                  : hasPendingAudit
                    ? website.latestAuditStatus === 'running'
                      ? 'Audit Running'
                      : 'Audit Queued'
                    : 'Run Audit'}
              </span>
            </button>

            {website.latestAudit && (
              <Link
                to={`/audits/${website.latestAudit}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <span>View Latest Report</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}

            <button
              type="button"
              onClick={() => setIsEditModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>

            {website.status === 'active' ? (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({ actionType: 'pause', isBusy: false, error: '' })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
              >
                <PauseCircle className="h-3.5 w-3.5" />
                <span>Pause</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({ actionType: 'resume', isBusy: false, error: '' })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                <span>Resume</span>
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                setConfirmState({ actionType: 'delete', isBusy: false, error: '' })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      </section>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          <div className="flex items-start gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline hover:opacity-80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid gap-4 md:grid-cols-3">
        {/* Latest Audit Summary */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Latest Audit Summary
          </h2>
          <div className="mt-3 flex items-baseline justify-between">
            <span className={`text-3xl font-semibold ${getScoreTextClass(website.latestScore)}`}>
              {website.latestScore !== null && website.latestScore !== undefined
                ? `${website.latestScore}/100`
                : '—'}
            </span>
            {website.latestAuditStatus ? (
              <AuditStatusBadge status={website.latestAuditStatus} />
            ) : (
              <span className="text-xs text-slate-400">Not audited yet</span>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Last completed / attempted:{' '}
            <strong className="font-medium text-slate-700">
              {formatDateTime(website.lastAuditedAt)}
            </strong>
          </p>
        </section>

        {/* Audit Schedule */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Audit Schedule
            </h2>
            <CalendarClock className="h-4 w-4 text-indigo-600" />
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Frequency</dt>
              <dd className="font-medium text-slate-900">
                {formatFrequencyMinutes(website.auditFrequencyMinutes)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Next Scheduled</dt>
              <dd className="font-medium text-slate-900">
                {website.status === 'paused' ? 'Paused' : formatDateTime(website.nextAuditAt)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Manual Limit ({planDetails?.name || 'Plan'})</dt>
              <dd className="font-medium text-slate-900">
                {planDetails?.manualAuditsPerDay ?? '—'} / 24h
              </dd>
            </div>
          </dl>
        </section>

        {/* Crawl & Monitoring Info */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Monitoring Configuration
          </h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Monitor Status</dt>
              <dd className="font-medium capitalize text-slate-900">{website.status}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Crawl Scope</dt>
              <dd className="font-medium text-slate-900">
                Up to {website.crawlConfig?.maxPages ?? 6} pages · depth{' '}
                {website.crawlConfig?.maxDepth ?? 2}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Last Updated</dt>
              <dd className="font-medium text-slate-900">{formatDateTime(website.updatedAt)}</dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Recent Audit History for this Website */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Audits</h2>
            <p className="text-xs text-slate-500">
              Scheduled and manual audit runs executed for this website.
            </p>
          </div>
          <Link
            to="/audits"
            className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            All Audits →
          </Link>
        </div>

        {audits.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No audits have been recorded for this website yet.
            {website.status === 'active' && isSubscriptionEligible && (
              <span> Use &ldquo;Run Audit&rdquo; above to queue an immediate check.</span>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Trigger</th>
                  <th className="px-4 py-3 font-medium">Overall</th>
                  <th className="px-4 py-3 font-medium">SEO / A11y / Perf</th>
                  <th className="px-4 py-3 font-medium">Duration</th>
                  <th className="px-4 py-3 font-medium">Created / Completed</th>
                  <th className="px-4 py-3 text-right font-medium">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {audits.map((audit) => (
                  <tr key={audit.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3.5 align-middle">
                      <AuditStatusBadge status={audit.status} />
                    </td>
                    <td className="px-4 py-3.5 align-middle text-xs capitalize text-slate-600">
                      {audit.triggerType || '—'}
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <span className={`font-semibold ${getScoreTextClass(audit.overallScore)}`}>
                        {audit.overallScore !== null && audit.overallScore !== undefined
                          ? `${audit.overallScore}/100`
                          : '—'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 align-middle text-xs text-slate-600">
                      {audit.categoryScores
                        ? `${audit.categoryScores.seo ?? '—'} / ${audit.categoryScores.accessibility ?? '—'} / ${audit.categoryScores.performance ?? '—'}`
                        : '—'}
                    </td>
                    <td className="px-4 py-3.5 align-middle text-xs text-slate-600">
                      {formatDurationMs(audit.durationMs)}
                    </td>
                    <td className="px-4 py-3.5 align-middle text-xs text-slate-600">
                      {formatDateTime(audit.completedAt || audit.startedAt || audit.createdAt)}
                    </td>
                    <td className="px-4 py-3.5 text-right align-middle">
                      <Link
                        to={`/audits/${audit.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
                      >
                        <span>View Report</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {auditPagination.pages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <span>
              Page <strong>{auditPagination.page}</strong> of{' '}
              <strong>{auditPagination.pages}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={auditPagination.page <= 1}
                onClick={() => setHistoryPage((prev) => Math.max(1, prev - 1))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={auditPagination.page >= auditPagination.pages}
                onClick={() => setHistoryPage((prev) => prev + 1)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Edit Modal */}
      <WebsiteFormModal
        isOpen={isEditModalOpen}
        mode="edit"
        initialWebsite={website}
        onClose={() => setIsEditModalOpen(false)}
        onSaved={async (updated) => {
          setWebsite(updated);
          setFeedback({ type: 'success', message: `Updated "${updated.name}" settings.` });
          await loadWebsiteDetail({ silent: true });
        }}
      />

      {/* Pause / Resume / Delete Confirmation Modal */}
      <WebsiteActionConfirmModal
        actionType={confirmState.actionType}
        website={website}
        isBusy={confirmState.isBusy}
        error={confirmState.error}
        onCancel={() => setConfirmState({ actionType: null, isBusy: false, error: '' })}
        onConfirm={handleConfirmAction}
      />
    </div>
  );
}
