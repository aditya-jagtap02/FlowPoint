import mongoose from 'mongoose';
import { PLAN_IDS } from '../config/plans.js';

const paymentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    subscription: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      required: true,
      index: true,
    },
    plan: {
      type: String,
      enum: [PLAN_IDS.PRO, PLAN_IDS.BUSINESS],
      required: true,
    },
    provider: {
      type: String,
      enum: ['razorpay', 'mock'],
      required: true,
    },
    providerPaymentId: {
      type: String,
      default: null,
    },
    providerOrderId: {
      type: String,
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      default: 'INR',
      uppercase: true,
    },
    status: {
      type: String,
      enum: ['pending', 'captured', 'failed'],
      default: 'pending',
      required: true,
    },
    failureReason: {
      type: String,
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  }
);

paymentSchema.index({ provider: 1, providerOrderId: 1 }, { unique: true });
paymentSchema.index(
  { provider: 1, providerPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerPaymentId: { $type: 'string' } },
  }
);
paymentSchema.index({ user: 1, createdAt: -1 });

const Payment = mongoose.model('Payment', paymentSchema);

export default Payment;
