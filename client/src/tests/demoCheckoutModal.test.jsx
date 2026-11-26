import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BillingPage from '../pages/BillingPage';
import * as billingService from '../services/billingService';

const PLANS = [
  {
    id: 'FREE',
    name: 'Free',
    amountInSubunits: 0,
    tierOrder: 0,
    description: 'Starter',
    features: ['1 website'],
  },
  {
    id: 'PRO',
    name: 'Pro',
    amountInSubunits: 199900,
    tierOrder: 1,
    description: 'Growth',
    features: ['10 websites'],
  },
  {
    id: 'BUSINESS',
    name: 'Business',
    amountInSubunits: 499900,
    tierOrder: 2,
    description: 'Scale',
    features: ['Unlimited websites'],
  },
];

const makeFreeBundle = (payments = []) => ({
  subscription: {
    plan: 'FREE',
    effectivePlan: 'FREE',
    status: 'active',
    billingProvider: 'mock',
    isCancelledInGracePeriod: false,
    currentPeriodEnd: null,
  },
  planDetails: {
    id: 'FREE',
    name: 'Free',
    tierOrder: 0,
    maxWebsites: 1,
    auditFrequencyMinutes: 1440,
    auditFrequencyLabel: '24 hours',
    aiSuggestionsEnabled: false,
    jobPriority: 'normal',
  },
  usage: { totalWebsites: 0, activeWebsites: 0, pausedWebsites: 0, maxWebsites: 1, overLimit: false },
  websites: [],
  payments,
  billingProvider: 'mock',
});

const makePaidBundle = ({ plan = 'PRO', orderId = 'order_mock_pro_1', paymentId = 'pay_mock_1' } = {}) => {
  const isBusiness = plan === 'BUSINESS';
  const amount = isBusiness ? 499900 : 199900;
  return {
    subscription: {
      plan,
      effectivePlan: plan,
      status: 'active',
      billingProvider: 'mock',
      isCancelledInGracePeriod: false,
      currentPeriodEnd: '2026-12-26T00:00:00.000Z',
    },
    planDetails: {
      id: plan,
      name: isBusiness ? 'Business' : 'Pro',
      tierOrder: isBusiness ? 2 : 1,
      maxWebsites: isBusiness ? null : 10,
      isUnlimitedWebsites: isBusiness,
      auditFrequencyMinutes: isBusiness ? 15 : 60,
      auditFrequencyLabel: isBusiness ? '15 minutes' : '1 hour',
      aiSuggestionsEnabled: true,
      jobPriority: isBusiness ? 'high' : 'normal',
    },
    usage: {
      totalWebsites: 0,
      activeWebsites: 0,
      pausedWebsites: 0,
      maxWebsites: isBusiness ? null : 10,
      isUnlimitedWebsites: isBusiness,
      overLimit: false,
    },
    websites: [],
    payments: [
      {
        id: 'pay_rec_1',
        plan,
        provider: 'mock',
        providerOrderId: orderId,
        providerPaymentId: paymentId,
        amount,
        currency: 'INR',
        status: 'captured',
        failureReason: null,
        createdAt: '2026-11-26T00:00:00.000Z',
      },
    ],
    billingProvider: 'mock',
  };
};

