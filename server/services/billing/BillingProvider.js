export class BillingProvider {
  constructor(providerName) {
    this.providerName = providerName;
  }

  async createOrder(_params) {
    throw new Error(`${this.providerName}: createOrder() is not implemented`);
  }

  verifyPaymentSignature(_params) {
    throw new Error(`${this.providerName}: verifyPaymentSignature() is not implemented`);
  }

  verifyWebhookSignature(_params) {
    throw new Error(`${this.providerName}: verifyWebhookSignature() is not implemented`);
  }

  async cancelSubscription(_providerSubscriptionId) {
    throw new Error(`${this.providerName}: cancelSubscription() is not implemented`);
  }

  getCheckoutClientOptions() {
    return {};
  }
}
