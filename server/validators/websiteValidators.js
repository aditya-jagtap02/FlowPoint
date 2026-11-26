import { z } from 'zod';

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
const ALLOWED_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'lastAuditedAt', 'latestScore'];

export const websiteIdParamSchema = z
  .object({
    id: z.string().regex(OBJECT_ID_REGEX, 'Invalid website ID format'),
  })
  .strict();

export const createWebsiteSchema = z
  .object({
    name: z
      .string({ required_error: 'Website name is required' })
      .trim()
      .min(2, 'Website name must be at least 2 characters long')
      .max(120, 'Website name must not exceed 120 characters'),
    url: z
      .string({ required_error: 'Website URL is required' })
      .trim()
      .min(1, 'Website URL is required')
      .max(2048, 'Website URL must not exceed 2048 characters'),
  })
  .strict();

export const updateWebsiteSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Website name must be at least 2 characters long')
      .max(120, 'Website name must not exceed 120 characters')
      .optional(),
    url: z
      .string()
      .trim()
      .min(1, 'Website URL cannot be empty')
      .max(2048, 'Website URL must not exceed 2048 characters')
      .optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.url !== undefined, {
    message: 'At least one of name or url must be provided',
  });

export const listWebsitesQuerySchema = z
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
    status: z.enum(['active', 'paused']).optional(),
    search: z.string().trim().max(200, 'search query must not exceed 200 characters').optional(),
    sortBy: z.enum(ALLOWED_SORT_FIELDS).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();
