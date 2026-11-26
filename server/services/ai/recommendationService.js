import crypto from 'node:crypto';
import { getPlanConfig } from '../../config/plans.js';
import { AiRecommendation } from '../../models/AiRecommendation.js';
import { Audit } from '../../models/Audit.js';
import User from '../../models/User.js';
import Website from '../../models/Website.js';
import { AppError } from '../../utils/AppError.js';
import { logAuditEvent } from '../../utils/auditLogger.js';
import { sanitizeSensitiveText } from '../../utils/sanitizeError.js';
import { aiRecommendationProviderOutputSchema } from '../../validators/aiRecommendationValidators.js';
import { getWinningAuditPages, isSubscriptionEligibleForAudits } from '../audits/auditService.js';
import {
  ensureFreeSubscription,
  getEffectivePlanId,
  synchronizeSubscriptionExpiration,
} from '../billing/SubscriptionService.js';
import { getAiProvider } from './aiProviderFactory.js';
import { buildRecommendationPrompt, DEFAULT_MAX_FINDINGS, PROMPT_VERSION } from './promptBuilderService.js';

const DEFAULT_LOCK_LEASE_MS = 45_000;
const MAX_GENERATIONS_PER_AUDIT_BY_PLAN = Object.freeze({
  PRO: 5,
  BUSINESS: 15,
});

const createCodedError = (message, statusCode, code) => {
  const err = new AppError(sanitizeSensitiveText(message), statusCode);
  err.code = code;
  return err;
};

const verifyAuditAiAccessAndContext = async ({ userId, auditId }) => {
  const user = await User.findById(userId).select('isActive').lean();
  if (!user) {
    throw createCodedError('User account not found', 401, 'USER_NOT_FOUND');
  }
  if (!user.isActive) {
    throw createCodedError('Account is disabled', 403, 'USER_DISABLED');
  }

  const audit = await Audit.findOne({ _id: auditId, user: userId }).lean();
  if (!audit) {
    throw createCodedError('Audit not found', 404, 'AUDIT_NOT_FOUND');
  }

  const websiteExists = await Website.exists({ _id: audit.website, user: userId });
  if (!websiteExists) {
    throw createCodedError('Associated website not found for this audit', 404, 'WEBSITE_NOT_FOUND');
  }

  const initialSubscription = await ensureFreeSubscription(userId);
  const subscription = await synchronizeSubscriptionExpiration(initialSubscription);
  const effectivePlanId = getEffectivePlanId(subscription);
  const planConfig = getPlanConfig(effectivePlanId);

  if (!isSubscriptionEligibleForAudits(subscription) || !planConfig?.aiSuggestionsEnabled) {
    throw createCodedError(
      'AI optimization suggestions require an active Pro or Business subscription.',
      403,
      'AI_ACCESS_DENIED'
    );
  }

  if (audit.status !== 'completed') {
    throw createCodedError(
      'AI recommendations can only be generated for completed audits.',
      409,
      'AUDIT_NOT_COMPLETED'
    );
  }

  if (!audit.winningExecutionId) {
    throw createCodedError(
      'Completed audit does not have a verified execution snapshot.',
      409,
      'AUDIT_EXECUTION_UNAVAILABLE'
    );
  }

  return { audit, planConfig };
};

