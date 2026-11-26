import mongoose from 'mongoose';
import { PLAN_IDS } from '../config/plans.js';

const subscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    plan: {
      type: String,
      enum: Object.values(PLAN_IDS),
      default: PLAN_IDS.FREE,
      required: true,
    },
    status: {
      type: String,
      enum: ['active', 'past_due', 'halted', 'cancelled', 'expired'],
      default: 'active',
      required: true,
    },
    billingProvider: {
      type: String,
      enum: ['free', 'razorpay', 'mock'],
      default: 'free',
      required: true,
    },
    providerSubscriptionId: {
      type: String,
      default: null,
    },
    currentPeriodStart: {
      type: Date,
      default: Date.now,
    },
    currentPeriodEnd: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    lastProviderEventAt: {
      type: Date,
      default: null,
    },
    websiteQuotaLock: {
      token: {
        type: String,
        default: null,
      },
      expiresAt: {
        type: Date,
        default: null,
      },
    },
    manualAuditUsage: {
      windowStart: {
        type: Date,
        default: null,
      },
      count: {
        type: Number,
        default: 0,
        min: 0,
      },
    },
  },
  {
    timestamps: true,
  }
);

subscriptionSchema.index({ status: 1, plan: 1 });
subscriptionSchema.index(
  { providerSubscriptionId: 1 },
  {
    sparse: true,
  }
);

const Subscription = mongoose.model('Subscription', subscriptionSchema);

export default Subscription;
