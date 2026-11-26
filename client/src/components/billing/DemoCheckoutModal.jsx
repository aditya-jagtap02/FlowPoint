import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Loader2,
  Lock,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import {
  NETBANKING_BANKS,
  OTHER_BANKS_LIST,
  PAYMENT_METHODS,
  UPI_APPS,
  WALLET_PROVIDERS,
  detectCardBrand,
  formatCardNumber,
  formatExpiryInput,
  formatInrAmount,
  validateCardDetails,
  validateUpiId,
} from './checkoutConfig';

const METHOD_ICONS = {
  card: CreditCard,
  upi: Smartphone,
  netbanking: Building2,
  wallets: Wallet,
};

const formatDate = (value) => {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const getFocusableElements = (container) => {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.hasAttribute('hidden') && el.offsetParent !== null);
};

export function DemoCheckoutModal({
  checkoutOrder,
  onSubmitPayment,
  onRetryOrder,
  onClose,
  onGoToDashboard,
  processingDelayMs = 350,
}) {
  const modalRef = useRef(null);
  const closeButtonRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const delayTimerRef = useRef(null);

  const [selectedMethod, setSelectedMethod] = useState('card');
  const [stage, setStage] = useState('form'); // 'form' | 'processing' | 'success' | 'failure'
  const [simulatedOutcome, setSimulatedOutcome] = useState('success'); // 'success' | 'failure'
  const [submitError, setSubmitError] = useState('');
  const [isPreparingRetry, setIsPreparingRetry] = useState(false);

  // Card inputs (kept strictly ephemeral in local component state, never sent to backend)
  const [cardholderName, setCardholderName] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvv, setCvv] = useState('');
  const [cardErrors, setCardErrors] = useState({});

  // UPI state
  const [selectedUpiApp, setSelectedUpiApp] = useState('gpay');
  const [upiId, setUpiId] = useState('');
  const [upiError, setUpiError] = useState('');
  const [upiVerified, setUpiVerified] = useState(false);
  const [upiPendingApproval, setUpiPendingApproval] = useState(false);

  // Net Banking state
  const [selectedBankId, setSelectedBankId] = useState('hdfc');
  const [otherBankName, setOtherBankName] = useState(OTHER_BANKS_LIST[0]);
  const [bankAuthPending, setBankAuthPending] = useState(false);

  // Wallets state
  const [selectedWalletId, setSelectedWalletId] = useState('paytm');

  // Outcome result snapshot
  const [completionResult, setCompletionResult] = useState(null);

  useEffect(() => {
    isMountedRef.current = true;
    const previousFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    return () => {
      isMountedRef.current = false;
      window.clearTimeout(focusTimer);
      if (delayTimerRef.current) {
        window.clearTimeout(delayTimerRef.current);
      }
      document.body.style.overflow = previousOverflow;
      if (previousFocused && typeof previousFocused.focus === 'function') {
        previousFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (stage !== 'processing' && !isPreparingRetry) {
          event.preventDefault();
          onClose(stage === 'success' ? 'success' : stage === 'failure' ? 'failure' : 'cancelled');
        }
        return;
      }

      if (event.key === 'Tab' && modalRef.current) {
        const focusable = getFocusableElements(modalRef.current);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [stage, isPreparingRetry, onClose]);

  if (!checkoutOrder) {
    return null;
  }

  const amountLabel = formatInrAmount(checkoutOrder.amount);
  const cardBrand = detectCardBrand(cardNumber);

  const selectedBankLabel =
    selectedBankId === 'other'
      ? otherBankName
      : NETBANKING_BANKS.find((b) => b.id === selectedBankId)?.name || 'Selected Bank';

  const selectedUpiAppObj = UPI_APPS.find((app) => app.id === selectedUpiApp) || UPI_APPS[0];
  const selectedWalletObj =
    WALLET_PROVIDERS.find((w) => w.id === selectedWalletId) || WALLET_PROVIDERS[0];

  const handleSelectMethod = (methodId) => {
    if (stage === 'processing') return;
    setSelectedMethod(methodId);
    setSubmitError('');
    setCardErrors({});
    setUpiError('');
    setUpiPendingApproval(false);
    setBankAuthPending(false);
  };

  const resolveEffectiveOutcome = () => {
    if (simulatedOutcome === 'failure') {
      return 'failure';
    }
    if (selectedMethod === 'card' && cardNumber.replace(/\D/g, '').endsWith('0002')) {
      return 'failure';
    }
    if (selectedMethod === 'upi' && upiId.trim().toLowerCase() === 'fail@upi') {
      return 'failure';
    }
    return 'success';
  };

  const buildFailureReason = () => {
    if (selectedMethod === 'card') {
      return 'Simulated card authorization was declined by the demo issuer.';
    }
    if (selectedMethod === 'upi') {
      return 'Simulated UPI collect request expired or was declined in demo mode.';
    }
    if (selectedMethod === 'netbanking') {
      return `Simulated ${selectedBankLabel} authorization was declined in demo mode.`;
    }
    return `Simulated ${selectedWalletObj.name} wallet payment could not be completed.`;
  };

  const dispatchSimulatedPayment = async () => {
    if (isSubmittingRef.current || stage === 'processing') {
      return;
    }

    isSubmittingRef.current = true;
    setSubmitError('');
    setStage('processing');

    const outcome = resolveEffectiveOutcome();
    const failureReason = outcome === 'failure' ? buildFailureReason() : undefined;

    // Clear sensitive ephemeral card inputs right as simulated submission begins.
    setCvv('');

    try {
      if (processingDelayMs > 0) {
        await new Promise((resolve) => {
          delayTimerRef.current = window.setTimeout(() => {
            delayTimerRef.current = null;
            resolve();
          }, processingDelayMs);
        });
      }
      if (!isMountedRef.current) return;

      const result = await onSubmitPayment({
        orderId: checkoutOrder.orderId,
        outcome,
        failureReason,
        paymentMethod: selectedMethod,
      });
      if (!isMountedRef.current) return;

      setCompletionResult(result);
      if (result.paymentStatus === 'captured') {
        setCardholderName('');
        setCardNumber('');
        setExpiry('');
        setStage('success');
      } else {
        setStage('failure');
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setSubmitError(err.message || 'Unable to verify simulated payment with the server.');
      setStage('form');
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const handleCardSubmit = (event) => {
    event.preventDefault();
    const errors = validateCardDetails({ cardholderName, cardNumber, expiry, cvv });
    setCardErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    dispatchSimulatedPayment();
  };

  const handleVerifyUpiId = () => {
    const err = validateUpiId(upiId);
    setUpiError(err);
    if (err) {
      setUpiVerified(false);
      return false;
    }
    setUpiVerified(true);
    setUpiPendingApproval(true);
    return true;
  };

  const handleUpiSubmit = (event) => {
    event.preventDefault();
    if (selectedUpiApp === 'other') {
      if (!upiPendingApproval) {
        handleVerifyUpiId();
        return;
      }
    } else if (!upiPendingApproval) {
      if (upiId.trim()) {
        const err = validateUpiId(upiId);
        setUpiError(err);
        if (err) return;
      }
      setUpiError('');
      setUpiPendingApproval(true);
      return;
    }
    dispatchSimulatedPayment();
  };

  const handleNetBankingSubmit = (event) => {
    event.preventDefault();
    if (!bankAuthPending) {
      setBankAuthPending(true);
      return;
    }
    dispatchSimulatedPayment();
  };

  const handleWalletSubmit = (event) => {
    event.preventDefault();
    dispatchSimulatedPayment();
  };

  const handleTryAgain = async () => {
    if (isPreparingRetry) return;
    setSubmitError('');
    setIsPreparingRetry(true);
    try {
      await onRetryOrder(checkoutOrder.plan);
      setCompletionResult(null);
      setSimulatedOutcome('success');
      setUpiPendingApproval(false);
      setBankAuthPending(false);
      setStage('form');
    } catch (err) {
      setSubmitError(err.message || 'Unable to initialize a fresh retry order.');
    } finally {
      setIsPreparingRetry(false);
    }
  };

  const latestPayment = completionResult?.payments?.find(
    (p) => p.providerOrderId === checkoutOrder.orderId
  ) || completionResult?.payments?.[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-checkout-title"
    >
      <div
        ref={modalRef}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between bg-indigo-600 px-5 py-4 text-white sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/15 font-bold tracking-tight text-white">
              FP
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="demo-checkout-title" className="text-base font-semibold">
                  FlowPilot Checkout
                </h2>
                <span className="rounded-full bg-amber-300/20 px-2 py-0.5 text-[11px] font-medium text-amber-100 ring-1 ring-amber-200/40">
                  Demo Payment
                </span>
              </div>
              <p className="text-xs text-indigo-100">
                {checkoutOrder.planName} Plan · 30-day access · {amountLabel}
              </p>
            </div>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={() =>
              onClose(stage === 'success' ? 'success' : stage === 'failure' ? 'failure' : 'cancelled')
            }
            disabled={stage === 'processing' || isPreparingRetry}
            aria-label="Close checkout"
            className="rounded-lg p-1.5 text-indigo-100 transition hover:bg-white/15 hover:text-white disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Modal Body */}
        {stage === 'processing' ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-indigo-600" />
            <h3 className="mt-4 text-lg font-semibold text-slate-900">
              Verifying Simulated Payment
            </h3>
            <p className="mt-1 max-w-sm text-sm text-slate-600">
              Confirming order <span className="font-mono text-xs">{checkoutOrder.orderId}</span>{' '}
              for {amountLabel} with the FlowPilot billing backend. Please wait...
            </p>
            <div className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">
              <Lock className="h-3.5 w-3.5 text-indigo-600" />
              <span>Demo mode · No real payment is processed</span>
            </div>
          </div>
        ) : stage === 'success' ? (
          <div className="overflow-y-auto px-6 py-8 sm:px-8">
            <div className="mx-auto max-w-lg text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h3 className="mt-4 text-xl font-semibold text-slate-900">
                Payment Successful
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                Your simulated payment succeeded and your {completionResult?.planDetails?.name || checkoutOrder.planName}{' '}
                subscription is now active.
              </p>

              <div className="mt-6 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-slate-50 text-left text-sm">
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-slate-500">Order Reference</span>
                  <span className="font-mono text-xs font-medium text-slate-900">
                    {checkoutOrder.orderId}
                  </span>
                </div>
                {latestPayment?.providerPaymentId && (
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-slate-500">Transaction Reference</span>
                    <span className="font-mono text-xs font-medium text-slate-900">
                      {latestPayment.providerPaymentId}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-slate-500">Activated Plan</span>
                  <span className="font-semibold text-indigo-700">
                    {completionResult?.planDetails?.name || checkoutOrder.planName}
                  </span>
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-slate-500">Amount Paid</span>
                  <span className="font-semibold text-slate-900">{amountLabel}</span>
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-slate-500">Active Until</span>
                  <span className="font-medium text-slate-900">
                    {formatDate(completionResult?.subscription?.currentPeriodEnd)}
                  </span>
                </div>
              </div>

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  onClick={() => onClose('success')}
                  className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={onGoToDashboard}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  <span>Go to Dashboard</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        ) : stage === 'failure' ? (
          <div className="overflow-y-auto px-6 py-8 sm:px-8">
            <div className="mx-auto max-w-lg text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-100 text-red-600">
                <XCircle className="h-8 w-8" />
              </div>
              <h3 className="mt-4 text-xl font-semibold text-slate-900">
                Simulated Payment Unsuccessful
              </h3>
              <p className="mt-1.5 text-sm text-slate-600">
                {completionResult?.failureReason ||
                  'The simulated payment could not be completed. Your subscription remains unchanged.'}
              </p>

              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-left text-xs text-red-800">
                <p>
                  Order <span className="font-mono font-medium">{checkoutOrder.orderId}</span> was
                  recorded as <span className="font-semibold">failed</span>. No real funds were
                  charged and your active plan entitlements have not changed.
                </p>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-left text-xs text-red-700"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  onClick={() => onClose('failure')}
                  disabled={isPreparingRetry}
                  className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleTryAgain}
                  disabled={isPreparingRetry}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  {isPreparingRetry ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Preparing Retry...</span>
                    </>
                  ) : (
                    <span>Try Again</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid flex-1 overflow-y-auto md:grid-cols-[248px_1fr]">
            {/* Left Sidebar: Order Summary + Payment Method Navigation */}
            <aside className="flex flex-col justify-between border-b border-slate-200 bg-slate-50 p-4 md:border-b-0 md:border-r md:p-5">
              <div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Order Summary
                  </p>
                  <div className="mt-2 flex items-baseline justify-between">
                    <span className="text-sm font-semibold text-slate-900">
                      {checkoutOrder.planName} Plan
                    </span>
                    <span className="text-sm font-bold text-indigo-600">{amountLabel}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">Duration: 30 Days (Manual)</p>
                  <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
                    <span className="font-medium text-slate-600">Total Payable</span>
                    <span className="font-bold text-slate-900">{amountLabel}</span>
                  </div>
                  <p className="mt-1.5 truncate font-mono text-[10px] text-slate-400">
                    {checkoutOrder.orderId}
                  </p>
                </div>

                <p className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Payment Methods
                </p>

                <div
                  role="tablist"
                  aria-label="Payment Methods"
                  className="grid grid-cols-2 gap-2 md:grid-cols-1 md:gap-1.5"
                >
                  {PAYMENT_METHODS.map((method) => {
                    const Icon = METHOD_ICONS[method.id];
                    const isSelected = selectedMethod === method.id;
                    return (
                      <button
                        key={method.id}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => handleSelectMethod(method.id)}
                        className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition ${
                          isSelected
                            ? 'border-indigo-500 bg-white text-indigo-700 shadow-xs ring-1 ring-indigo-500/20'
                            : 'border-slate-200/80 bg-white/60 text-slate-700 hover:bg-white hover:text-slate-900'
                        }`}
                      >
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            isSelected ? 'text-indigo-600' : 'text-slate-500'
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold sm:text-sm">{method.label}</p>
                          <p className="hidden truncate text-[11px] text-slate-500 md:block">
                            {method.subtitle}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 hidden items-center gap-1.5 text-[11px] text-slate-500 md:flex">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Simulated checkout · No real credentials stored</span>
              </div>
            </aside>

            {/* Right Pane: Method Form + Demo Controls */}
            <div className="flex flex-col justify-between p-5 sm:p-6">
              <div>
                <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <p className="text-xs font-medium text-indigo-600">
                      Selected: {PAYMENT_METHODS.find((m) => m.id === selectedMethod)?.label}
                    </p>
                    <h3 className="text-base font-semibold text-slate-900">
                      Complete {checkoutOrder.planName} Upgrade
                    </h3>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] uppercase tracking-wide text-slate-400">Amount</p>
                    <p className="text-base font-bold text-slate-900">{amountLabel}</p>
                  </div>
                </div>

                {submitError && (
                  <div
                    role="alert"
                    className="mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}

                <div key={selectedMethod} className="transition-opacity duration-150">
                  {selectedMethod === 'card' && (
                    <form onSubmit={handleCardSubmit} noValidate className="space-y-3.5">
                      <div>
                        <label
                          htmlFor="demo-cardholder"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Cardholder Name
                        </label>
                        <input
                          id="demo-cardholder"
                          type="text"
                          autoComplete="off"
                          placeholder="Aarav Sharma"
                          value={cardholderName}
                          onChange={(e) => {
                            setCardholderName(e.target.value);
                            if (cardErrors.cardholderName) {
                              setCardErrors((prev) => ({ ...prev, cardholderName: '' }));
                            }
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                        />
                        {cardErrors.cardholderName && (
                          <p className="mt-1 text-xs text-red-600">{cardErrors.cardholderName}</p>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between">
                          <label
                            htmlFor="demo-card-number"
                            className="block text-xs font-medium text-slate-700"
                          >
                            Card Number
                          </label>
                          {cardBrand && (
                            <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                              {cardBrand}
                            </span>
                          )}
                        </div>
                        <input
                          id="demo-card-number"
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="4111 1111 1111 1111"
                          value={cardNumber}
                          onChange={(e) => {
                            setCardNumber(formatCardNumber(e.target.value));
                            if (cardErrors.cardNumber) {
                              setCardErrors((prev) => ({ ...prev, cardNumber: '' }));
                            }
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                        />
                        {cardErrors.cardNumber && (
                          <p className="mt-1 text-xs text-red-600">{cardErrors.cardNumber}</p>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="demo-card-expiry"
                            className="block text-xs font-medium text-slate-700"
                          >
                            Expiry Date (MM/YY)
                          </label>
                          <input
                            id="demo-card-expiry"
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="12/29"
                            maxLength={5}
                            value={expiry}
                            onChange={(e) => {
                              setExpiry((prev) => formatExpiryInput(e.target.value, prev));
                              if (cardErrors.expiry) {
                                setCardErrors((prev) => ({ ...prev, expiry: '' }));
                              }
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                          />
                          {cardErrors.expiry && (
                            <p className="mt-1 text-xs text-red-600">{cardErrors.expiry}</p>
                          )}
                        </div>

                        <div>
                          <label
                            htmlFor="demo-card-cvv"
                            className="block text-xs font-medium text-slate-700"
                          >
                            CVV
                          </label>
                          <input
                            id="demo-card-cvv"
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="123"
                            maxLength={4}
                            value={cvv}
                            onChange={(e) => {
                              setCvv(e.target.value.replace(/\D/g, '').slice(0, 4));
                              if (cardErrors.cvv) {
                                setCardErrors((prev) => ({ ...prev, cvv: '' }));
                              }
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                          />
                          {cardErrors.cvv && (
                            <p className="mt-1 text-xs text-red-600">{cardErrors.cvv}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-3 pt-2">
                        <button
                          type="button"
                          onClick={() => onClose('cancelled')}
                          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>Pay {amountLabel}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {selectedMethod === 'upi' && (
                    <form onSubmit={handleUpiSubmit} noValidate className="space-y-4">
                      {!upiPendingApproval ? (
                        <>
                          <div>
                            <p className="mb-2 text-xs font-medium text-slate-700">
                              Select a simulated UPI app
                            </p>
                            <div className="grid grid-cols-2 gap-2">
                              {UPI_APPS.map((app) => {
                                const isAppActive = selectedUpiApp === app.id;
                                return (
                                  <button
                                    key={app.id}
                                    type="button"
                                    onClick={() => {
                                      setSelectedUpiApp(app.id);
                                      setUpiError('');
                                      setUpiVerified(false);
                                    }}
                                    className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                                      isAppActive
                                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {app.name}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="demo-upi-id"
                              className="block text-xs font-medium text-slate-700"
                            >
                              {selectedUpiApp === 'other'
                                ? 'UPI ID'
                                : 'UPI ID (Optional for app selection)'}
                            </label>
                            <div className="mt-1 flex gap-2">
                              <input
                                id="demo-upi-id"
                                type="text"
                                autoComplete="off"
                                placeholder="demo@upi"
                                value={upiId}
                                onChange={(e) => {
                                  setUpiId(e.target.value);
                                  setUpiVerified(false);
                                  if (upiError) setUpiError('');
                                }}
                                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={handleVerifyUpiId}
                                className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                              >
                                Verify &amp; Continue
                              </button>
                            </div>
                            {upiError && <p className="mt-1 text-xs text-red-600">{upiError}</p>}
                          </div>

                          <div className="flex items-center justify-end gap-3 pt-1">
                            <button
                              type="button"
                              onClick={() => onClose('cancelled')}
                              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                            >
                              <span>Pay {amountLabel}</span>
                              <ArrowRight className="h-4 w-4" />
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="inline-block rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800">
                                Simulated UPI Pending State
                              </span>
                              <h4 className="mt-2 text-sm font-semibold text-slate-900">
                                {upiVerified && upiId.trim()
                                  ? `Awaiting demo approval from ${upiId.trim()}`
                                  : `Awaiting simulated ${selectedUpiAppObj.name} approval`}
                              </h4>
                              <p className="mt-1 text-xs text-slate-600">
                                No actual UPI collect request was sent. Confirm below to complete
                                this {amountLabel} demo transaction.
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <button
                              type="button"
                              onClick={() => setUpiPendingApproval(false)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                            >
                              <ArrowLeft className="h-3.5 w-3.5" />
                              <span>Change UPI option</span>
                            </button>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onClose('cancelled')}
                                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                <span>Pay {amountLabel}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </form>
                  )}

                  {selectedMethod === 'netbanking' && (
                    <form onSubmit={handleNetBankingSubmit} className="space-y-4">
                      {!bankAuthPending ? (
                        <>
                          <div>
                            <p className="mb-2 text-xs font-medium text-slate-700">
                              Select your demo bank
                            </p>
                            <div className="grid grid-cols-2 gap-2">
                              {NETBANKING_BANKS.map((bank) => {
                                const isActive = selectedBankId === bank.id;
                                return (
                                  <button
                                    key={bank.id}
                                    type="button"
                                    onClick={() => setSelectedBankId(bank.id)}
                                    className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-medium transition ${
                                      isActive
                                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-slate-100 text-[10px] font-bold text-slate-700">
                                      {bank.shortCode}
                                    </span>
                                    <span>{bank.name}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {selectedBankId === 'other' && (
                            <div>
                              <label
                                htmlFor="demo-other-bank"
                                className="block text-xs font-medium text-slate-700"
                              >
                                Choose another demo bank
                              </label>
                              <select
                                id="demo-other-bank"
                                value={otherBankName}
                                onChange={(e) => setOtherBankName(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                              >
                                {OTHER_BANKS_LIST.map((bankName) => (
                                  <option key={bankName} value={bankName}>
                                    {bankName}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          <div className="flex items-center justify-end gap-3 pt-1">
                            <button
                              type="button"
                              onClick={() => onClose('cancelled')}
                              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                            >
                              <span>Pay {amountLabel}</span>
                              <ArrowRight className="h-4 w-4" />
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                          <div>
                            <span className="inline-block rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                              Simulated Bank Authorization
                            </span>
                            <h4 className="mt-2 text-sm font-semibold text-slate-900">
                              {selectedBankLabel} — Demo Net Banking Portal
                            </h4>
                            <p className="mt-1 text-xs text-slate-600">
                              Simulated authorization screen for order{' '}
                              <span className="font-mono">{checkoutOrder.orderId}</span> ({amountLabel}
                              ). No external banking redirect occurs.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <button
                              type="button"
                              onClick={() => setBankAuthPending(false)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                            >
                              <ArrowLeft className="h-3.5 w-3.5" />
                              <span>Change bank</span>
                            </button>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onClose('cancelled')}
                                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                <span>Authorize &amp; Pay {amountLabel}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </form>
                  )}

                  {selectedMethod === 'wallets' && (
                    <form onSubmit={handleWalletSubmit} className="space-y-4">
                      <div>
                        <p className="mb-2 text-xs font-medium text-slate-700">
                          Select a simulated wallet
                        </p>
                        <div className="space-y-2">
                          {WALLET_PROVIDERS.map((wallet) => {
                            const isSelected = selectedWalletId === wallet.id;
                            return (
                              <button
                                key={wallet.id}
                                type="button"
                                onClick={() => setSelectedWalletId(wallet.id)}
                                className={`flex w-full items-center justify-between rounded-lg border px-3.5 py-2.5 text-left transition ${
                                  isSelected
                                    ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                <div>
                                  <p className="text-sm font-medium">{wallet.name}</p>
                                  <p className="text-xs text-slate-500">{wallet.note}</p>
                                </div>
                                <span
                                  className={`h-4 w-4 rounded-full border ${
                                    isSelected
                                      ? 'border-4 border-indigo-600 bg-white'
                                      : 'border-slate-300 bg-white'
                                  }`}
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-3 pt-1">
                        <button
                          type="button"
                          onClick={() => onClose('cancelled')}
                          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>Pay {amountLabel}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>

              {/* Clearly Labelled Demo Sandbox Simulation Footer (Not a production control) */}
              <div className="mt-5 rounded-lg border border-dashed border-amber-300 bg-amber-50/70 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-amber-900">
                    Test Simulation Outcome (Demo only):
                  </span>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-amber-900">
                      <input
                        type="radio"
                        name="demo-simulation-outcome"
                        value="success"
                        checked={simulatedOutcome === 'success'}
                        onChange={() => setSimulatedOutcome('success')}
                        className="accent-indigo-600"
                      />
                      <span>Success</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-amber-900">
                      <input
                        type="radio"
                        name="demo-simulation-outcome"
                        value="failure"
                        checked={simulatedOutcome === 'failure'}
                        onChange={() => setSimulatedOutcome('failure')}
                        className="accent-red-600"
                      />
                      <span>Simulate Failure</span>
                    </label>
                  </div>
                </div>
                <p className="mt-1 text-[11px] text-amber-800">
                  Simulated demo checkout — never enter real card, bank, or UPI credentials.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