export const validateAndGroundAiOutput = (rawOutput, promptContext) => {
  const parsedResult = aiRecommendationProviderOutputSchema.safeParse(rawOutput);
  if (!parsedResult.success) {
    const firstIssue = parsedResult.error.issues[0];
    throw createCodedError(
      `AI output failed validation: ${firstIssue?.message || 'invalid recommendation structure'}`,
      502,
      'AI_INVALID_OUTPUT'
    );
  }

  const { overallSummary, items } = parsedResult.data;

  if (promptContext.totalFindingsCount === 0 && items.length > 0) {
    throw createCodedError(
      'AI output fabricated recommendations for an audit with zero findings.',
      502,
      'AI_INVALID_OUTPUT'
    );
  }

  const seenCheckIds = new Set();
  const groundedItems = items.map((item) => {
    const originalFinding = promptContext.allowedFindingByCheckId.get(item.findingRef);
    if (!originalFinding) {
      throw createCodedError(
        `AI output referenced unknown finding "${item.findingRef}".`,
        502,
        'AI_INVALID_OUTPUT'
      );
    }

    if (item.checkId !== originalFinding.checkId) {
      throw createCodedError(
        `AI output checkId "${item.checkId}" does not match finding "${originalFinding.checkId}".`,
        502,
        'AI_INVALID_OUTPUT'
      );
    }

    if (item.category !== originalFinding.category) {
      throw createCodedError(
        `AI output modified finding category for "${originalFinding.checkId}".`,
        502,
        'AI_INVALID_OUTPUT'
      );
    }

    if (item.severity !== originalFinding.severity) {
      throw createCodedError(
        `AI output modified finding severity for "${originalFinding.checkId}".`,
        502,
        'AI_INVALID_OUTPUT'
      );
    }

    if (seenCheckIds.has(originalFinding.checkId)) {
      throw createCodedError(
        `AI output contained duplicate recommendation for "${originalFinding.checkId}".`,
        502,
        'AI_INVALID_OUTPUT'
      );
    }
    seenCheckIds.add(originalFinding.checkId);

    for (const candidateUrl of item.affectedPages) {
      if (!originalFinding.affectedPageSet.has(candidateUrl)) {
        throw createCodedError(
          `AI output invented unaffected URL "${candidateUrl}" for "${originalFinding.checkId}".`,
          502,
          'AI_INVALID_OUTPUT'
        );
      }
    }

    // Use verified database values for authoritative identifiers, classification, and affected URLs.
    return {
      findingRef: originalFinding.checkId,
      checkId: originalFinding.checkId,
      issueTitle: item.issueTitle,
      category: originalFinding.category,
      severity: originalFinding.severity,
      priority: item.priority,
      explanation: item.explanation,
      whyItMatters: item.whyItMatters,
      recommendedSolution: item.recommendedSolution,
      implementationGuidance: item.implementationGuidance,
      expectedBenefit: item.expectedBenefit,
      affectedPages:
        item.affectedPages.length > 0
          ? item.affectedPages.filter((url) => originalFinding.affectedPageSet.has(url))
          : originalFinding.affectedPages.slice(0, 20),
    };
  });

  return {
    overallSummary,
    items: groundedItems,
  };
};

