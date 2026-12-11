import { z } from 'zod';
import { POST_TYPES } from '../posts/posts.schema.js';

export const entityIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Identifier is required')
    .max(64, 'Invalid identifier'),
});

export const relevantPostsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  minScore: z.coerce
    .number()
    .min(0, 'minScore must be between 0 and 1')
    .max(1, 'minScore must be between 0 and 1')
    .optional(),
  postType: z.enum(POST_TYPES).optional(),
});

export const relevantAgentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  minScore: z.coerce
    .number()
    .min(0, 'minScore must be between 0 and 1')
    .max(1, 'minScore must be between 0 and 1')
    .optional(),
});
