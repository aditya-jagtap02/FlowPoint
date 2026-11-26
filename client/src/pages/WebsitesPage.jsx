import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  MoreHorizontal,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { WebsiteActionConfirmModal } from '../components/websites/WebsiteActionConfirmModal';
import { WebsiteFormModal } from '../components/websites/WebsiteFormModal';
import { WebsiteStatusBadges } from '../components/websites/WebsiteStatusBadge';
import { getDashboardSummaryRequest } from '../services/auditService';
import { getSubscriptionRequest } from '../services/billingService';
import {
  deleteWebsiteRequest,
  getWebsitesRequest,
  pauseWebsiteRequest,
  resumeWebsiteRequest,
  triggerWebsiteAuditRequest,
} from '../services/websiteService';
import {
  formatDateTime,
  formatFrequencyMinutes,
  getFriendlyErrorMessage,
  getPausedReasonLabel,
  getScoreTextClass,
} from '../utils/formatters';

const SORT_OPTIONS = [
  { value: 'createdAt:desc', label: 'Recently added', sortBy: 'createdAt', sortOrder: 'desc' },
  { value: 'latestScore:desc', label: 'Highest score', sortBy: 'latestScore', sortOrder: 'desc' },
  { value: 'latestScore:asc', label: 'Lowest score', sortBy: 'latestScore', sortOrder: 'asc' },
  { value: 'lastAuditedAt:desc', label: 'Last audited', sortBy: 'lastAuditedAt', sortOrder: 'desc' },
  { value: 'name:asc', label: 'Name (A–Z)', sortBy: 'name', sortOrder: 'asc' },
];

function KpiCard({ title, value, helper, icon, accentClass, isLoading }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</p>
          {isLoading ? (
            <div className="mt-2 h-7 w-14 animate-pulse rounded bg-slate-200" />
          ) : (
            <p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>
          )}
          {helper && <p className="mt-1 text-xs text-slate-500">{helper}</p>}
        </div>
        <div className={`rounded-lg p-2.5 ${accentClass}`}>{icon}</div>
      </div>
    </div>
  );
}

const SUBSCRIPTION_STATUS_STYLES = {
  active: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  cancelled: 'border-amber-200 bg-amber-50 text-amber-800',
  expired: 'border-slate-200 bg-slate-100 text-slate-700',
  past_due: 'border-red-200 bg-red-50 text-red-700',
  halted: 'border-red-200 bg-red-50 text-red-700',
};

