import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Filter, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AuditStatusBadge } from '../components/audits/StatusBadge';
import {
  getAuditsRequest,
  getWebsitesForFilterRequest,
} from '../services/auditService';
import {
  formatDateTime,
  formatDurationMs,
  getScoreTextClass,
} from '../utils/formatters';

const INITIAL_FILTERS = {
  websiteId: '',
  status: '',
  startDate: '',
  endDate: '',
  sortOrder: 'desc',
  page: 1,
  limit: 10,
};

export default function AuditsPage() {
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [websites, setWebsites] = useState([]);
  const [audits, setAudits] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, pages: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getWebsitesForFilterRequest()
      .then((res) => {
        if (!cancelled) {
          setWebsites(res.websites || []);
        }
      })
      .catch(() => {
        // Non-blocking: audit history remains usable even if website list filter is empty.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadAudits = useCallback(
    async (activeFilters, signalRef = { cancelled: false }) => {
      setIsLoading(true);
      setError('');
      try {
        const res = await getAuditsRequest(activeFilters);
        if (!signalRef.cancelled) {
          setAudits(res.audits || []);
          setPagination(res.pagination || { page: 1, limit: 10, total: 0, pages: 0 });
        }
      } catch (err) {
        if (!signalRef.cancelled) {
          setError(err.message || 'Failed to load audit history.');
        }
      } finally {
        if (!signalRef.cancelled) {
          setIsLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const signalRef = { cancelled: false };
    loadAudits(filters, signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [filters, loadAudits]);

  const updateFilter = (key, value) => {
    setFilters((prev) => ({
      ...prev,
      [key]: value,
      page: key === 'page' ? value : 1,
    }));
  };

  const resetFilters = () => {
    setFilters(INITIAL_FILTERS);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Audit History</h1>
          <p className="mt-1 text-sm text-slate-600">
            Inspect past and running website audits, filter results, and open detailed reports.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAudits(filters)}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <Filter className="h-3.5 w-3.5" />
            <span>Filters</span>
          </span>
          <button
            type="button"
            onClick={resetFilters}
            className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            Reset filters
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="audit-website-filter" className="mb-1 block text-xs font-medium text-slate-600">
              Website
            </label>
            <select
              id="audit-website-filter"
              value={filters.websiteId}
              onChange={(e) => updateFilter('websiteId', e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All websites</option>
              {websites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="audit-status-filter" className="mb-1 block text-xs font-medium text-slate-600">
              Status
            </label>
            <select
              id="audit-status-filter"
              value={filters.status}
              onChange={(e) => updateFilter('status', e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All statuses</option>
              <option value="completed">Completed</option>
              <option value="running">Running</option>
              <option value="queued">Queued</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          <div>
            <label htmlFor="audit-start-date" className="mb-1 block text-xs font-medium text-slate-600">
              From Date
            </label>
            <input
              id="audit-start-date"
              type="date"
              value={filters.startDate}
              onChange={(e) => updateFilter('startDate', e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="audit-end-date" className="mb-1 block text-xs font-medium text-slate-600">
              To Date
            </label>
            <input
              id="audit-end-date"
              type="date"
              value={filters.endDate}
              onChange={(e) => updateFilter('endDate', e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="audit-sort-order" className="mb-1 block text-xs font-medium text-slate-600">
              Sort Order
            </label>
            <select
              id="audit-sort-order"
              value={filters.sortOrder}
              onChange={(e) => updateFilter('sortOrder', e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              <option value="desc">Newest first</option>
              <option value="asc">Oldest first</option>
            </select>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Results */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
        {isLoading && audits.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading audit history…</div>
        ) : audits.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-800">No audits match your criteria</p>
            <p className="mt-1 text-xs text-slate-500">
              Try adjusting your filters or trigger a new audit from the Websites page.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-6 py-3">Website</th>
                    <th className="px-6 py-3">Status</th>
                    <th className="px-6 py-3">Trigger</th>
                    <th className="px-6 py-3">Overall</th>
                    <th className="px-6 py-3">SEO / A11y / Perf</th>
                    <th className="px-6 py-3">Created</th>
                    <th className="px-6 py-3">Duration</th>
                    <th className="px-6 py-3 text-right">Report</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {audits.map((audit) => (
                    <tr key={audit.id} className="hover:bg-slate-50">
                      <td className="px-6 py-4">
                        <p className="font-medium text-slate-900">{audit.website?.name}</p>
                        <p className="text-xs text-slate-500">{audit.website?.url || audit.targetUrl}</p>
                      </td>
                      <td className="whitespace-nowrap px-6 py-4">
                        <AuditStatusBadge status={audit.status} />
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 capitalize text-slate-600">
                        {audit.triggerType}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4">
                        <span className={`font-semibold ${getScoreTextClass(audit.overallScore)}`}>
                          {audit.overallScore !== null ? `${audit.overallScore}/100` : '—'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-slate-600">
                        {audit.categoryScores?.seo ?? '—'} /{' '}
                        {audit.categoryScores?.accessibility ?? '—'} /{' '}
                        {audit.categoryScores?.performance ?? '—'}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-slate-600">
                        {formatDateTime(audit.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-slate-600">
                        {formatDurationMs(audit.durationMs)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right">
                        <Link
                          to={`/audits/${audit.id}`}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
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

            {/* Mobile Card List */}
            <div className="divide-y divide-slate-200 md:hidden">
              {audits.map((audit) => (
                <div key={audit.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-900">{audit.website?.name}</p>
                      <p className="truncate text-xs text-slate-500">{audit.targetUrl}</p>
                    </div>
                    <AuditStatusBadge status={audit.status} />
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>
                      Score:{' '}
                      <strong className={getScoreTextClass(audit.overallScore)}>
                        {audit.overallScore !== null ? `${audit.overallScore}/100` : '—'}
                      </strong>
                    </span>
                    <span>{formatDateTime(audit.createdAt)}</span>
                  </div>
                  <Link
                    to={`/audits/${audit.id}`}
                    className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <span>View Report</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              ))}
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3.5 text-xs text-slate-600">
              <span>
                Showing page <strong>{pagination.page}</strong> of{' '}
                <strong>{Math.max(1, pagination.pages)}</strong> ({pagination.total} total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1 || isLoading}
                  onClick={() => updateFilter('page', pagination.page - 1)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.pages || isLoading}
                  onClick={() => updateFilter('page', pagination.page + 1)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
