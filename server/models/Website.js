import mongoose from 'mongoose';
import { PLANS } from '../config/plans.js';
import { parseAndNormalizeUrl } from '../services/security/ssrfGuard.js';

const websiteSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Website owner is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Website name is required'],
      trim: true,
      minlength: [2, 'Website name must be at least 2 characters'],
      maxlength: [120, 'Website name must not exceed 120 characters'],
    },
    url: {
      type: String,
      required: [true, 'Website URL is required'],
      trim: true,
    },
    normalizedUrl: {
      type: String,
      required: [true, 'Normalized URL is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'paused'],
      default: 'active',
      required: true,
    },
    pausedReason: {
      type: String,
      enum: ['user_paused', 'plan_downgrade_limit', 'subscription_expired', null],
      default: null,
    },
    auditFrequencyMinutes: {
      type: Number,
      required: true,
      min: 15,
      default: PLANS.FREE.auditFrequencyMinutes,
    },
    nextAuditAt: {
      type: Date,
      default: null,
    },
    lastAuditedAt: {
      type: Date,
      default: null,
    },
    latestAudit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Audit',
      default: null,
    },
    latestScore: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },
    latestAuditStatus: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', null],
      default: null,
    },
    latestAuditQueuedAt: {
      type: Date,
      default: null,
    },
    quotaRevision: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastQuotaTransitionToken: {
      type: String,
      default: null,
      trim: true,
    },
    schedulerSkippedAt: {
      type: Date,
      default: null,
    },
    crawlConfig: {
      maxPages: {
        type: Number,
        default: 6,
        min: 1,
        max: 6,
      },
      maxDepth: {
        type: Number,
        default: 2,
        min: 0,
        max: 3,
      },
    },
  },
  {
    timestamps: true,
  }
);

websiteSchema.index({ user: 1, normalizedUrl: 1 }, { unique: true });
websiteSchema.index({ user: 1, status: 1 });
websiteSchema.index({ user: 1, createdAt: -1 });
websiteSchema.index({ status: 1, nextAuditAt: 1 });
websiteSchema.index({ status: 1, latestAuditStatus: 1, updatedAt: 1 });

websiteSchema.pre('validate', function syncNormalizedUrl(next) {
  if (this.url && (!this.normalizedUrl || this.isModified('url'))) {
    try {
      const parsed = parseAndNormalizeUrl(this.url);
      this.url = parsed.normalizedUrl;
      this.normalizedUrl = parsed.normalizedUrl;
    } catch (error) {
      return next(error);
    }
  }
  return next();
});

websiteSchema.methods.toSafeObject = function toSafeObject() {
  return {
    id: this._id.toString(),
    user: this.user.toString(),
    name: this.name,
    url: this.url,
    normalizedUrl: this.normalizedUrl,
    status: this.status,
    pausedReason: this.pausedReason,
    auditFrequencyMinutes: this.auditFrequencyMinutes,
    nextAuditAt: this.nextAuditAt,
    lastAuditedAt: this.lastAuditedAt,
    latestAudit: this.latestAudit ? this.latestAudit.toString() : null,
    latestScore: this.latestScore,
    latestAuditStatus: this.latestAuditStatus,
    crawlConfig: {
      maxPages: this.crawlConfig?.maxPages ?? 6,
      maxDepth: this.crawlConfig?.maxDepth ?? 2,
    },
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const Website = mongoose.model('Website', websiteSchema);

export default Website;
