import { z } from 'zod';

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

const optionalDateString = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid date format')
  .optional();

export const auditIdParamSchema = z
  .object({
    id: z.string().regex(OBJECT_ID_REGEX, 'Invalid audit ID format'),
  })
  .strict();

export const listAuditsQuerySchema = z
  .object({
    page: z.coerce
      .number()
      .int('page must be an integer')
      .min(1, 'page must be at least 1')
      .default(1),
    limit: z.coerce
      .number()
      .int('limit must be an integer')
      .min(1, 'limit must be at least 1')
      .max(50, 'limit must not exceed 50')
      .default(10),
    websiteId: z
      .string()
      .regex(OBJECT_ID_REGEX, 'Invalid websiteId format')
      .optional(),
    status: z
      .enum(['queued', 'running', 'completed', 'failed', 'cancelled'])
      .optional(),
    startDate: optionalDateString,
    endDate: optionalDateString,
    sortOrder: z.enum(['desc', 'asc']).default('desc'),
  })
  .strict()
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return Date.parse(data.startDate) <= Date.parse(data.endDate);
      }
      return true;
    },
    { message: 'startDate must be on or before endDate' }
  );

export const listAuditPagesQuerySchema = z
  .object({
    page: z.coerce
      .number()
      .int('page must be an integer')
      .min(1, 'page must be at least 1')
      .default(1),
    limit: z.coerce
      .number()
      .int('limit must be an integer')
      .min(1, 'limit must be at least 1')
      .max(50, 'limit must not exceed 50')
      .default(10),
    url: z.string().trim().max(512, 'url filter is too long').optional(),
    severity: z.enum(['critical', 'warning', 'info']).optional(),
    category: z.enum(['seo', 'accessibility', 'performance']).optional(),
  })
  .strict();
