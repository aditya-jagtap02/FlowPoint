import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, CreditCard, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import {
  cancelSubscriptionRequest,
  changePlanRequest,
  checkoutRequest,
  getPlansRequest,
  getSubscriptionRequest,
  mockCompleteCheckoutRequest,
  selectActiveWebsiteRequest,
  verifyPaymentRequest,
} from '../services/billingService';

const STATUS_BADGE_STYLES = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-amber-50 text-amber-800 border-amber-200',
  expired: 'bg-slate-100 text-slate-700 border-slate-200',
  past_due: 'bg-red-50 text-red-700 border-red-200',
  halted: 'bg-red-50 text-red-700 border-red-200',
};

const formatPrice = (plan) => {
  if (!plan || plan.amountInSubunits === 0) {
    return 'Free';
  }
  return `₹${(plan.amountInSubunits / 100).toLocaleString('en-IN')}/mo`;
};

const formatDate = (value) => {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleDateString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const loadRazorpayCheckoutScript = () =>
  new Promise((resolve, reject) => {
    if (window.Razorpay) {
      resolve(window.Razorpay);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(window.Razorpay);
    script.onerror = () => reject(new Error('Failed to load Razorpay Checkout SDK'));
    document.body.appendChild(script);
  });

export default function BillingPage() {
  const [plans, setPlans] = useState([]);
  const [billingData, setBillingData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [activeCheckout, setActiveCheckout] = useState(null);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [pendingDowngradePlan, setPendingDowngradePlan] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadBillingState = useCallback(async () => {
    setError('');
    try {
      const [plansRes, subRes] = await Promise.all([
        getPlansRequest(),
        getSubscriptionRequest(),
      ]);
      if (!isMountedRef.current) return;
      setPlans(plansRes.plans || []);
      setBillingData(subRes);
    } catch (err) {
      if (!isMountedRef.current) return;
      setError(err.message || 'Failed to load billing details.');
    } finally {
      if (isMountedRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadBillingState();
  }, [loadBillingState]);

  const applyBillingResponse = (data) => {
    setBillingData({
      subscription: data.subscription,
      planDetails: data.planDetails,
      usage: data.usage,
      websites: data.websites,
      payments: data.payments,
      billingProvider: data.billingProvider,
    });
  };

  const handleStartCheckout = async (planId) => {
    if (busyAction) {
      return;
    }

    setError('');
    setFeedback(null);
    setBusyAction(`checkout:${planId}`);
    let keepBusyUntilModalCompletes = false;

    try {
      const res = await checkoutRequest(planId);
      if (!isMountedRef.current) return;
      const order = res.checkout;

      if (order.provider === 'razorpay') {
        const RazorpayCtor = await loadRazorpayCheckoutScript();
        if (typeof RazorpayCtor !== 'function') {
          throw new Error('Razorpay Checkout SDK is unavailable.');
        }

        let settled = false;
        let verificationStarted = false;

        const rzp = new RazorpayCtor({
          key: order.keyId,
          amount: order.amount,
          currency: order.currency,
          name: 'FlowPilot',
          description: `${order.planName} 30-Day Subscription`,
          order_id: order.orderId,
          handler: async (response) => {
            if (verificationStarted) {
              return;
            }
            verificationStarted = true;
            settled = true;
            if (!isMountedRef.current) return;
            setBusyAction('verify');
            try {
              const verified = await verifyPaymentRequest({
                orderId: response.razorpay_order_id,
                paymentId: response.razorpay_payment_id,
                signature: response.razorpay_signature,
              });
              if (!isMountedRef.current) return;
              applyBillingResponse(verified);
              setFeedback({
                type: 'success',
                message: `Payment verified. Your ${verified.planDetails.name} subscription is active until ${formatDate(verified.subscription.currentPeriodEnd)}.`,
              });
            } catch (verifyErr) {
              if (!isMountedRef.current) return;
              setFeedback({
                type: 'error',
                message: verifyErr.message || 'Payment verification failed.',
              });
            } finally {
              if (isMountedRef.current) {
                setBusyAction('');
              }
            }
          },
          modal: {
            ondismiss: () => {
              if (!isMountedRef.current || verificationStarted) {
                return;
              }
              setBusyAction('');
              if (!settled) {
                setFeedback({
                  type: 'error',
                  message:
                    'Checkout was closed before payment was completed. Your subscription remains unchanged.',
                });
              }
            },
          },
        });

        if (typeof rzp.on === 'function') {
          rzp.on('payment.failed', (failureEvent) => {
            if (!isMountedRef.current || verificationStarted) {
              return;
            }
            settled = true;
            const reason =
              failureEvent?.error?.description ||
              failureEvent?.error?.reason ||
              'Payment failed during checkout.';
            setFeedback({
              type: 'error',
              message: `Payment failed: ${reason} Your subscription remains unchanged.`,
            });
            setBusyAction('');
          });
        }

        setBusyAction('razorpay-open');
        keepBusyUntilModalCompletes = true;
        try {
          rzp.open();
        } catch (openErr) {
          keepBusyUntilModalCompletes = false;
          throw openErr;
        }
      } else {
        setActiveCheckout(order);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setError(err.message || 'Unable to start checkout.');
    } finally {
      if (!keepBusyUntilModalCompletes && isMountedRef.current) {
        setBusyAction('');
      }
    }
  };

  const handleMockOutcome = async (outcome) => {
    if (!activeCheckout) {
      return;
    }
    setError('');
    setFeedback(null);
    setBusyAction(`mock:${outcome}`);

    try {
      const res = await mockCompleteCheckoutRequest({
        orderId: activeCheckout.orderId,
        outcome,
        failureReason:
          outcome === 'failure' ? 'Simulated test payment failure from checkout modal' : undefined,
      });
      applyBillingResponse(res);
      setActiveCheckout(null);

      if (res.paymentStatus === 'captured') {
        setFeedback({
          type: 'success',
          message: `Test payment succeeded. ${res.planDetails.name} access is active until ${formatDate(res.subscription.currentPeriodEnd)}.`,
        });
      } else {
        setFeedback({
          type: 'error',
          message: `Payment failed: ${res.failureReason}. Your subscription remains unchanged.`,
        });
      }
    } catch (err) {
      setError(err.message || 'Unable to process mock checkout outcome.');
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmCancel = async () => {
    setError('');
    setFeedback(null);
    setBusyAction('cancel');

    try {
      const res = await cancelSubscriptionRequest();
      applyBillingResponse(res);
      setConfirmCancelOpen(false);
      setFeedback({
        type: 'success',
        message: `Subscription cancelled. Your ${res.planDetails.name} access remains active until ${formatDate(res.subscription.currentPeriodEnd)}.`,
      });
    } catch (err) {
      setError(err.message || 'Unable to cancel subscription.');
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmDowngrade = async (targetPlanId) => {
    setError('');
    setFeedback(null);
    setBusyAction(`downgrade:${targetPlanId}`);

    try {
      const res = await changePlanRequest({ plan: targetPlanId });
      applyBillingResponse(res);
      setPendingDowngradePlan(null);
      const paused = res.downgradeSummary?.pausedCount || 0;
      setFeedback({
        type: 'success',
        message:
          paused > 0
            ? `Plan changed to ${res.planDetails.name}. ${paused} excess website(s) were paused while preserving all data.`
            : `Plan changed to ${res.planDetails.name}.`,
      });
    } catch (err) {
      setError(err.message || 'Unable to change plan.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSelectActiveWebsite = async (websiteId) => {
    setError('');
    setFeedback(null);
    setBusyAction(`select-site:${websiteId}`);
    try {
      const res = await selectActiveWebsiteRequest(websiteId);
      applyBillingResponse(res);
      setFeedback({
        type: 'success',
        message: 'Updated active website selection.',
      });
    } catch (err) {
      setError(err.message || 'Unable to update active website.');
    } finally {
      setBusyAction('');
    }
  };

  if (isLoading) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
        Loading subscription and billing details...
      </section>
    );
  }

  const subscription = billingData?.subscription;
  const planDetails = billingData?.planDetails;
  const usage = billingData?.usage;
  const payments = billingData?.payments || [];
  const websites = billingData?.websites || [];
  const effectivePlanId = subscription?.effectivePlan || planDetails?.id || 'FREE';
  const currentTierOrder = planDetails?.tierOrder ?? 0;
  const isCancelledInGrace = Boolean(subscription?.isCancelledInGracePeriod);

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-indigo-600" />
              <h1 className="text-xl font-semibold text-slate-900">Subscription &amp; Billing</h1>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              Manage your FlowPilot plan, 30-day manual renewals, entitlements, and payment history.
            </p>
          </div>

          {subscription && (
            <span
              className={`rounded-full border px-3 py-1 text-xs font-medium capitalize ${
                STATUS_BADGE_STYLES[subscription.status] || STATUS_BADGE_STYLES.expired
              }`}
            >
              {subscription.status.replace('_', ' ')}
            </span>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`mt-4 flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${
              feedback.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        {isCancelledInGrace && (
          <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-medium">
              Access active until {formatDate(subscription.currentPeriodEnd)}
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Your {planDetails?.name} subscription is cancelled and will revert to Free after this
              date. Renewal is manual (no automatic recurring charges); renewing now adds 30 days
              to your remaining paid period.
            </p>
            <button
              type="button"
              onClick={() => handleStartCheckout(effectivePlanId)}
              disabled={Boolean(busyAction)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>
                {busyAction === `checkout:${effectivePlanId}`
                  ? 'Starting renewal...'
                  : `Renew ${planDetails?.name} (+30 days)`}
              </span>
            </button>
          </div>
        )}

        {subscription && planDetails && (
          <div className="mt-6 grid gap-4 rounded-md border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Effective Plan
              </p>
              <p className="mt-1 text-base font-semibold text-slate-900">{planDetails.name}</p>
              <p className="text-xs text-slate-500">
                Provider: {subscription.billingProvider} · Renewal: manual
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Website Usage
              </p>
              <p className="mt-1 text-base font-semibold text-slate-900">
                {usage?.activeWebsites ?? 0} active /{' '}
                {usage?.isUnlimitedWebsites ? 'Unlimited' : usage?.maxWebsites}
              </p>
              <p className="text-xs text-slate-500">
                {usage?.totalWebsites ?? 0} total ({usage?.pausedWebsites ?? 0} paused)
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Audit Schedule &amp; AI
              </p>
              <p className="mt-1 text-sm font-medium text-slate-900">
                Every {planDetails.auditFrequencyLabel}
              </p>
              <p className="text-xs text-slate-500">
                AI: {planDetails.aiSuggestionsEnabled ? 'Enabled' : 'Disabled'} · Priority:{' '}
                {planDetails.jobPriority}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {isCancelledInGrace ? 'Access Active Until' : 'Billing Period End'}
              </p>
              <p className="mt-1 text-sm font-medium text-slate-900">
                {formatDate(subscription.currentPeriodEnd)}
              </p>
              {effectivePlanId !== 'FREE' && subscription.status === 'active' && (
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleStartCheckout(effectivePlanId)}
                    disabled={Boolean(busyAction)}
                    className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                  >
                    Renew (+30 days)
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancelOpen(true)}
                    disabled={Boolean(busyAction)}
                    className="text-xs font-medium text-red-600 hover:text-red-700"
                  >
                    Cancel subscription
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {confirmCancelOpen && (
          <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-medium text-amber-900">
              Confirm subscription cancellation?
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Your {planDetails?.name} access will remain active until{' '}
              {formatDate(subscription?.currentPeriodEnd)}, then revert to the Free plan. Existing
              websites and reports remain preserved.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={handleConfirmCancel}
                disabled={busyAction === 'cancel'}
                className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {busyAction === 'cancel' ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmCancelOpen(false)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Keep Plan
              </button>
            </div>
          </div>
        )}

        {pendingDowngradePlan && (
          <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-medium text-amber-900">
              Confirm downgrade to {pendingDowngradePlan}?
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Any websites exceeding the {pendingDowngradePlan} plan limit will be paused while
              keeping all audit history intact. You can choose which website remains active below.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => handleConfirmDowngrade(pendingDowngradePlan)}
                disabled={busyAction === `downgrade:${pendingDowngradePlan}`}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {busyAction === `downgrade:${pendingDowngradePlan}`
                  ? 'Downgrading...'
                  : 'Confirm Downgrade'}
              </button>
              <button
                type="button"
                onClick={() => setPendingDowngradePlan(null)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      {activeCheckout && (
        <section className="rounded-lg border border-indigo-200 bg-indigo-50 p-6">
          <div className="flex items-center gap-2 text-indigo-900">
            <ShieldCheck className="h-5 w-5" />
            <h2 className="text-base font-semibold">
              Mock Test Checkout — {activeCheckout.planName} Plan (30 Days)
            </h2>
          </div>
          <p className="mt-1 text-sm text-indigo-800">
            Order <span className="font-mono">{activeCheckout.orderId}</span> created in{' '}
            <span className="font-medium">mock</span> billing mode. Amount:{' '}
            <strong>₹{(activeCheckout.amount / 100).toLocaleString('en-IN')}</strong>.
            Subscriptions activate only after backend payment verification.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => handleMockOutcome('success')}
              disabled={Boolean(busyAction)}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {busyAction === 'mock:success'
                ? 'Verifying...'
                : 'Complete Test Payment (Success)'}
            </button>
            <button
              type="button"
              onClick={() => handleMockOutcome('failure')}
              disabled={Boolean(busyAction)}
              className="rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
            >
              {busyAction === 'mock:failure'
                ? 'Recording failure...'
                : 'Simulate Payment Failure'}
            </button>
            <button
              type="button"
              onClick={() => setActiveCheckout(null)}
              disabled={Boolean(busyAction)}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Dismiss
            </button>
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-base font-semibold text-slate-900">Compare Plans</h2>
        <div className="grid gap-4 md:grid-cols-3">
          {plans.map((plan) => {
            const isEffectiveCurrent = plan.id === effectivePlanId;
            const isHigherTier = (plan.tierOrder ?? 0) > currentTierOrder;
            const isLowerTier = (plan.tierOrder ?? 0) < currentTierOrder;
            const canDowngradeToPlan =
              isLowerTier && (plan.id === 'FREE' || subscription?.status === 'active');

            return (
              <div
                key={plan.id}
                className={`flex flex-col justify-between rounded-lg border bg-white p-5 shadow-xs ${
                  isEffectiveCurrent ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-slate-900">{plan.name}</h3>
                    <span className="text-base font-bold text-indigo-600">
                      {formatPrice(plan)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{plan.description}</p>

                  <ul className="mt-4 space-y-2 text-sm text-slate-700">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-6">
                  {isEffectiveCurrent ? (
                    <span
                      className={`block w-full rounded-md py-2 text-center text-sm font-medium ${
                        isCancelledInGrace
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-indigo-50 text-indigo-700'
                      }`}
                    >
                      {isCancelledInGrace
                        ? `Access Active Until ${formatDate(subscription?.currentPeriodEnd)}`
                        : 'Current Plan'}
                    </span>
                  ) : isHigherTier ? (
                    <button
                      type="button"
                      onClick={() => handleStartCheckout(plan.id)}
                      disabled={Boolean(busyAction)}
                      className="w-full rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                    >
                      {busyAction === `checkout:${plan.id}`
                        ? 'Starting checkout...'
                        : `Upgrade to ${plan.name}`}
                    </button>
                  ) : canDowngradeToPlan ? (
                    <button
                      type="button"
                      onClick={() => setPendingDowngradePlan(plan.id)}
                      disabled={Boolean(busyAction)}
                      className="w-full rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      Downgrade to {plan.name}
                    </button>
                  ) : (
                    <span className="block w-full rounded-md bg-slate-100 py-2 text-center text-xs font-medium text-slate-500">
                      Renew active plan to downgrade
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {usage?.overLimit && websites.length > 0 && (
        <section className="rounded-lg border border-amber-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">
            Downgrade Limit Active ({usage.totalWebsites} stored / {usage.maxWebsites} allowed)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Your websites and audit history remain preserved. Choose which website stays active
            under your current plan, or upgrade to reactivate all websites.
          </p>
          <div className="mt-4 divide-y divide-slate-200 rounded-md border border-slate-200">
            {websites.map((site) => (
              <div key={site.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                <div>
                  <span className="font-medium text-slate-900">{site.name}</span>{' '}
                  <span className="text-xs text-slate-500">({site.url})</span>
                </div>
                {site.status === 'active' ? (
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                    Active
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSelectActiveWebsite(site.id)}
                    disabled={Boolean(busyAction)}
                    className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Set Active
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Payment History</h2>
        {payments.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No payment transactions recorded for this account yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Date</th>
                  <th className="py-2 pr-4">Plan</th>
                  <th className="py-2 pr-4">Order ID</th>
                  <th className="py-2 pr-4">Amount</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((payment) => (
                  <tr key={payment.id}>
                    <td className="py-2.5 pr-4 text-slate-600">{formatDate(payment.createdAt)}</td>
                    <td className="py-2.5 pr-4 font-medium text-slate-900">{payment.plan}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-600">
                      {payment.providerOrderId}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-900">
                      ₹{(payment.amount / 100).toLocaleString('en-IN')}
                    </td>
                    <td className="py-2.5">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                          payment.status === 'captured'
                            ? 'bg-emerald-50 text-emerald-700'
                            : payment.status === 'failed'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {payment.status}
                      </span>
                      {payment.failureReason && (
                        <span className="ml-2 text-xs text-red-600">{payment.failureReason}</span>
                      )}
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
