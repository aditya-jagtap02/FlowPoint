import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Clock,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  generateAuditRecommendationsRequest,
  getAuditRecommendationsRequest,
} from '../../services/aiRecommendationService';
import { isAxiosCancelError } from '../../services/api';
import { formatDateTime } from '../../utils/formatters';
import { AiRecommendationList } from './AiRecommendationList';

const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 12;

const ACTIVE_CONFLICT_CODES = new Set(['AI_GENERATION_IN_PROGRESS', 'AI_GENERATION_CONFLICT']);
const NON_POLLABLE_CONFLICT_CODES = new Set(['AUDIT_NOT_COMPLETED', 'AUDIT_EXECUTION_UNAVAILABLE']);

const isCanceledRequestError = (err) => Boolean(err?.isCanceled || isAxiosCancelError(err));

const formatAiErrorMessage = (err, fallbackMessage) => {
  if (!err) {
    return fallbackMessage;
  }
  if (err.status === 403) {
    return (
      err.message ||
      'AI recommendations require an active Pro or Business subscription.'
    );
  }
  if (err.status === 404) {
    return err.message || 'This audit or website is no longer accessible.';
  }
  if (err.status === 409) {
    if (err.code === 'AUDIT_NOT_COMPLETED') {
      return err.message || 'AI recommendations can only be generated for completed audits.';
    }
    if (err.code === 'AUDIT_EXECUTION_UNAVAILABLE') {
      return (
        err.message ||
        'Completed audit does not have a verified execution snapshot for AI analysis.'
      );
    }
    if (err.code === 'AI_GENERATION_CONFLICT') {
      return (
        err.message ||
        'AI generation lock expired prior to completion. Please check status or retry.'
      );
    }
    return (
      err.message ||
      'AI recommendation generation is already in progress for this audit.'
    );
  }
  if (err.status === 429) {
    return (
      err.message ||
      'AI generation or regeneration limit reached. Please wait before requesting another update.'
    );
  }
  if (err.status >= 500) {
    return (
      err.message ||
      'AI service is temporarily unavailable. Deterministic audit scores and findings below remain complete.'
    );
  }
  return err.message || fallbackMessage;
};

