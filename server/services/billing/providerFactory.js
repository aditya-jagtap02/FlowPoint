import { env } from '../../config/env.js';
import { MockBillingProvider } from './MockBillingProvider.js';
import { RazorpayProvider } from './RazorpayProvider.js';

let cachedProvider = null;

export const getBillingProvider = () => {
  if (cachedProvider) {
    return cachedProvider;
  }

  if (env.BILLING_PROVIDER === 'razorpay') {
    cachedProvider = new RazorpayProvider();
  } else {
    cachedProvider = new MockBillingProvider();
  }

  return cachedProvider;
};

export const resetBillingProviderCache = () => {
  cachedProvider = null;
};
