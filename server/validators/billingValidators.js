import { z } from 'zod';
import { PLAN_IDS } from '../config/plans.js';

const PLAN_ENUM = z.enum([PLAN_IDS.FREE, PLAN_IDS.PRO, PLAN_IDS.BUSINESS]);

export const checkoutSchema = z.object({
  plan: PLAN_ENUM,
});

export const verifyPaymentSchema = z.object({
  orderId: z.string().trim().min(1, 'orderId is required'),
  paymentId: z.string().trim().min(1, 'paymentId is required'),
  signature: z.string().trim().min(1, 'signature is required'),
});

export const mockCompleteSchema = z.object({
  orderId: z.string().trim().min(1, 'orderId is required'),
  outcome: z.enum(['success', 'failure']),
  failureReason: z.string().trim().max(200).optional(),
});

export const changePlanSchema = z.object({
  plan: PLAN_ENUM,
  activeWebsiteId: z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, 'Invalid activeWebsiteId format')
    .optional(),
});

export const selectActiveWebsiteSchema = z.object({
  websiteId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid websiteId format'),
});
