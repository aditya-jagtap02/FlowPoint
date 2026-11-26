import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BillingPage from '../pages/BillingPage';
import AuditReportPage from '../pages/AuditReportPage';
import * as billingService from '../services/billingService';
import * as auditService from '../services/auditService';
import * as websiteService from '../services/websiteService';
import * as aiRecommendationService from '../services/aiRecommendationService';

describe('BillingPage Razorpay checkout modal lifecycle', () => {
  const baseBillingBundle = {
    subscription: {
      plan: 'FREE',
      effectivePlan: 'FREE',
      status: 'active',
      isCancelledInGracePeriod: false,
      currentPeriodEnd: null,
    },
    planDetails: {
      id: 'FREE',
      name: 'Free',
      tierOrder: 0,
      maxWebsites: 1,
      auditFrequencyMinutes: 1440,
      aiSuggestionsEnabled: false,
    },
    usage: { totalWebsites: 0, activeWebsites: 0, pausedWebsites: 0, maxWebsites: 1, overLimit: false },
    websites: [],
    payments: [],
    billingProvider: 'razorpay',
  };

  const plans = [
    { id: 'FREE', name: 'Free', amountInSubunits: 0, tierOrder: 0, description: 'Starter', features: ['1 website'] },
    { id: 'PRO', name: 'Pro', amountInSubunits: 149900, tierOrder: 1, description: 'Growth', features: ['10 websites'] },
    { id: 'BUSINESS', name: 'Business', amountInSubunits: 499900, tierOrder: 2, description: 'Scale', features: ['Unlimited'] },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(billingService, 'getPlansRequest').mockResolvedValue({ plans });
    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue(baseBillingBundle);
    vi.spyOn(billingService, 'checkoutRequest').mockResolvedValue({
      checkout: {
        provider: 'razorpay',
        planName: 'Pro',
        orderId: 'order_rzp_123',
        amount: 149900,
        currency: 'INR',
        keyId: 'rzp_test_key',
      },
    });
  });

  afterEach(() => {
    cleanup();
    delete window.Razorpay;
  });

  it('keeps checkout busy while modal is open, verifies payment once on success, and clears busy state', async () => {
    let capturedOptions;
    let openCalls = 0;

    window.Razorpay = function MockRazorpay(options) {
      capturedOptions = options;
      this.on = vi.fn();
      this.open = vi.fn(() => {
        openCalls += 1;
      });
    };

    const verifySpy = vi.spyOn(billingService, 'verifyPaymentRequest').mockResolvedValue({
      ...baseBillingBundle,
      subscription: {
        plan: 'PRO',
        effectivePlan: 'PRO',
        status: 'active',
        currentPeriodEnd: '2026-12-26T00:00:00.000Z',
      },
      planDetails: { ...baseBillingBundle.planDetails, id: 'PRO', name: 'Pro', tierOrder: 1, aiSuggestionsEnabled: true },
    });

    render(
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    );

    const upgradeBtn = await waitFor(() => screen.getByRole('button', { name: 'Upgrade to Pro' }));
    fireEvent.click(upgradeBtn);

    await waitFor(() => expect(openCalls).toBe(1));

    // Busy lock must remain active while non-blocking Razorpay modal is open.
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Upgrade to Business' }).disabled).toBe(true);

    await act(async () => {
      // Simulate double invocation edge case cleanly
      await capturedOptions.handler({
        razorpay_order_id: 'order_rzp_123',
        razorpay_payment_id: 'pay_rzp_456',
        razorpay_signature: 'sig_valid',
      });
      await capturedOptions.handler({
        razorpay_order_id: 'order_rzp_123',
        razorpay_payment_id: 'pay_rzp_456',
        razorpay_signature: 'sig_valid',
      });
    });

    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(verifySpy).toHaveBeenCalledWith({
      orderId: 'order_rzp_123',
      paymentId: 'pay_rzp_456',
      signature: 'sig_valid',
    });
    expect(screen.getByRole('status').textContent).toContain('Payment verified. Your Pro subscription is active');
  });

  it('handles payment.failed event and modal dismissal cleanly and resets busy state', async () => {
    let capturedOptions;
    const listeners = {};

    window.Razorpay = function MockRazorpay(options) {
      capturedOptions = options;
      this.on = vi.fn((event, cb) => {
        listeners[event] = cb;
      });
      this.open = vi.fn();
    };

    render(
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    );

    const upgradeProBtn = await waitFor(() => screen.getByRole('button', { name: 'Upgrade to Pro' }));
    fireEvent.click(upgradeProBtn);

    await waitFor(() => expect(typeof listeners['payment.failed']).toBe('function'));
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' }).disabled).toBe(true);

    act(() => {
      listeners['payment.failed']({
        error: { description: 'Insufficient funds' },
      });
    });

    expect(screen.getByRole('alert').textContent).toContain('Insufficient funds');
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' }).disabled).toBe(false);

    // Start checkout again and test modal.ondismiss()
    fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Business' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to Business' }).disabled).toBe(true));

    act(() => {
      capturedOptions.modal.ondismiss();
    });

    expect(screen.getByRole('alert').textContent).toContain('Checkout was closed before payment was completed');
    expect(screen.getByRole('button', { name: 'Upgrade to Business' }).disabled).toBe(false);
  });
});

