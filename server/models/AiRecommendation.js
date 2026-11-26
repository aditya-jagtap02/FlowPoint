import mongoose from 'mongoose';
import { sanitizeSensitiveText } from '../utils/sanitizeError.js';

const MAX_ITEMS_PER_RECORD = 25;
const MAX_GUIDANCE_STEPS = 10;
const MAX_AFFECTED_PAGES = 20;

const isNonNegativeInteger = {
  validator: (value) => Number.isInteger(value) && value >= 0,
  message: 'Counter must be a non-negative integer',
};

const recommendationItemSchema = new mongoose.Schema(
  {
    findingRef: {
      type: String,
      required: [true, 'findingRef is required'],
      trim: true,
      minlength: [1, 'findingRef cannot be empty'],
      maxlength: [120, 'findingRef must not exceed 120 characters'],
    },
    checkId: {
      type: String,
      required: [true, 'checkId is required'],
      trim: true,
      minlength: [1, 'checkId cannot be empty'],
      maxlength: [120, 'checkId must not exceed 120 characters'],
    },
    issueTitle: {
      type: String,
      required: [true, 'issueTitle is required'],
      trim: true,
      minlength: [1, 'issueTitle cannot be empty'],
      maxlength: [240, 'issueTitle must not exceed 240 characters'],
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
    priority: {
      type: String,
      required: true,
      enum: ['high', 'medium', 'low'],
    },
    explanation: {
      type: String,
      required: [true, 'explanation is required'],
      trim: true,
      minlength: [1, 'explanation cannot be empty'],
      maxlength: [2000, 'explanation must not exceed 2000 characters'],
    },
    whyItMatters: {
      type: String,
      required: [true, 'whyItMatters is required'],
      trim: true,
      minlength: [1, 'whyItMatters cannot be empty'],
      maxlength: [2000, 'whyItMatters must not exceed 2000 characters'],
    },
    recommendedSolution: {
      type: String,
      required: [true, 'recommendedSolution is required'],
      trim: true,
      minlength: [1, 'recommendedSolution cannot be empty'],
      maxlength: [2500, 'recommendedSolution must not exceed 2500 characters'],
    },
    implementationGuidance: {
      type: [
        {
          type: String,
          trim: true,
          minlength: [1, 'implementationGuidance step cannot be empty'],
          maxlength: [500, 'implementationGuidance step must not exceed 500 characters'],
        },
      ],
      default: [],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length <= MAX_GUIDANCE_STEPS,
        message: `implementationGuidance cannot exceed ${MAX_GUIDANCE_STEPS} steps`,
      },
    },
    expectedBenefit: {
      type: String,
      required: [true, 'expectedBenefit is required'],
      trim: true,
      minlength: [1, 'expectedBenefit cannot be empty'],
      maxlength: [1200, 'expectedBenefit must not exceed 1200 characters'],
    },
    affectedPages: {
      type: [
        {
          type: String,
          trim: true,
          minlength: [1, 'affectedPages entry cannot be empty'],
          maxlength: [2048, 'affectedPages entry must not exceed 2048 characters'],
        },
      ],
      default: [],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length <= MAX_AFFECTED_PAGES,
        message: `affectedPages cannot exceed ${MAX_AFFECTED_PAGES} URLs`,
      },
    },
  },
  { _id: false }
);

