import { z } from 'zod';

export const generateAiRecommendationsSchema = z
  .object({
    regenerate: z.boolean().optional().default(false),
  })
  .strict();

export const aiRecommendationItemOutputSchema = z
  .object({
    findingRef: z.string().trim().min(1).max(120),
    checkId: z.string().trim().min(1).max(120),
    issueTitle: z.string().trim().min(1).max(240),
    category: z.enum(['seo', 'accessibility', 'performance']),
    severity: z.enum(['critical', 'warning', 'info']),
    priority: z.enum(['high', 'medium', 'low']),
    explanation: z.string().trim().min(1).max(2000),
    whyItMatters: z.string().trim().min(1).max(2000),
    recommendedSolution: z.string().trim().min(1).max(2500),
    implementationGuidance: z
      .array(z.string().trim().min(1).max(500))
      .min(1)
      .max(10),
    expectedBenefit: z.string().trim().min(1).max(1200),
    affectedPages: z.array(z.string().trim().min(1).max(2048)).max(20),
  })
  .strict();

export const aiRecommendationProviderOutputSchema = z
  .object({
    overallSummary: z.string().trim().min(1).max(2000),
    items: z.array(aiRecommendationItemOutputSchema).max(25),
  })
  .strict();
