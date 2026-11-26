import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { BillingProvider } from './BillingProvider.js';

const timingSafeCompareHex = (expectedHex, providedHex) => {
  if (!expectedHex || !providedHex || typeof providedHex !== 'string') {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const providedBuf = Buffer.from(providedHex.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
};

export class MockBillingProvider extends BillingProvider {
  constructor() {
    super('mock');
    this.signingSecret =
      env.RAZORPAY_KEY_SECRET ||
      crypto.createHash('sha256').update(`${env.JWT_ACCESS_SECRET}:mock-billing`).digest('hex');
    this.webhookSecret =
      env.RAZORPAY_WEBHOOK_SECRET ||
      crypto.createHash('sha256').update(`${env.JWT_ACCESS_SECRET}:mock-webhook`).digest('hex');
  }

  async createOrder({ amount, currency, receipt }) {
    return {
      id: `order_mock_${crypto.randomBytes(8).toString('hex')}`,
      amount,
      currency,
      receipt,
    };
  }

  signPayment({ orderId, paymentId }) {
    return crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
  }

  verifyPaymentSignature({ orderId, paymentId, signature }) {
    if (!orderId || !paymentId || !signature) {
      return false;
    }
    const expectedSignature = this.signPayment({ orderId, paymentId });
    return timingSafeCompareHex(expectedSignature, signature);
  }

  signWebhook(rawBody) {
    const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    return crypto.createHmac('sha256', this.webhookSecret).update(payloadBuffer).digest('hex');
  }

  verifyWebhookSignature({ rawBody, signature }) {
    if (!rawBody || !signature) {
      return false;
    }
    const expectedSignature = this.signWebhook(rawBody);
    return timingSafeCompareHex(expectedSignature, signature);
  }

  async cancelSubscription(_providerSubscriptionId) {
    return { cancelled: true, provider: 'mock' };
  }

  getCheckoutClientOptions() {
    return {
      mockMode: true,
    };
  }
}
