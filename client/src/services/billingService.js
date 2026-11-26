import api from './api';

export const getPlansRequest = async () => {
  const { data } = await api.get('/billing/plans');
  return data;
};

export const getSubscriptionRequest = async () => {
  const { data } = await api.get('/billing/subscription');
  return data;
};

export const checkoutRequest = async (plan) => {
  const { data } = await api.post('/billing/checkout', { plan });
  return data;
};

export const verifyPaymentRequest = async ({ orderId, paymentId, signature }) => {
  const { data } = await api.post('/billing/verify', { orderId, paymentId, signature });
  return data;
};

export const mockCompleteCheckoutRequest = async ({ orderId, outcome, failureReason }) => {
  const { data } = await api.post('/billing/mock/complete', { orderId, outcome, failureReason });
  return data;
};

export const cancelSubscriptionRequest = async () => {
  const { data } = await api.post('/billing/cancel');
  return data;
};

export const changePlanRequest = async ({ plan, activeWebsiteId }) => {
  const { data } = await api.post('/billing/change-plan', {
    plan,
    ...(activeWebsiteId ? { activeWebsiteId } : {}),
  });
  return data;
};

export const selectActiveWebsiteRequest = async (websiteId) => {
  const { data } = await api.post('/billing/websites/select-active', { websiteId });
  return data;
};