const aiRecommendationSchema = new mongoose.Schema(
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
    audit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Audit',
      required: true,
    },
    auditExecutionId: {
      type: String,
      required: [true, 'auditExecutionId is required'],
      trim: true,
      minlength: [1, 'auditExecutionId cannot be empty'],
      maxlength: [128, 'auditExecutionId must not exceed 128 characters'],
    },
    status: {
      type: String,
      required: true,
      enum: ['generating', 'ready', 'failed'],
      default: 'generating',
    },
    provider: {
      type: String,
      required: true,
      enum: ['mock', 'openai'],
      trim: true,
    },
    model: {
      type: String,
      required: [true, 'model is required'],
      trim: true,
      minlength: [1, 'model cannot be empty'],
      maxlength: [100, 'model must not exceed 100 characters'],
    },
    promptVersion: {
      type: String,
      required: true,
      trim: true,
      minlength: [1, 'promptVersion cannot be empty'],
      maxlength: [32, 'promptVersion must not exceed 32 characters'],
      default: 'v1',
    },
    generationCount: {
      type: Number,
      default: 0,
      min: [0, 'generationCount cannot be negative'],
      validate: isNonNegativeInteger,
    },
    activeGenerationLock: {
      token: {
        type: String,
        trim: true,
        maxlength: 128,
        default: null,
      },
      startedAt: {
        type: Date,
        default: null,
      },
      expiresAt: {
        type: Date,
        default: null,
      },
    },
    generatedAt: {
      type: Date,
      default: null,
    },
    error: {
      type: new mongoose.Schema(
        {
          code: { type: String, trim: true, maxlength: 64, default: null },
          message: {
            type: String,
            trim: true,
            maxlength: 500,
            default: null,
            set: (val) => (val === null || val === undefined ? val : sanitizeSensitiveText(val)),
          },
        },
        { _id: false }
      ),
      default: null,
    },
    tokenUsage: {
      promptTokens: {
        type: Number,
        default: 0,
        min: [0, 'promptTokens cannot be negative'],
        validate: isNonNegativeInteger,
      },
      completionTokens: {
        type: Number,
        default: 0,
        min: [0, 'completionTokens cannot be negative'],
        validate: isNonNegativeInteger,
      },
      totalTokens: {
        type: Number,
        default: 0,
        min: [0, 'totalTokens cannot be negative'],
        validate: isNonNegativeInteger,
      },
    },
    overallSummary: {
      type: String,
      trim: true,
      maxlength: [2000, 'overallSummary must not exceed 2000 characters'],
      default: '',
    },
    items: {
      type: [recommendationItemSchema],
      default: [],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length <= MAX_ITEMS_PER_RECORD,
        message: `items cannot exceed ${MAX_ITEMS_PER_RECORD} recommendations`,
      },
    },
  },
  {
    timestamps: true,
  }
);

aiRecommendationSchema.index(
  { audit: 1, auditExecutionId: 1 },
  {
    unique: true,
    name: 'uniq_ai_rec_per_audit_execution',
  }
);
aiRecommendationSchema.index({ user: 1, website: 1, createdAt: -1 });
aiRecommendationSchema.index({ website: 1, createdAt: -1 });
aiRecommendationSchema.index({ user: 1, audit: 1 });

aiRecommendationSchema.methods.toSafeObject = function toSafeObject() {
  return {
    id: this._id.toString(),
    user: this.user.toString(),
    website: this.website.toString(),
    audit: this.audit.toString(),
    status: this.status,
    provider: this.provider,
    model: this.model,
    promptVersion: this.promptVersion,
    generationCount: this.generationCount,
    generatedAt: this.generatedAt,
    error: this.error
      ? {
          code: this.error.code ?? null,
          message: this.error.message ?? null,
        }
      : null,
    tokenUsage: {
      promptTokens: this.tokenUsage?.promptTokens ?? 0,
      completionTokens: this.tokenUsage?.completionTokens ?? 0,
      totalTokens: this.tokenUsage?.totalTokens ?? 0,
    },
    overallSummary: this.overallSummary || '',
    items: (this.items || []).map((item) => ({
      findingRef: item.findingRef,
      checkId: item.checkId,
      issueTitle: item.issueTitle,
      category: item.category,
      severity: item.severity,
      priority: item.priority,
      explanation: item.explanation,
      whyItMatters: item.whyItMatters,
      recommendedSolution: item.recommendedSolution,
      implementationGuidance: item.implementationGuidance || [],
      expectedBenefit: item.expectedBenefit,
      affectedPages: item.affectedPages || [],
    })),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const AiRecommendation = mongoose.model('AiRecommendation', aiRecommendationSchema);
export default AiRecommendation;