describe('BillingPage Razorpay-inspired Demo Checkout Modal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(billingService, 'getPlansRequest').mockResolvedValue({
      billingProvider: 'mock',
      plans: PLANS,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('opens Pro (₹1,999) and Business (₹4,999) demo checkout and keeps subscription unchanged on close', async () => {
    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue(makeFreeBundle());
    const checkoutSpy = vi
      .spyOn(billingService, 'checkoutRequest')
      .mockResolvedValueOnce({
        checkout: {
          provider: 'mock',
          orderId: 'order_mock_pro_1',
          amount: 199900,
          currency: 'INR',
          plan: 'PRO',
          planName: 'Pro',
        },
      })
      .mockResolvedValueOnce({
        checkout: {
          provider: 'mock',
          orderId: 'order_mock_biz_1',
          amount: 499900,
          currency: 'INR',
          plan: 'BUSINESS',
          planName: 'Business',
        },
      });
    const completeSpy = vi.spyOn(billingService, 'mockCompleteCheckoutRequest');

    render(
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Upgrade to Pro' })));
    const dialog = await waitFor(() => screen.getByRole('dialog'));
    expect(within(dialog).getByText('₹1,999').textContent).toBe('₹1,999');
    expect(within(dialog).getByText(/Duration: 30 Days/i)).toBeTruthy();
    expect(within(dialog).getByText(/Demo Payment/i)).toBeTruthy();

    // Closing via Escape does not activate subscription or submit mock payment
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(completeSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/Checkout was closed before payment was completed/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Business' }));
    const bizDialog = await waitFor(() => screen.getByRole('dialog'));
    expect(within(bizDialog).getAllByText('₹4,999').length).toBeGreaterThanOrEqual(1);
    expect(checkoutSpy).toHaveBeenCalledTimes(2);
    expect(completeSpy).not.toHaveBeenCalled();
  });

  it('validates card & UPI inputs, formats card number, and blocks invalid submissions', async () => {
    vi.spyOn(billingService, 'getSubscriptionRequest').mockResolvedValue(makeFreeBundle());
    vi.spyOn(billingService, 'checkoutRequest').mockResolvedValue({
      checkout: {
        provider: 'mock',
        orderId: 'order_mock_val_1',
        amount: 199900,
        currency: 'INR',
        plan: 'PRO',
        planName: 'Pro',
      },
    });
    const completeSpy = vi.spyOn(billingService, 'mockCompleteCheckoutRequest');

    render(
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Upgrade to Pro' })));
    const dialog = await waitFor(() => screen.getByRole('dialog'));

    // Empty / invalid Card submission shows inline validation errors
    const cardInput = within(dialog).getByLabelText('Card Number');
    fireEvent.change(cardInput, { target: { value: '4111111111111111' } });
    expect(cardInput.value).toBe('4111 1111 1111 1111');
    expect(within(dialog).getByText('Visa')).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Expiry Date (MM/YY)'), {
      target: { value: '01/20' },
    });
    fireEvent.change(within(dialog).getByLabelText('CVV'), { target: { value: '12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Pay ₹1,999/i }));

    expect(within(dialog).getByText('Enter the cardholder name.')).toBeTruthy();
    expect(within(dialog).getByText('Card expiry date cannot be in the past.')).toBeTruthy();
    expect(within(dialog).getByText('CVV must be 3 or 4 digits.')).toBeTruthy();
    expect(completeSpy).not.toHaveBeenCalled();

    // Switch across all 4 payment methods cleanly
    fireEvent.click(within(dialog).getByRole('tab', { name: /Net Banking/i }));
    expect(within(dialog).getByText('HDFC Bank')).toBeTruthy();
    expect(within(dialog).getByText('Other banks')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('tab', { name: /Wallets/i }));
    expect(within(dialog).getByText('Amazon Pay')).toBeTruthy();
    expect(within(dialog).getByText('Mobikwik')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('tab', { name: /UPI/i }));
    expect(within(dialog).getByText('Google Pay')).toBeTruthy();
    expect(within(dialog).getByText('PhonePe')).toBeTruthy();

    // Invalid UPI ID shows validation error
    fireEvent.change(within(dialog).getByLabelText(/UPI ID/i), {
      target: { value: 'invalid-upi' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Verify & Continue/i }));
    expect(
      within(dialog).getByText(/Enter a valid UPI ID format/i)
    ).toBeTruthy();
    expect(completeSpy).not.toHaveBeenCalled();
  });

  it('handles failure, retry with fresh order, payment history, Go to Dashboard, and reload persistence', async () => {
    const failedHistoryBundle = makeFreeBundle([
      {
        id: 'pay_fail_1',
        plan: 'PRO',
        provider: 'mock',
        providerOrderId: 'order_mock_attempt_1',
        providerPaymentId: null,
        amount: 199900,
        currency: 'INR',
        status: 'failed',
        failureReason: 'Simulated Net Banking failure',
        createdAt: '2026-11-26T00:00:00.000Z',
      },
    ]);
    const paidBundle = makePaidBundle({
      plan: 'PRO',
      orderId: 'order_mock_attempt_2',
      paymentId: 'pay_mock_success_2',
    });

    vi.spyOn(billingService, 'getSubscriptionRequest')
      .mockResolvedValueOnce(makeFreeBundle())
      .mockResolvedValueOnce(paidBundle);

    const checkoutSpy = vi
      .spyOn(billingService, 'checkoutRequest')
      .mockResolvedValueOnce({
        checkout: {
          provider: 'mock',
          orderId: 'order_mock_attempt_1',
          amount: 199900,
          currency: 'INR',
          plan: 'PRO',
          planName: 'Pro',
        },
      })
      .mockResolvedValueOnce({
        checkout: {
          provider: 'mock',
          orderId: 'order_mock_attempt_2',
          amount: 199900,
          currency: 'INR',
          plan: 'PRO',
          planName: 'Pro',
        },
      });

    const completeSpy = vi
      .spyOn(billingService, 'mockCompleteCheckoutRequest')
      .mockResolvedValueOnce({
        paymentStatus: 'failed',
        failureReason: 'Simulated Net Banking failure',
        ...failedHistoryBundle,
      })
      .mockResolvedValueOnce({
        paymentStatus: 'captured',
        ...paidBundle,
      });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/billing']}>
        <Routes>
          <Route path="/billing" element={<BillingPage />} />
          <Route path="/dashboard" element={<div>Dashboard Route Reached</div>} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Upgrade to Pro' })));
    const dialog = await waitFor(() => screen.getByRole('dialog'));

    // Choose Net Banking -> ICICI Bank -> Simulated Failure
    fireEvent.click(within(dialog).getByRole('tab', { name: /Net Banking/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /ICICI Bank/i }));
    fireEvent.click(within(dialog).getByLabelText('Simulate Failure'));
    fireEvent.click(within(dialog).getByRole('button', { name: /Pay ₹1,999/i }));

    // Bank authorization step appears before submission
    expect(within(dialog).getByText('Simulated Bank Authorization')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Authorize & Pay ₹1,999/i }));

    await waitFor(() =>
      expect(within(dialog).getByRole('heading', { name: 'Simulated Payment Unsuccessful' })).toBeTruthy()
    );
    expect(completeSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        orderId: 'order_mock_attempt_1',
        outcome: 'failure',
      })
    );

    // Retry creates fresh order and completes via Wallets
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(checkoutSpy).toHaveBeenCalledTimes(2));

    fireEvent.click(within(dialog).getByRole('tab', { name: /Wallets/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Paytm/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Pay ₹1,999/i }));

    await waitFor(() =>
      expect(within(dialog).getByRole('heading', { name: 'Payment Successful' })).toBeTruthy()
    );
    expect(within(dialog).getByText('order_mock_attempt_2')).toBeTruthy();
    expect(within(dialog).getByText('pay_mock_success_2')).toBeTruthy();

    // Verify Go to Dashboard navigation
    fireEvent.click(within(dialog).getByRole('button', { name: /Go to Dashboard/i }));
    await waitFor(() => expect(screen.getByText('Dashboard Route Reached')).toBeTruthy());

    // Simulate reload verifying persisted backend subscription and Payment History
    unmount();
    render(
      <MemoryRouter initialEntries={['/billing']}>
        <Routes>
          <Route path="/billing" element={<BillingPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('order_mock_attempt_2')).toBeTruthy());
    expect(screen.getByText('captured')).toBeTruthy();
    expect(screen.getByText(/AI: Enabled/i)).toBeTruthy();
  });
});