export function AiInsightsSection({
  auditId,
  auditStatus,
  subscriptionData,
  isSubscriptionLoading = false,
  subscriptionError = '',
  onRetrySubscription,
  onSelectAffectedPage,
}) {
  const [recommendationState, setRecommendationState] = useState('loading');
  const [recommendation, setRecommendation] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [accessDeniedByServer, setAccessDeniedByServer] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmRegenOpen, setConfirmRegenOpen] = useState(false);
  const [pollExhausted, setPollExhausted] = useState(false);
  const [isRegeneratingConflict, setIsRegeneratingConflict] = useState(false);

  const pollTimerRef = useRef(null);
  const pollCountRef = useRef(0);
  const activeAbortRef = useRef(null);
  const isMountedRef = useRef(true);
  const regenerationSnapshotRef = useRef(null);
  const isRegeneratingConflictRef = useRef(false);
  const recommendationStateRef = useRef('loading');
  recommendationStateRef.current = recommendationState;
  isRegeneratingConflictRef.current = isRegeneratingConflict;

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const subscription = subscriptionData?.subscription || null;
  const planDetails = subscriptionData?.planDetails || null;
  const hasVerifiedSubscription = Boolean(
    !isSubscriptionLoading && !subscriptionError && subscription
  );
  const isPaidPlanEligible = Boolean(
    hasVerifiedSubscription &&
      (subscription.status === 'active' || subscription.isCancelledInGracePeriod) &&
      planDetails?.aiSuggestionsEnabled
  );
  const isSubscriptionUnavailable = Boolean(
    !isSubscriptionLoading && (subscriptionError || !subscription)
  );
  const isConfirmedFreeOrIneligible = Boolean(
    accessDeniedByServer || (hasVerifiedSubscription && !isPaidPlanEligible)
  );
  const isEligibleForAi = !isConfirmedFreeOrIneligible && isPaidPlanEligible;

  const fetchRecommendations = useCallback(async () => {
    if (!auditId || auditStatus !== 'completed' || !isPaidPlanEligible || accessDeniedByServer) {
      return null;
    }

    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
    }
    const controller = new AbortController();
    activeAbortRef.current = controller;

    try {
      const res = await getAuditRecommendationsRequest(auditId, {
        signal: controller.signal,
      });
      if (!isMountedRef.current || controller.signal.aborted) {
        return null;
      }

      const nextRec = res.recommendation || null;
      const nextStatus = res.status || 'not_generated';
      setRecommendation((prev) => {
        if (nextStatus === 'failed' && prev?.status === 'ready') {
          return prev;
        }
        return nextRec;
      });

      if (isRegeneratingConflictRef.current) {
        const snapshot = regenerationSnapshotRef.current;
        const hasUpdatedSnapshot =
          nextStatus === 'ready' &&
          nextRec &&
          snapshot &&
          (nextRec.generationCount > snapshot.generationCount ||
            (nextRec.generatedAt && nextRec.generatedAt !== snapshot.generatedAt));

        if (hasUpdatedSnapshot) {
          isRegeneratingConflictRef.current = false;
          setIsRegeneratingConflict(false);
          regenerationSnapshotRef.current = null;
          setErrorMessage('');
          setRecommendationState('ready');
        } else if (nextStatus === 'failed') {
          isRegeneratingConflictRef.current = false;
          setIsRegeneratingConflict(false);
          regenerationSnapshotRef.current = null;
          setErrorMessage(
            nextRec?.error?.message || 'AI recommendation regeneration did not complete.'
          );
        }
        return { status: nextStatus, updated: Boolean(hasUpdatedSnapshot) };
      }

      setRecommendationState(nextStatus);
      setErrorMessage(nextStatus === 'failed' ? nextRec?.error?.message || '' : '');
      return { status: nextStatus, updated: false };
    } catch (err) {
      if (isCanceledRequestError(err) || !isMountedRef.current) {
        return null;
      }
      if (err.status === 403) {
        isRegeneratingConflictRef.current = false;
        setIsRegeneratingConflict(false);
        regenerationSnapshotRef.current = null;
        setAccessDeniedByServer(true);
        setRecommendationState('forbidden');
        setErrorMessage('');
        return { status: 'forbidden', updated: false };
      }
      if (err.status === 409 && NON_POLLABLE_CONFLICT_CODES.has(err.code)) {
        isRegeneratingConflictRef.current = false;
        setIsRegeneratingConflict(false);
        regenerationSnapshotRef.current = null;
        clearPollTimer();
      }
      setErrorMessage(
        formatAiErrorMessage(err, 'Unable to load AI recommendations right now.')
      );
      setRecommendationState((prev) => (prev === 'ready' ? 'ready' : 'error'));
      return { status: 'error', updated: false };
    }
  }, [
    auditId,
    auditStatus,
    isPaidPlanEligible,
    accessDeniedByServer,
    clearPollTimer,
  ]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearPollTimer();
      if (activeAbortRef.current) {
        activeAbortRef.current.abort();
      }
    };
  }, [clearPollTimer]);

  // Reset component state cleanly when switching to a different audit.
  useEffect(() => {
    clearPollTimer();
    pollCountRef.current = 0;
    regenerationSnapshotRef.current = null;
    setRecommendation(null);
    setErrorMessage('');
    setConfirmRegenOpen(false);
    setPollExhausted(false);
    setIsRegeneratingConflict(false);
    setIsSubmitting(false);
    setAccessDeniedByServer(false);
    setRecommendationState('loading');
  }, [auditId, clearPollTimer]);

  // Initial fetch once audit is completed and verified subscription eligibility is known.
  useEffect(() => {
    if (auditStatus !== 'completed') {
      return undefined;
    }
    if (isSubscriptionLoading) {
      return undefined;
    }
    if (accessDeniedByServer || (hasVerifiedSubscription && !isPaidPlanEligible)) {
      setRecommendationState('forbidden');
      return undefined;
    }
    if (!hasVerifiedSubscription) {
      return undefined;
    }

    fetchRecommendations();
    return undefined;
  }, [
    auditStatus,
    isSubscriptionLoading,
    hasVerifiedSubscription,
    isPaidPlanEligible,
    accessDeniedByServer,
    fetchRecommendations,
  ]);

  const isPollingActive =
    recommendationState === 'generating' || isRegeneratingConflict;

  // Bounded polling strategy when initial generation or a concurrent regeneration conflict is active.
  useEffect(() => {
    if (!isPollingActive) {
      clearPollTimer();
      pollCountRef.current = 0;
      return undefined;
    }

    if (pollExhausted) {
      return undefined;
    }

    const scheduleNextPoll = () => {
      clearPollTimer();
      pollTimerRef.current = setTimeout(async () => {
        if (!isMountedRef.current) {
          return;
        }
        pollCountRef.current += 1;
        const result = await fetchRecommendations();
        if (!isMountedRef.current || !result) {
          return;
        }

        const shouldContinueInitialPoll =
          recommendationStateRef.current === 'generating' && result.status === 'generating';
        const shouldContinueRegenPoll =
          isRegeneratingConflictRef.current && result.status === 'ready' && !result.updated;

        if (shouldContinueInitialPoll || shouldContinueRegenPoll) {
          if (pollCountRef.current >= MAX_POLL_ATTEMPTS) {
            setPollExhausted(true);
            if (isRegeneratingConflictRef.current) {
              isRegeneratingConflictRef.current = false;
              setIsRegeneratingConflict(false);
            }
          } else {
            scheduleNextPoll();
          }
        } else if (isRegeneratingConflictRef.current) {
          isRegeneratingConflictRef.current = false;
          setIsRegeneratingConflict(false);
        }
      }, POLL_INTERVAL_MS);
    };

    scheduleNextPoll();
    return () => clearPollTimer();
  }, [
    isPollingActive,
    pollExhausted,
    fetchRecommendations,
    clearPollTimer,
  ]);

  const handleGenerate = async ({ regenerate = false } = {}) => {
    if (isSubmitting || auditStatus !== 'completed') {
      return;
    }

    const hadPriorReady = recommendation?.status === 'ready';
    setConfirmRegenOpen(false);
    setErrorMessage('');
    setPollExhausted(false);
    setIsRegeneratingConflict(false);
    setIsSubmitting(true);

    if (!hadPriorReady) {
      setRecommendationState('generating');
    }

    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
    }
    const controller = new AbortController();
    activeAbortRef.current = controller;

    try {
      const res = await generateAuditRecommendationsRequest(auditId, {
        regenerate,
        signal: controller.signal,
      });
      if (!isMountedRef.current || controller.signal.aborted) {
        return;
      }

      regenerationSnapshotRef.current = null;
      setIsRegeneratingConflict(false);
      setRecommendation(res.recommendation || null);
      setRecommendationState(res.status || 'ready');
    } catch (err) {
      if (isCanceledRequestError(err) || !isMountedRef.current) {
        return;
      }

      if (err.status === 403) {
        setAccessDeniedByServer(true);
        setRecommendationState('forbidden');
        return;
      }

      if (err.status === 409) {
        const errCode = err.code || '';
        const isNonPollable409 = NON_POLLABLE_CONFLICT_CODES.has(errCode);
        const isExplicitActiveConflict = ACTIVE_CONFLICT_CODES.has(errCode);
        const shouldPollConflict =
          !isNonPollable409 && (isExplicitActiveConflict || !errCode);

        setErrorMessage(formatAiErrorMessage(err));

        if (!shouldPollConflict) {
          clearPollTimer();
          setIsRegeneratingConflict(false);
          setRecommendationState(hadPriorReady ? 'ready' : 'error');
          return;
        }

        setPollExhausted(false);
        if (hadPriorReady) {
          regenerationSnapshotRef.current = {
            generationCount: recommendation?.generationCount ?? 0,
            generatedAt: recommendation?.generatedAt ?? null,
          };
          setIsRegeneratingConflict(true);
          setRecommendationState('ready');
        } else {
          setRecommendationState('generating');
          await fetchRecommendations();
        }
        return;
      }

      setErrorMessage(
        formatAiErrorMessage(
          err,
          regenerate
            ? 'Failed to regenerate AI recommendations.'
            : 'Failed to generate AI recommendations.'
        )
      );

      if (hadPriorReady) {
        // Preserve existing ready recommendations cleanly on failed regeneration.
        setRecommendationState('ready');
      } else {
        setRecommendationState('failed');
      }
    } finally {
      if (isMountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  const priorityAndSeverityCounts = useMemo(() => {
    const items = recommendation?.items || [];
    const counts = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const item of items) {
      if (item.severity === 'critical') counts.critical += 1;
      if (item.priority === 'high') counts.high += 1;
      else if (item.priority === 'medium') counts.medium += 1;
      else if (item.priority === 'low') counts.low += 1;
    }
    return counts;
  }, [recommendation]);

  if (auditStatus !== 'completed') {
    return (
      <section
        aria-labelledby="ai-insights-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-indigo-600" />
          <h2 id="ai-insights-heading" className="text-lg font-semibold text-slate-900">
            AI Insights
          </h2>
        </div>
        <p className="mt-2 text-sm text-slate-600">
          AI remediation recommendations become available once an audit completes successfully.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="ai-insights-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
    >
      {/* Header Row */}
      <div className="flex flex-col gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-5 w-5 text-indigo-600" />
            <h2 id="ai-insights-heading" className="text-lg font-semibold text-slate-900">
              AI Insights
            </h2>
            {recommendation?.status === 'ready' && (
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                Ready
              </span>
            )}
            {(recommendationState === 'generating' || isSubmitting) && (
              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Generating</span>
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Actionable remediation guidance generated strictly from this completed audit&apos;s verified findings. Deterministic scores remain unchanged.
          </p>
          {recommendation?.generatedAt && (
            <p className="mt-1 text-xs text-slate-500">
              Last generated: <strong>{formatDateTime(recommendation.generatedAt)}</strong>
              {recommendation.generationCount > 0 && (
                <span> · Runs on this audit: {recommendation.generationCount}</span>
              )}
            </p>
          )}
        </div>

        {/* Eligible Controls */}
        {!isSubscriptionLoading && isEligibleForAi && (
          <div className="flex flex-wrap items-center gap-2">
            {recommendation?.status === 'ready' ? (
              confirmRegenOpen ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
                  <span className="font-medium text-amber-900">
                    Replace current recommendations?
                  </span>
                  <button
                    type="button"
                    disabled={isSubmitting || isRegeneratingConflict}
                    onClick={() => handleGenerate({ regenerate: true })}
                    className="rounded-md bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
                  >
                    Confirm Regenerate
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setConfirmRegenOpen(false)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isSubmitting || isRegeneratingConflict || recommendationState === 'generating'}
                  onClick={() => setConfirmRegenOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      isSubmitting || isRegeneratingConflict ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {isSubmitting || isRegeneratingConflict ? 'Regenerating...' : 'Regenerate'}
                  </span>
                </button>
              )
            ) : recommendationState === 'not_generated' || recommendationState === 'failed' || recommendationState === 'error' ? (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleGenerate({ regenerate: false })}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {recommendationState === 'failed' || recommendationState === 'error'
                    ? 'Retry Generation'
                    : 'Generate Recommendations'}
                </span>
              </button>
            ) : null}
          </div>
        )}
      </div>

      {/* Inline Error Banner (preserves prior ready items if present) */}
      {errorMessage && (
        <div
          role="alert"
          className="mt-4 flex flex-col justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <span>{errorMessage}</span>
          </div>
          {isEligibleForAi && !isSubmitting && (
            <button
              type="button"
              onClick={() =>
                recommendation?.status === 'ready'
                  ? setErrorMessage('')
                  : handleGenerate({ regenerate: false })
              }
              className="self-start rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 sm:self-auto"
            >
              {recommendation?.status === 'ready' ? 'Dismiss' : 'Retry'}
            </button>
          )}
        </div>
      )}

      {/* Body States */}
      <div className="mt-5">
        {isSubscriptionLoading ? (
          <div role="status" aria-live="polite" className="space-y-3">
            <p className="text-xs text-slate-500">Loading subscription and AI Insights…</p>
            <div className="h-20 animate-pulse rounded-lg bg-slate-100" />
            <div className="h-28 animate-pulse rounded-lg bg-slate-100" />
          </div>
        ) : isConfirmedFreeOrIneligible || recommendationState === 'forbidden' ? (
          <div className="flex flex-col justify-between gap-4 rounded-xl border border-indigo-200 bg-indigo-50/60 p-5 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-600 shadow-xs">
                <Lock className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Pro &amp; Business Feature
                </h3>
                <p className="mt-1 text-sm text-slate-700">
                  AI-powered optimization recommendations are available on active Pro and Business plans. Upgrade your subscription to unlock tailored fixes and priority guidance for every completed audit.
                </p>
              </div>
            </div>
            <Link
              to="/billing"
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              Upgrade Plan
            </Link>
          </div>
        ) : isSubscriptionUnavailable ? (
          <div
            role="alert"
            className="flex flex-col justify-between gap-4 rounded-xl border border-amber-200 bg-amber-50 p-5 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Unable to Verify Subscription Status
                </h3>
                <p className="mt-1 text-sm text-slate-700">
                  {subscriptionError ||
                    'Your subscription details could not be loaded right now, so AI Insights eligibility cannot be verified.'}
                </p>
              </div>
            </div>
            {onRetrySubscription && (
              <button
                type="button"
                onClick={onRetrySubscription}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-4 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry Subscription Check</span>
              </button>
            )}
          </div>
        ) : recommendationState === 'loading' ? (
          <div role="status" aria-live="polite" className="space-y-3">
            <p className="text-xs text-slate-500">Loading AI Insights…</p>
            <div className="h-20 animate-pulse rounded-lg bg-slate-100" />
            <div className="h-28 animate-pulse rounded-lg bg-slate-100" />
          </div>
        ) : recommendationState === 'not_generated' ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-6 text-center">
            <p className="text-sm font-medium text-slate-900">
              AI recommendations have not been generated for this audit yet.
            </p>
            <p className="mx-auto mt-1 max-w-xl text-xs text-slate-600">
              Generate prioritized developer guidance, impact explanations, and affected-page references based on the completed audit findings below.
            </p>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleGenerate({ regenerate: false })}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" />
              <span>Generate Recommendations</span>
            </button>
          </div>
        ) : recommendationState === 'generating' && recommendation?.status !== 'ready' ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-6"
          >
            <div className="flex items-center gap-3">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  FlowPilot is analyzing the completed audit findings…
                </p>
                <p className="mt-0.5 text-xs text-slate-600">
                  {pollExhausted
                    ? 'Generation is still finishing on the server. Click Check Status below to refresh.'
                    : 'Checking status automatically without starting duplicate requests.'}
                </p>
              </div>
            </div>

            {pollExhausted && (
              <button
                type="button"
                onClick={() => {
                  pollCountRef.current = 0;
                  setPollExhausted(false);
                  fetchRecommendations();
                }}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <Clock className="h-3.5 w-3.5" />
                <span>Check Status</span>
              </button>
            )}

            <div className="mt-4 space-y-2.5">
              <div className="h-16 animate-pulse rounded-lg bg-white/80" />
              <div className="h-24 animate-pulse rounded-lg bg-white/80" />
            </div>
          </div>
        ) : recommendation?.status === 'ready' ? (
          <div className="space-y-5">
            {(isSubmitting || isRegeneratingConflict) && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-medium text-indigo-800"
              >
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  FlowPilot is regenerating recommendations. Existing guidance stays visible until the update finishes.
                </span>
              </div>
            )}

            {/* Executive Summary + Real Priority/Severity Counts */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              {recommendation.overallSummary && (
                <p className="text-sm text-slate-800">{recommendation.overallSummary}</p>
              )}
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg border border-red-200 bg-white px-3 py-2">
                  <p className="text-xs text-red-700">Critical Severity</p>
                  <p className="text-lg font-semibold text-red-800">
                    {priorityAndSeverityCounts.critical}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <p className="text-xs text-slate-600">High Priority</p>
                  <p className="text-lg font-semibold text-slate-900">
                    {priorityAndSeverityCounts.high}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <p className="text-xs text-slate-600">Medium Priority</p>
                  <p className="text-lg font-semibold text-slate-900">
                    {priorityAndSeverityCounts.medium}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <p className="text-xs text-slate-600">Low Priority</p>
                  <p className="text-lg font-semibold text-slate-900">
                    {priorityAndSeverityCounts.low}
                  </p>
                </div>
              </div>
            </div>

            <AiRecommendationList
              items={recommendation.items}
              onSelectAffectedPage={onSelectAffectedPage}
            />
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-600">
            AI recommendations could not be loaded for this audit. Click Retry Generation above to try again.
          </div>
        )}
      </div>
    </section>
  );
}