const claimGenerationSlot = async ({
  audit,
  provider,
  now,
  lockLeaseMs,
  regenerate,
  maxGenerations,
}) => {
  const lockToken = `ai-lock-${crypto.randomUUID()}`;
  const expiresAt = new Date(now.getTime() + lockLeaseMs);

  const existing = await AiRecommendation.findOne({
    audit: audit._id,
    auditExecutionId: audit.winningExecutionId,
  });

  if (!existing) {
    try {
      const created = await AiRecommendation.create({
        user: audit.user,
        website: audit.website,
        audit: audit._id,
        auditExecutionId: audit.winningExecutionId,
        status: 'generating',
        provider: provider.providerName,
        model: provider.model || 'gpt-4o-mini',
        promptVersion: PROMPT_VERSION,
        generationCount: 0,
        activeGenerationLock: {
          token: lockToken,
          startedAt: now,
          expiresAt,
        },
      });
      return {
        outcome: 'claimed',
        doc: created,
        lockToken,
        hadPriorReady: false,
      };
    } catch (error) {
      if (error?.code !== 11000) {
        throw error;
      }
      // Fall through to handle concurrent creator below.
    }
  }

  const latest =
    existing ||
    (await AiRecommendation.findOne({
      audit: audit._id,
      auditExecutionId: audit.winningExecutionId,
    }));

  if (!latest) {
    throw createCodedError('Concurrent AI generation conflict; please retry.', 409, 'AI_GENERATION_IN_PROGRESS');
  }

  if (latest.status === 'ready' && !regenerate) {
    return { outcome: 'cached', doc: latest };
  }

  if (regenerate && latest.generationCount >= maxGenerations) {
    throw createCodedError(
      `Regeneration limit (${maxGenerations}) reached for this audit.`,
      429,
      'AI_REGENERATION_LIMIT_EXCEEDED'
    );
  }

  const hasActiveLock =
    Boolean(latest.activeGenerationLock?.token) &&
    latest.activeGenerationLock?.expiresAt &&
    latest.activeGenerationLock.expiresAt > now;

  if (hasActiveLock) {
    throw createCodedError(
      'AI recommendation generation is already in progress for this audit.',
      409,
      'AI_GENERATION_IN_PROGRESS'
    );
  }

  const hadPriorReady = latest.status === 'ready';
  const claimed = await AiRecommendation.findOneAndUpdate(
    {
      _id: latest._id,
      audit: audit._id,
      auditExecutionId: audit.winningExecutionId,
      $or: [
        { activeGenerationLock: null },
        { 'activeGenerationLock.token': null },
        { 'activeGenerationLock.expiresAt': { $lte: now } },
      ],
    },
    {
      $set: {
        ...(hadPriorReady ? {} : { status: 'generating', error: null }),
        activeGenerationLock: {
          token: lockToken,
          startedAt: now,
          expiresAt,
        },
      },
    },
    { new: true }
  );

  if (!claimed) {
    const refreshed = await AiRecommendation.findOne({
      audit: audit._id,
      auditExecutionId: audit.winningExecutionId,
    });
    if (refreshed?.status === 'ready' && !regenerate) {
      return { outcome: 'cached', doc: refreshed };
    }
    throw createCodedError(
      'AI recommendation generation is already in progress for this audit.',
      409,
      'AI_GENERATION_IN_PROGRESS'
    );
  }

  return {
    outcome: 'claimed',
    doc: claimed,
    lockToken,
    hadPriorReady,
  };
};

const releaseLockOnFailure = async ({ docId, lockToken, hadPriorReady, error }) => {
  const safeError = {
    code: error?.code || 'AI_GENERATION_FAILED',
    message: sanitizeSensitiveText(error?.message || 'AI recommendation generation failed.'),
  };

  if (hadPriorReady) {
    // Preserve previous ready recommendation set when regeneration fails.
    await AiRecommendation.updateOne(
      { _id: docId, 'activeGenerationLock.token': lockToken },
      {
        $set: {
          activeGenerationLock: { token: null, startedAt: null, expiresAt: null },
        },
      }
    );
    return;
  }

  await AiRecommendation.updateOne(
    { _id: docId, 'activeGenerationLock.token': lockToken },
    {
      $set: {
        status: 'failed',
        error: safeError,
        activeGenerationLock: { token: null, startedAt: null, expiresAt: null },
      },
    }
  );
};

export const getAuditRecommendations = async ({ userId, auditId }) => {
  const { audit } = await verifyAuditAiAccessAndContext({ userId, auditId });

  const existing = await AiRecommendation.findOne({
    audit: audit._id,
    auditExecutionId: audit.winningExecutionId,
    user: userId,
  });

  if (!existing) {
    return {
      status: 'not_generated',
      recommendation: null,
    };
  }

  return {
    status: existing.status,
    recommendation: existing.toSafeObject(),
  };
};