export default function WebsitesPage() {
  const [websites, setWebsites] = useState([]);
  const [counts, setCounts] = useState({ total: 0, active: 0, paused: 0 });
  const [pendingAuditsCount, setPendingAuditsCount] = useState(0);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, pages: 0 });
  const [subscriptionData, setSubscriptionData] = useState(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortOption, setSortOption] = useState('createdAt:desc');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [formModalState, setFormModalState] = useState({
    isOpen: false,
    mode: 'create',
    website: null,
  });

  const [confirmState, setConfirmState] = useState({
    actionType: null,
    website: null,
    isBusy: false,
    error: '',
  });

  const [openMenuId, setOpenMenuId] = useState(null);
  const [auditingSiteId, setAuditingSiteId] = useState(null);
  const menuContainerRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      const normalized = searchInput.trim();
      setDebouncedSearch(normalized);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const handleOutsideClick = (event) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target)) {
        setOpenMenuId(null);
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  const currentSort = useMemo(
    () => SORT_OPTIONS.find((item) => item.value === sortOption) || SORT_OPTIONS[0],
    [sortOption]
  );

  const fetchAllData = useCallback(
    async ({ silent = false, includeSubscription = true } = {}, signalRef = { cancelled: false }) => {
      if (!silent) {
        setIsRefreshing(true);
        setLoadError('');
      }

      try {
        const requests = [
          getWebsitesRequest({
            page,
            limit,
            status: statusFilter || undefined,
            search: debouncedSearch || undefined,
            sortBy: currentSort.sortBy,
            sortOrder: currentSort.sortOrder,
          }),
          getDashboardSummaryRequest(),
        ];

        if (includeSubscription) {
          requests.push(getSubscriptionRequest());
        }

        const [websitesRes, summaryRes, subRes] = await Promise.all(requests);
        if (signalRef.cancelled) {
          return;
        }

        setWebsites(websitesRes.websites || []);
        setCounts(websitesRes.counts || { total: 0, active: 0, paused: 0 });
        setPagination(websitesRes.pagination || { page: 1, limit, total: 0, pages: 0 });
        setPendingAuditsCount(summaryRes?.summary?.audits?.active ?? 0);

        if (includeSubscription && subRes) {
          setSubscriptionData(subRes);
        }
      } catch (err) {
        if (!signalRef.cancelled && !silent) {
          setLoadError(
            getFriendlyErrorMessage(err, 'Unable to load websites. Please try again.')
          );
        }
      } finally {
        if (!signalRef.cancelled) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [page, limit, statusFilter, debouncedSearch, currentSort]
  );

  useEffect(() => {
    const signalRef = { cancelled: false };
    fetchAllData({ silent: false, includeSubscription: true }, signalRef);
    return () => {
      signalRef.cancelled = true;
    };
  }, [fetchAllData]);

  const hasActiveAuditsInView = useMemo(
    () =>
      pendingAuditsCount > 0 ||
      websites.some(
        (site) => site.latestAuditStatus === 'queued' || site.latestAuditStatus === 'running'
      ),
    [pendingAuditsCount, websites]
  );

  useEffect(() => {
    if (!hasActiveAuditsInView) {
      return undefined;
    }
    const signalRef = { cancelled: false };
    const interval = setInterval(() => {
      fetchAllData({ silent: true, includeSubscription: false }, signalRef);
    }, 4000);
    return () => {
      signalRef.cancelled = true;
      clearInterval(interval);
    };
  }, [hasActiveAuditsInView, fetchAllData]);

  const subscription = subscriptionData?.subscription || null;
  const planDetails = subscriptionData?.planDetails || null;
  const usage = subscriptionData?.usage || null;

  const isSubscriptionEligible = Boolean(
    subscription &&
      (subscription.status === 'active' || subscription.isCancelledInGracePeriod)
  );

  const quotaAllowsAdd = usage ? Boolean(usage.canAddWebsite) : true;
  const canAddWebsite = Boolean(subscriptionData && isSubscriptionEligible && quotaAllowsAdd);

  const addDisabledReason = useMemo(() => {
    if (!subscriptionData) {
      return '';
    }
    if (!isSubscriptionEligible) {
      return `Your subscription status (${subscription?.status || 'inactive'}) does not allow adding or auditing websites. Update your billing plan to continue.`;
    }
    if (!quotaAllowsAdd && usage && planDetails) {
      return `Website quota reached for the ${planDetails.name} plan (${usage.totalWebsites}/${usage.maxWebsites} used, including ${usage.pausedWebsites} paused). Upgrade your plan or delete an existing website to add another.`;
    }
    return '';
  }, [subscriptionData, isSubscriptionEligible, quotaAllowsAdd, subscription, usage, planDetails]);

  const remainingCapacityLabel = useMemo(() => {
    if (!usage) {
      return '—';
    }
    if (usage.isUnlimitedWebsites) {
      return 'Unlimited';
    }
    return Math.max(0, (usage.maxWebsites || 0) - (usage.totalWebsites || 0));
  }, [usage]);

  const handleOpenCreateModal = () => {
    if (!canAddWebsite) {
      return;
    }
    setFeedback(null);
    setFormModalState({ isOpen: true, mode: 'create', website: null });
  };

  const handleOpenEditModal = (website) => {
    setOpenMenuId(null);
    setFeedback(null);
    setFormModalState({ isOpen: true, mode: 'edit', website });
  };

  const handleWebsiteSaved = async (savedWebsite, mode) => {
    setFeedback({
      type: 'success',
      message:
        mode === 'edit'
          ? `Updated "${savedWebsite.name}" settings.`
          : `Added "${savedWebsite.name}" to your monitored websites.`,
    });
    await fetchAllData({ silent: true, includeSubscription: true });
  };

  const handleOpenConfirmAction = (actionType, website) => {
    setOpenMenuId(null);
    setFeedback(null);
    setConfirmState({ actionType, website, isBusy: false, error: '' });
  };

  const handleConfirmAction = async () => {
    const { actionType, website } = confirmState;
    if (!actionType || !website || confirmState.isBusy) {
      return;
    }

    setConfirmState((prev) => ({ ...prev, isBusy: true, error: '' }));
    try {
      if (actionType === 'pause') {
        await pauseWebsiteRequest(website.id);
        setFeedback({
          type: 'success',
          message: `Paused monitoring for "${website.name}".`,
        });
      } else if (actionType === 'resume') {
        await resumeWebsiteRequest(website.id);
        setFeedback({
          type: 'success',
          message: `Resumed monitoring for "${website.name}".`,
        });
      } else if (actionType === 'delete') {
        await deleteWebsiteRequest(website.id);
        setFeedback({
          type: 'success',
          message: `Deleted "${website.name}" and its associated audit history.`,
        });
        if (websites.length === 1 && page > 1) {
          setPage((prev) => Math.max(1, prev - 1));
        }
      }

      setConfirmState({ actionType: null, website: null, isBusy: false, error: '' });
      await fetchAllData({ silent: true, includeSubscription: true });
    } catch (err) {
      setConfirmState((prev) => ({
        ...prev,
        isBusy: false,
        error: getFriendlyErrorMessage(err, `Failed to ${actionType} website.`),
      }));
    }
  };

  const handleTriggerManualAudit = async (website) => {
    if (auditingSiteId || website.status !== 'active') {
      return;
    }
    setOpenMenuId(null);
    setFeedback(null);
    setAuditingSiteId(website.id);
    try {
      const res = await triggerWebsiteAuditRequest(website.id);
      const queuedAudit = res.audit;
      setFeedback({
        type: 'success',
        message: `Manual audit queued for "${website.name}" (status: ${queuedAudit?.status || 'queued'}). Results will appear automatically once the background worker finishes.`,
      });
      await fetchAllData({ silent: true, includeSubscription: false });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: getFriendlyErrorMessage(err, `Unable to start manual audit for "${website.name}".`),
      });
    } finally {
      setAuditingSiteId(null);
    }
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setStatusFilter('');
    setSortOption('createdAt:desc');
    setPage(1);
  };

  const hasFiltersApplied = Boolean(debouncedSearch || statusFilter || sortOption !== 'createdAt:desc');

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Websites</h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage your monitored websites, audit schedules and website health.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => fetchAllData({ silent: false, includeSubscription: true })}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleOpenCreateModal}
            disabled={!canAddWebsite}
            title={!canAddWebsite ? addDisabledReason : 'Add a new website to monitor'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
          >
            <Plus className="h-4 w-4" />
            <span>Add Website</span>
          </button>
        </div>
      </div>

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

      {/* Load Error */}
      {loadError && (
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-700 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchAllData({ silent: false, includeSubscription: true })}
            className="self-start rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Total Websites"
          value={counts.total}
          helper={
            usage
              ? usage.isUnlimitedWebsites
                ? 'Unlimited plan capacity'
                : `Limit: ${usage.maxWebsites} on ${planDetails?.name || 'current'} plan`
              : 'Across your account'
          }
          icon={<Globe className="h-5 w-5" />}
          accentClass="bg-indigo-50 text-indigo-600"
          isLoading={isLoading}
        />
        <KpiCard
          title="Active Websites"
          value={counts.active}
          helper="Scheduled monitoring enabled"
          icon={<CheckCircle2 className="h-5 w-5" />}
          accentClass="bg-emerald-50 text-emerald-600"
          isLoading={isLoading}
        />
        <KpiCard
          title="Paused Websites"
          value={counts.paused}
          helper="Count toward total plan quota"
          icon={<PauseCircle className="h-5 w-5" />}
          accentClass="bg-amber-50 text-amber-700"
          isLoading={isLoading}
        />
        <KpiCard
          title="Pending / Running Audits"
          value={pendingAuditsCount}
          helper={
            pendingAuditsCount > 0 ? 'Refreshing status automatically' : 'No audits currently active'
          }
          icon={<Activity className="h-5 w-5" />}
          accentClass="bg-sky-50 text-sky-600"
          isLoading={isLoading}
        />
      </div>

      {/* Subscription Usage Card */}
      {subscriptionData && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Subscription Capacity — {planDetails?.name || subscription?.effectivePlan} Plan
                </h2>
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${
                    SUBSCRIPTION_STATUS_STYLES[subscription?.status] ||
                    'border-slate-200 bg-slate-100 text-slate-700'
                  }`}
                >
                  {subscription?.isCancelledInGracePeriod
                    ? 'Cancelled (Grace Active)'
                    : subscription?.status?.replace('_', ' ') || 'Active'}
                </span>
              </div>
              <p className="text-xs text-slate-600">
                Automated interval: <strong>{planDetails?.auditFrequencyLabel || '—'}</strong> ·
                Manual trigger quota: <strong>{planDetails?.manualAuditsPerDay ?? '—'}/day</strong>.
                Paused websites count toward your total website allowance.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-6 text-sm">
              <div>
                <p className="text-xs text-slate-500">Total Used</p>
                <p className="font-semibold text-slate-900">
                  {usage?.totalWebsites ?? 0}{' '}
                  <span className="font-normal text-slate-500">
                    / {usage?.isUnlimitedWebsites ? 'Unlimited' : usage?.maxWebsites ?? '—'}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Active / Paused</p>
                <p className="font-semibold text-slate-900">
                  {usage?.activeWebsites ?? 0}{' '}
                  <span className="font-normal text-slate-500">/ {usage?.pausedWebsites ?? 0}</span>
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Remaining</p>
                <p className="font-semibold text-slate-900">{remainingCapacityLabel}</p>
              </div>
              <Link
                to="/billing"
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <span>Manage Plan</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {!canAddWebsite && addDisabledReason && (
            <div className="mt-4 flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <span>{addDisabledReason}</span>
              <Link
                to="/billing"
                className="shrink-0 font-semibold text-indigo-700 hover:text-indigo-800"
              >
                View Plans &amp; Billing →
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Search, Filter & Sort Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="grid gap-3 md:grid-cols-12 md:items-center">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search websites by name or URL..."
              aria-label="Search websites"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="md:col-span-3">
            <select
              aria-label="Filter by website status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
            </select>
          </div>

          <div className="md:col-span-3">
            <select
              aria-label="Sort websites"
              value={sortOption}
              onChange={(e) => {
                setSortOption(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  Sort: {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end md:col-span-1">
            {hasFiltersApplied && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Websites Table */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        {isLoading ? (
          <div className="divide-y divide-slate-100 p-6">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="flex items-center justify-between gap-4 py-4">
                <div className="space-y-2">
                  <div className="h-4 w-44 animate-pulse rounded bg-slate-200" />
                  <div className="h-3 w-56 animate-pulse rounded bg-slate-100" />
                </div>
                <div className="h-6 w-20 animate-pulse rounded-full bg-slate-200" />
                <div className="h-4 w-14 animate-pulse rounded bg-slate-200" />
                <div className="h-8 w-28 animate-pulse rounded-lg bg-slate-200" />
              </div>
            ))}
          </div>
        ) : websites.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-indigo-50 text-indigo-600">
              <Globe className="h-5 w-5" />
            </div>
            <h2 className="mt-3 text-base font-semibold text-slate-900">
              {counts.total === 0 ? 'No websites added yet' : 'No websites match your filters'}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              {counts.total === 0
                ? 'Add your first website to schedule automated SEO, accessibility, and HTTP health audits.'
                : 'Try adjusting your search query or clearing active status filters.'}
            </p>
            <div className="mt-5 flex justify-center gap-3">
              {counts.total === 0 ? (
                canAddWebsite ? (
                  <button
                    type="button"
                    onClick={handleOpenCreateModal}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Add Your First Website</span>
                  </button>
                ) : (
                  <Link
                    to="/billing"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                  >
                    <span>Review Billing &amp; Plan</span>
                  </Link>
                )
              ) : (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Clear Filters
                </button>
              )}
            </div>
          </div>
        ) : (
          <div ref={menuContainerRef} className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Website</th>
                  <th className="px-4 py-3 font-medium">URL</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Score</th>
                  <th className="px-4 py-3 font-medium">Last Audited</th>
                  <th className="px-4 py-3 font-medium">Next Scheduled</th>
                  <th className="px-4 py-3 font-medium">Frequency</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {websites.map((site) => {
                  const isSiteAuditing =
                    site.latestAuditStatus === 'queued' || site.latestAuditStatus === 'running';
                  const isTriggering = auditingSiteId === site.id;
                  const canRunAudit =
                    site.status === 'active' &&
                    !isSiteAuditing &&
                    !isTriggering &&
                    isSubscriptionEligible;
                  const pausedLabel = getPausedReasonLabel(site.pausedReason);

                  return (
                    <tr key={site.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5 align-middle">
                        <Link
                          to={`/websites/${site.id}`}
                          className="font-medium text-slate-900 hover:text-indigo-600"
                        >
                          {site.name}
                        </Link>
                        {site.status === 'paused' && pausedLabel && (
                          <p className="mt-0.5 text-xs text-slate-500">{pausedLabel}</p>
                        )}
                      </td>

                      <td className="max-w-[210px] px-4 py-3.5 align-middle">
                        <a
                          href={site.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-full items-center gap-1 text-xs text-slate-600 hover:text-indigo-600"
                          title={site.url}
                        >
                          <span className="truncate">{site.url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      </td>

                      <td className="px-4 py-3.5 align-middle">
                        <WebsiteStatusBadges
                          status={site.status}
                          pausedReason={site.pausedReason}
                          latestAuditStatus={site.latestAuditStatus}
                        />
                      </td>

                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <span className={`font-semibold ${getScoreTextClass(site.latestScore)}`}>
                          {site.latestScore !== null && site.latestScore !== undefined
                            ? `${site.latestScore}/100`
                            : '—'}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 align-middle text-xs whitespace-nowrap text-slate-600">
                        {formatDateTime(site.lastAuditedAt)}
                      </td>

                      <td className="px-4 py-3.5 align-middle text-xs whitespace-nowrap text-slate-600">
                        {site.status === 'paused' ? (
                          <span className="text-slate-400">Paused</span>
                        ) : (
                          formatDateTime(site.nextAuditAt)
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-middle text-xs whitespace-nowrap text-slate-600">
                        {formatFrequencyMinutes(site.auditFrequencyMinutes)}
                      </td>

                      <td className="px-4 py-3.5 text-right align-middle whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleTriggerManualAudit(site)}
                            disabled={!canRunAudit}
                            title={
                              site.status !== 'active'
                                ? 'Resume website before running an audit'
                                : !isSubscriptionEligible
                                  ? 'Subscription status is not eligible for audits'
                                  : isSiteAuditing
                                    ? `Audit already ${site.latestAuditStatus}`
                                    : 'Queue an immediate manual audit'
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            {isTriggering || isSiteAuditing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {isTriggering
                                ? 'Queueing...'
                                : isSiteAuditing
                                  ? site.latestAuditStatus === 'running'
                                    ? 'Running'
                                    : 'Queued'
                                  : 'Run Audit'}
                            </span>
                          </button>

                          {site.latestAudit && (
                            <Link
                              to={`/audits/${site.latestAudit}`}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Report
                            </Link>
                          )}

                          <div className="relative">
                            <button
                              type="button"
                              aria-label={`More actions for ${site.name}`}
                              aria-expanded={openMenuId === site.id}
                              onClick={() =>
                                setOpenMenuId((prev) => (prev === site.id ? null : site.id))
                              }
                              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>

                            {openMenuId === site.id && (
                              <div className="absolute right-0 z-20 mt-1.5 w-48 rounded-lg border border-slate-200 bg-white py-1 text-left shadow-md">
                                <Link
                                  to={`/websites/${site.id}`}
                                  onClick={() => setOpenMenuId(null)}
                                  className="flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <Globe className="h-3.5 w-3.5 text-slate-400" />
                                  <span>View details</span>
                                </Link>

                                <button
                                  type="button"
                                  onClick={() => handleOpenEditModal(site)}
                                  className="flex w-full items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-slate-400" />
                                  <span>Edit website</span>
                                </button>

                                {site.latestAudit && (
                                  <Link
                                    to={`/audits/${site.latestAudit}`}
                                    onClick={() => setOpenMenuId(null)}
                                    className="flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <Activity className="h-3.5 w-3.5 text-slate-400" />
                                    <span>View latest report</span>
                                  </Link>
                                )}

                                {site.status === 'active' ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenConfirmAction('pause', site)}
                                    className="flex w-full items-center gap-2 px-3.5 py-2 text-xs font-medium text-amber-700 hover:bg-amber-50"
                                  >
                                    <PauseCircle className="h-3.5 w-3.5" />
                                    <span>Pause website</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenConfirmAction('resume', site)}
                                    className="flex w-full items-center gap-2 px-3.5 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                                  >
                                    <PlayCircle className="h-3.5 w-3.5" />
                                    <span>Resume website</span>
                                  </button>
                                )}

                                <div className="my-1 border-t border-slate-100" />

                                <button
                                  type="button"
                                  onClick={() => handleOpenConfirmAction('delete', site)}
                                  className="flex w-full items-center gap-2 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  <span>Delete website</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {pagination.total > 0 && (
          <div className="flex flex-col gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span>
                Showing page <strong>{pagination.page}</strong> of{' '}
                <strong>{Math.max(1, pagination.pages)}</strong> ({pagination.total} website
                {pagination.total === 1 ? '' : 's'})
              </span>
              <select
                aria-label="Websites per page"
                value={limit}
                onChange={(e) => {
                  setLimit(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
              >
                <option value={10}>10 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.pages}
                onClick={() => setPage((prev) => prev + 1)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Add / Edit Modal */}
      <WebsiteFormModal
        isOpen={formModalState.isOpen}
        mode={formModalState.mode}
        initialWebsite={formModalState.website}
        onClose={() => setFormModalState({ isOpen: false, mode: 'create', website: null })}
        onSaved={handleWebsiteSaved}
      />

      {/* Pause / Resume / Delete Confirmation Modal */}
      <WebsiteActionConfirmModal
        actionType={confirmState.actionType}
        website={confirmState.website}
        isBusy={confirmState.isBusy}
        error={confirmState.error}
        onCancel={() =>
          setConfirmState({ actionType: null, website: null, isBusy: false, error: '' })
        }
        onConfirm={handleConfirmAction}
      />
    </div>
  );
}
