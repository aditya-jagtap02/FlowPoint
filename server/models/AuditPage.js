import mongoose from 'mongoose';

const pageFindingSchema = new mongoose.Schema(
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

const auditPageSchema = new mongoose.Schema(
  {
    audit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Audit',
      required: true,
    },
    executionId: {
      type: String,
      required: true,
      trim: true,
    },
    website: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    finalUrl: {
      type: String,
      default: null,
      trim: true,
      maxlength: 2048,
    },
    httpStatus: {
      type: Number,
      default: null,
    },
    contentType: {
      type: String,
      default: null,
      trim: true,
    },
    title: {
      type: String,
      default: null,
      trim: true,
      maxlength: 512,
    },
    responseTimeMs: {
      type: Number,
      default: null,
      min: 0,
    },
    pageSizeBytes: {
      type: Number,
      default: null,
      min: 0,
    },
    crawlDepth: {
      type: Number,
      required: true,
      min: 0,
    },
    seoFindings: {
      type: [pageFindingSchema],
      default: [],
    },
    accessibilityFindings: {
      type: [pageFindingSchema],
      default: [],
    },
    performanceMeasurements: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    pageScore: {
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
  },
  {
    timestamps: true,
  }
);

auditPageSchema.index({ audit: 1, crawlDepth: 1 });
auditPageSchema.index({ audit: 1, executionId: 1, crawlDepth: 1 });
auditPageSchema.index(
  { audit: 1, executionId: 1, url: 1 },
  { unique: true, name: 'uniq_page_url_per_execution' }
);

export const AuditPage = mongoose.model('AuditPage', auditPageSchema);
export default AuditPage;
