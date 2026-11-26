import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Globe,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { CategoryScoreBar, ScoreRing } from '../components/audits/ScoreRing';
import { AuditStatusBadge } from '../components/audits/StatusBadge';
import { getDashboardSummaryRequest } from '../services/auditService';
import { formatDateTime, getScoreTextClass } from '../utils/formatters';

function KpiCard({ title, value, helper, icon, accentClass }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>
          {helper && <p className="mt-1 text-xs text-slate-500">{helper}</p>}
        </div>
        <div className={`rounded-lg p-2.5 ${accentClass}`}>{icon}</div>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const [summary, setSummary] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = useCallback(async (signalRef = { cancelled: false }) => {
    setIsLoading(true);
    setError('');
    try {
      const data = await getDashboardSummaryRequest();
      if (!signalRef.cancelled) {
        setSummary(data.summary);
      }
    } catch (err) {
      if (!signalRef.cancelled) {
        setError(err.message || 'Unable to load dashboard summary.');
      }
    } finally {
      if (!signalRef.cancelled) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const signalRef = { cancelled: false };
    loadDashboard(signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [loadDashboard]);

  if (isLoading && !summary) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Dashboard</h1>
            <p className="mt-1 text-sm text-slate-600">Loading your website health overview…</p>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-5"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error && !summary) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-red-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <h2 className="font-semibold">Failed to load dashboard</h2>
              <p className="mt-1 text-sm text-red-700">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => loadDashboard()}
            className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  const websites = summary?.websites || { total: 0, active: 0, paused: 0 };
  const audits = summary?.audits || { total: 0, completed: 0, failed: 0, active: 0 };
  const scores = summary?.scores || {
    averageOverallScore: null,
    categoryAverages: { seo: null, accessibility: null, performance: null },
  };
  const issues = summary?.issues || {
    totalIssuesDetected: 0,
    criticalIssuesDetected: 0,
    warningIssuesDetected: 0,
    infoIssuesDetected: 0,
  };
  const recentAudits = summary?.recentAudits || [];
  const attentionWebsites = summary?.websitesNeedingAttention || [];

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Dashboard</h1>
          <p className="mt-1 text-sm text-slate-600">
            Monitor website health, latest audit scores, and issues needing attention.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => loadDashboard()}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <Link
            to="/audits"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            <span>View All Audits</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Total Websites"
          value={websites.total}
          helper={`${websites.active} active · ${websites.paused} paused`}
          icon={<Globe className="h-5 w-5" />}
          accentClass="bg-indigo-50 text-indigo-600"
        />
        <KpiCard
          title="Completed Audits"
          value={audits.completed}
          helper={`${audits.active} active · ${audits.failed} failed`}
          icon={<CheckCircle2 className="h-5 w-5" />}
          accentClass="bg-emerald-50 text-emerald-600"
        />
        <KpiCard
          title="Average Audit Score"
          value={scores.averageOverallScore !== null ? `${scores.averageOverallScore}/100` : '—'}
          helper={
            audits.completed > 0
              ? `Across ${audits.completed} completed audit${audits.completed === 1 ? '' : 's'}`
              : 'No completed audits yet'
          }
          icon={<Activity className="h-5 w-5" />}
          accentClass="bg-sky-50 text-sky-600"
        />
        <KpiCard
          title="Issues Detected"
          value={issues.totalIssuesDetected}
          helper={`${issues.criticalIssuesDetected} critical · ${issues.warningIssuesDetected} warning`}
          icon={<ShieldAlert className="h-5 w-5" />}
          accentClass="bg-amber-50 text-amber-700"
        />
      </div>

      {/* Category Score Overview + Websites Needing Attention */}
      <div className="grid gap-6 lg:grid-cols-5">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-3">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
            <div className="shrink-0 sm:pr-4">
              <ScoreRing
                score={scores.averageOverallScore}
                label="Average Overall"
                subtitle="Weighted across audits"
                size="lg"
              />
            </div>
            <div className="flex-1 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Category Score Overview</h2>
                <p className="text-xs text-slate-500">
                  Average automated HTML & HTTP health scores across completed audits.
                </p>
              </div>
              <CategoryScoreBar
                label="SEO"
                score={scores.categoryAverages.seo}
                weightText="45% weight"
              />
              <CategoryScoreBar
                label="Accessibility"
                score={scores.categoryAverages.accessibility}
                weightText="30% weight"
              />
              <CategoryScoreBar
                label="Performance"
                score={scores.categoryAverages.performance}
                weightText="25% weight"
              />
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Websites Needing Attention</h2>
              <p className="text-xs text-slate-500">Low scores (&lt; 70), failures, or active runs</p>
            </div>
            <Link to="/websites" className="text-xs font-medium text-indigo-600 hover:text-indigo-700">
              Manage
            </Link>
          </div>

          {attentionWebsites.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-5 text-center">
              <p className="text-sm font-medium text-slate-700">
                {websites.total === 0
                  ? 'No websites added yet'
                  : 'All active websites are looking healthy'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {websites.total === 0
                  ? 'Add a website on the Websites page to begin monitoring.'
                  : 'Websites with failed audits or scores below 70 appear here.'}
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {attentionWebsites.map((site) => (
                <li
                  key={site.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">{site.name}</p>
                    <p className="truncate text-xs text-slate-500">{site.url}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    {site.latestAuditStatus && <AuditStatusBadge status={site.latestAuditStatus} />}
                    {site.latestScore !== null && (
                      <span className={`text-sm font-semibold ${getScoreTextClass(site.latestScore)}`}>
                        {site.latestScore}
                      </span>
                    )}
                    {site.latestAudit && (
                      <Link
                        to={`/audits/${site.latestAudit}`}
                        className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                      >
                        Report
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Recent Audit Activity */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Audit Activity</h2>
            <p className="text-xs text-slate-500">Your latest manual and scheduled audit runs</p>
          </div>
          <Link
            to="/audits"
            className="text-sm font-medium text-indigo-600 hover:text-indigo-700"
          >
            All history
          </Link>
        </div>

        {recentAudits.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-700">No audits recorded yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Once a website audit is queued or completed, it will appear in this activity table.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-6 py-3">Website</th>
                  <th className="px-6 py-3">Audit Date</th>
                  <th className="px-6 py-3">Score</th>
                  <th className="px-6 py-3">Status</th>
                  <th className="px-6 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {recentAudits.map((audit) => (
                  <tr key={audit.id} className="hover:bg-slate-50">
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">{audit.website?.name}</p>
                      <p className="text-xs text-slate-500">{audit.website?.url || audit.targetUrl}</p>
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-slate-600">
                      {formatDateTime(audit.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <span className={`font-semibold ${getScoreTextClass(audit.overallScore)}`}>
                        {audit.overallScore !== null ? `${audit.overallScore}/100` : '—'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <AuditStatusBadge status={audit.status} />
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-right">
                      <Link
                        to={`/audits/${audit.id}`}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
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
      </section>
    </div>
  );
}
