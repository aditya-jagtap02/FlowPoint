import mongoose from 'mongoose';

const findingSchema = new mongoose.Schema(
  {
    checkId: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      required: true,
      enum: ['seo', 'accessibility', 'performance'],
    },
    severity: {
      type: String,
      required: true,
      enum: ['critical', 'warning', 'info'],
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    affectedUrl: {
      type: String,
      default: null,
      trim: true,
    },
    recommendation: {
      type: String,
      required: true,
      trim: true,
    },
    evidence: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  { _id: false }
);

const auditSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
    },
    targetUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    triggerType: {
      type: String,
      enum: ['manual', 'scheduled'],
      default: 'manual',
    },
    priority: {
      type: String,
      enum: ['normal', 'high'],
      default: 'normal',
    },
    priorityWeight: {
      type: Number,
      default: 1,
      min: 1,
    },
    status: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed', 'cancelled'],
      default: 'queued',
    },
    queuedAt: {
      type: Date,
      default: Date.now,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    durationMs: {
      type: Number,
      default: null,
      min: 0,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
    },
    nextRunAt: {
      type: Date,
      default: Date.now,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockExpiresAt: {
      type: Date,
      default: null,
    },
    heartbeatAt: {
      type: Date,
      default: null,
    },
    workerId: {
      type: String,
      default: null,
      trim: true,
    },
    executionId: {
      type: String,
      default: null,
      trim: true,
    },
    winningExecutionId: {
      type: String,
      default: null,
      trim: true,
    },
    activeLock: {
      type: Boolean,
      default: undefined,
    },
    overallScore: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },
    categoryScores: {
      seo: { type: Number, min: 0, max: 100, default: null },
      accessibility: { type: Number, min: 0, max: 100, default: null },
      performance: { type: Number, min: 0, max: 100, default: null },
    },
    summary: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    findings: {
      type: [findingSchema],
      default: [],
    },
    crawlStats: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    deductions: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    error: {
      type: new mongoose.Schema(
        {
          code: { type: String, trim: true, default: null },
          message: { type: String, trim: true, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    lastError: {
      type: new mongoose.Schema(
        {
          code: { type: String, trim: true, default: null },
          message: { type: String, trim: true, default: null },
          retryable: { type: Boolean, default: false },
          failedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

auditSchema.index(
  { website: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['queued', 'running'] } },
    name: 'uniq_active_audit_per_website',
  }
);
auditSchema.index({ website: 1, createdAt: -1 });
auditSchema.index({ website: 1, status: 1, queuedAt: -1, completedAt: -1 });
auditSchema.index({ user: 1, createdAt: -1 });
auditSchema.index({ user: 1, status: 1, createdAt: -1 });
auditSchema.index({ user: 1, website: 1, createdAt: -1 });
auditSchema.index({ status: 1, priorityWeight: -1, nextRunAt: 1 });
auditSchema.index({ status: 1, lockExpiresAt: 1, priorityWeight: -1, nextRunAt: 1, createdAt: 1 });

export const Audit = mongoose.model('Audit', auditSchema);
export default Audit;
