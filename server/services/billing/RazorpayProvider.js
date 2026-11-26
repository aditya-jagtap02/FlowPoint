import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { sanitizeSensitiveText } from '../../utils/sanitizeError.js';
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

const toSafeProviderError = (error, fallbackMessage) => {
  const statusCode =
    Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
      ? error.statusCode
      : 502;
  const rawDescription = error?.error?.description || error?.message || fallbackMessage;
  const safeError = new AppError(sanitizeSensitiveText(rawDescription), statusCode);
  safeError.providerCode = error?.error?.code || error?.code || 'RAZORPAY_ERROR';
  return safeError;
};

export class RazorpayProvider extends BillingProvider {
  constructor({
    keyId = env.RAZORPAY_KEY_ID,
    keySecret = env.RAZORPAY_KEY_SECRET,
    webhookSecret = env.RAZORPAY_WEBHOOK_SECRET,
    client = null,
  } = {}) {
    super('razorpay');
    this.keyId = keyId;
    this.keySecret = keySecret;
    this.webhookSecret = webhookSecret;

    if (!this.keyId || !this.keySecret || !this.webhookSecret) {
      throw new Error(
        'RazorpayProvider requires RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET'
      );
    }

    this.client =
      client ||
      new Razorpay({
        key_id: this.keyId,
        key_secret: this.keySecret,
      });
  }

  async createOrder({ amount, currency, receipt, notes }) {
    try {
      const order = await this.client.orders.create({
        amount,
        currency,
        receipt,
        notes,
      });

      return {
        id: order.id,
        amount: order.amount,
        currency: order.currency,
        receipt: order.receipt,
      };
    } catch (error) {
      throw toSafeProviderError(error, 'Failed to create payment order with Razorpay');
    }
  }

  verifyPaymentSignature({ orderId, paymentId, signature }) {
    if (!orderId || !paymentId || !signature) {
      return false;
    }
    const expectedSignature = crypto
      .createHmac('sha256', this.keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    return timingSafeCompareHex(expectedSignature, signature);
  }

  verifyWebhookSignature({ rawBody, signature }) {
    if (!this.webhookSecret || !rawBody || !signature) {
      return false;
    }
    const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    const expectedSignature = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(payloadBuffer)
      .digest('hex');

    return timingSafeCompareHex(expectedSignature, signature);
  }

  async cancelSubscription(_providerSubscriptionId) {
    // Phase 3.1 uses one-time 30-day Orders; no remote recurring subscription cancellation is invoked.
    return { cancelled: true, mode: 'manual_orders' };
  }

  getCheckoutClientOptions() {
    // Only the public Key ID is ever exposed to the frontend.
    return {
      keyId: this.keyId,
    };
  }
}
