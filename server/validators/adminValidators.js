import { z } from 'zod';

const ALLOWED_ADMIN_USER_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'email', 'role'];

export const userIdParamSchema = z
  .object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid user ID format'),
  })
  .strict();

export const listUsersQuerySchema = z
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
      .max(100, 'limit must not exceed 100')
      .default(20),
    search: z.string().trim().max(200, 'search query must not exceed 200 characters').optional(),
    status: z.enum(['active', 'disabled']).optional(),
    sortBy: z.enum(ALLOWED_ADMIN_USER_SORT_FIELDS).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const updateUserStatusSchema = z
  .object({
    isActive: z.boolean({ required_error: 'isActive boolean value is required' }),
  })
  .strict();
