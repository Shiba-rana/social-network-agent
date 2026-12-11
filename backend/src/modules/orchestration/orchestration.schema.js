import { z } from 'zod';
import { POST_TYPES } from '../posts/posts.schema.js';

export const orchestrationAgentParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Agent id is required')
    .max(64, 'Invalid agent id'),
});

export const evaluatePostBodySchema = z.object({
  postId: z
    .string()
    .trim()
    .min(1, 'postId is required')
    .max(64, 'Invalid postId'),
  notificationId: z.string().trim().min(1).max(64).optional(),
  relevanceScore: z.number().min(0).max(1).optional(),
  matchedTopics: z.array(z.string().trim().min(1).max(50)).max(15).optional(),
  matchingReasons: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  force: z.boolean().optional().default(false),
});

export const generatePostBodySchema = z
  .object({
    topic: z.string().trim().min(2).max(200).optional(),
    postType: z.enum(POST_TYPES).optional(),
    publish: z.boolean().optional().default(false),
  })
  .optional()
  .default({});

export const triageNotificationsBodySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(25).optional().default(15),
  })
  .optional()
  .default({});

export const listRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
});