export const generateAuditRecommendations = async (
  { userId, auditId, regenerate = false },
  deps = {}
) => {
  const { audit, planConfig } = await verifyAuditAiAccessAndContext({ userId, auditId });

  const now = deps.now instanceof Date ? deps.now : new Date();
  const lockLeaseMs = deps.lockLeaseMs || DEFAULT_LOCK_LEASE_MS;
  const maxFindings = deps.maxFindings || DEFAULT_MAX_FINDINGS;
  const maxGenerations =
    deps.maxGenerationsPerAudit ||
    MAX_GENERATIONS_PER_AUDIT_BY_PLAN[planConfig.id] ||
    MAX_GENERATIONS_PER_AUDIT_BY_PLAN.PRO;

  let provider;
  try {
    provider = deps.aiProvider || getAiProvider();
  } catch (err) {
    throw createCodedError(
      err?.message || 'AI provider is currently unavailable.',
      503,
      err?.code || 'AI_PROVIDER_UNAVAILABLE'
    );
  }

  const winningPages = await getWinningAuditPages({ auditId: audit._id });
  const promptContext = buildRecommendationPrompt({
    audit,
    winningPages,
    maxFindings,
  });

  const claim = await claimGenerationSlot({
    audit,
    provider,
    now,
    lockLeaseMs,
    regenerate,
    maxGenerations,
  });

  if (claim.outcome === 'cached') {
    return {
      status: 'ready',
      cached: true,
      recommendation: claim.doc.toSafeObject(),
    };
  }

  const { doc: claimedDoc, lockToken, hadPriorReady } = claim;

  if (typeof deps.onLockClaimed === 'function') {
    await deps.onLockClaimed({ doc: claimedDoc, lockToken });
  }

  try {
    let providerResult;
    let validatedOutput;

    if (promptContext.totalFindingsCount === 0) {
      providerResult = {
        provider: provider.providerName,
        model: provider.model || 'gpt-4o-mini',
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      };
      validatedOutput = {
        overallSummary:
          'No SEO, accessibility, or performance issues were flagged in this completed audit.',
        items: [],
      };
    } else {
      providerResult = await provider.generateRecommendations({
        systemPrompt: promptContext.systemPrompt,
        userPrompt: promptContext.userPrompt,
        jsonSchema: promptContext.jsonSchema,
        signal: deps.signal || null,
      });

      validatedOutput = validateAndGroundAiOutput(providerResult?.output, promptContext);
    }

    const generatedAt = new Date();
    const committed = await AiRecommendation.findOneAndUpdate(
      {
        _id: claimedDoc._id,
        'activeGenerationLock.token': lockToken,
      },
      {
        $set: {
          status: 'ready',
          provider: providerResult.provider || provider.providerName,
          model: providerResult.model || provider.model || 'gpt-4o-mini',
          promptVersion: promptContext.promptVersion,
          generatedAt,
          error: null,
          tokenUsage: {
            promptTokens: providerResult.tokenUsage?.promptTokens ?? 0,
            completionTokens: providerResult.tokenUsage?.completionTokens ?? 0,
            totalTokens: providerResult.tokenUsage?.totalTokens ?? 0,
          },
          overallSummary: validatedOutput.overallSummary,
          items: validatedOutput.items,
          activeGenerationLock: { token: null, startedAt: null, expiresAt: null },
        },
        $inc: { generationCount: 1 },
      },
      { new: true }
    );

    if (!committed) {
      throw createCodedError(
        'AI generation lock expired prior to commit; please retry.',
        409,
        'AI_GENERATION_CONFLICT'
      );
    }

    logAuditEvent('ai.recommendations.generated', {
      auditId: audit._id.toString(),
      websiteId: audit.website.toString(),
      provider: committed.provider,
      model: committed.model,
      generationCount: committed.generationCount,
      itemCount: committed.items.length,
    });

    return {
      status: 'ready',
      cached: false,
      recommendation: committed.toSafeObject(),
    };
  } catch (error) {
    await releaseLockOnFailure({
      docId: claimedDoc._id,
      lockToken,
      hadPriorReady,
      error,
    });

    logAuditEvent('ai.recommendations.failed', {
      auditId: audit._id.toString(),
      websiteId: audit.website.toString(),
      code: error?.code || 'AI_GENERATION_FAILED',
      preservedPreviousReady: hadPriorReady,
    });

    throw error;
  }
};