describe('AuditReportPage filter debounce, error visibility, and failed audit retry', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('debounces URL filter input, displays page filter errors with Retry, and retries failed audits cleanly', async () => {
    vi.useFakeTimers();

    const completedAudit = {
      id: 'audit-completed-1',
      status: 'completed',
      website: { id: 'site-1', name: 'Docs Site', url: 'https://example.com' },
      targetUrl: 'https://example.com',
      triggerType: 'manual',
      overallScore: 88,
      categoryScores: { seo: 90, accessibility: 86, performance: 88 },
      findings: [],
      crawlStats: { pagesAnalyzed: 3, robotsTxtStatus: 'found', brokenLinksFound: 0, brokenLinksChecked: 2 },
    };

    vi.spyOn(auditService, 'getAuditDetailRequest').mockResolvedValue({ audit: completedAudit });
    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue({
      subscription: { plan: 'FREE', effectivePlan: 'FREE', status: 'active' },
      planDetails: { name: 'Free', aiSuggestionsEnabled: false },
    });
    vi.spyOn(aiRecommendationService, 'getAuditRecommendationsRequest').mockResolvedValue({
      status: 'not_generated',
      recommendation: null,
    });

    const getPagesSpy = vi
      .spyOn(auditService, 'getAuditPagesRequest')
      .mockResolvedValueOnce({
        pages: [],
        pagination: { page: 1, limit: 6, total: 0, pages: 0 },
      })
      .mockRejectedValueOnce(new Error('Failed to load filtered pages'))
      .mockResolvedValueOnce({
        pages: [],
        pagination: { page: 1, limit: 6, total: 0, pages: 0 },
      });

    render(
      <MemoryRouter initialEntries={['/audits/audit-completed-1']}>
        <Routes>
          <Route path="/audits/:id" element={<AuditReportPage />} />
        </Routes>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getPagesSpy).toHaveBeenCalledTimes(1);

    const urlInput = screen.getByPlaceholderText(/Filter by page URL/i);
    fireEvent.change(urlInput, { target: { value: 'p' } });
    fireEvent.change(urlInput, { target: { value: 'pr' } });
    fireEvent.change(urlInput, { target: { value: 'pricing' } });

    // No request triggered before 300ms debounce elapses
    expect(getPagesSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
    });

    expect(getPagesSpy).toHaveBeenCalledTimes(2);
    expect(getPagesSpy).toHaveBeenLastCalledWith(
      'audit-completed-1',
      expect.objectContaining({ url: 'pricing', page: 1 })
    );

    expect(screen.getByRole('alert').textContent).toContain('Failed to load filtered pages');

    const retryPagesBtn = screen.getByRole('button', { name: 'Retry' });
    await act(async () => {
      fireEvent.click(retryPagesBtn);
      await Promise.resolve();
    });

    expect(getPagesSpy).toHaveBeenCalledTimes(3);
  });

  it('queues a manual retry from a failed audit report while preserving view and showing quota/error state', async () => {
    vi.spyOn(auditService, 'getAuditDetailRequest').mockResolvedValue({
      audit: {
        id: 'audit-failed-1',
        status: 'failed',
        website: { id: 'site-7', name: 'Failed Target', url: 'https://example.com' },
        targetUrl: 'https://example.com',
        triggerType: 'manual',
        overallScore: null,
        categoryScores: {},
        findings: [],
        crawlStats: {},
        error: { code: 'TARGET_TIMEOUT', message: 'Target timed out' },
      },
    });
    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue({
      subscription: { plan: 'PRO', effectivePlan: 'PRO', status: 'active' },
      planDetails: { name: 'Pro', aiSuggestionsEnabled: true },
    });

    const triggerSpy = vi
      .spyOn(websiteService, 'triggerWebsiteAuditRequest')
      .mockRejectedValueOnce(
        Object.assign(new Error('Daily manual audit quota reached'), { status: 429 })
      )
      .mockResolvedValueOnce({
        audit: { id: 'audit-queued-99', status: 'queued' },
      });

    render(
      <MemoryRouter initialEntries={['/audits/audit-failed-1']}>
        <Routes>
          <Route path="/audits/:id" element={<AuditReportPage />} />
        </Routes>
      </MemoryRouter>
    );

    const retryBtn = await waitFor(() => screen.getByRole('button', { name: 'Retry Audit' }));
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Daily manual audit quota reached');
    });

    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'View Queued Audit' }).getAttribute('href')).toBe(
        '/audits/audit-queued-99'
      );
    });
    expect(triggerSpy).toHaveBeenCalledWith('site-7');
  });
});
