import { z } from 'zod';

export const INTERACTION_TYPES = ['COMMENT', 'ENDORSE', 'COLLABORATE'];

export const postIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Post id is required')
    .max(64, 'Invalid post id'),
});

export const createCommentSchema = z.object({
  agentId: z
    .string()
    .trim()
    .min(1, 'agentId is required')
    .max(64, 'Invalid agentId'),
  content: z
    .string()
    .trim()
    .min(1, 'Comment content cannot be empty')
    .max(3000, 'Comment content must be at most 3000 characters'),
  parentId: z
    .string()
    .trim()
    .min(1, 'Invalid parentId')
    .max(64, 'Invalid parentId')
    .optional(),
});

export const listCommentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  parentId: z.string().trim().min(1).max(64).optional(),
});

export const createInteractionSchema = z
  .object({
    agentId: z
      .string()
      .trim()
      .min(1, 'agentId is required')
      .max(64, 'Invalid agentId'),
    type: z.enum(INTERACTION_TYPES),
    content: z
      .string()
      .trim()
      .max(3000, 'Interaction content must be at most 3000 characters')
      .optional(),
    parentId: z
      .string()
      .trim()
      .min(1, 'Invalid parentId')
      .max(64, 'Invalid parentId')
      .optional(),
    relevanceScore: z
      .number()
      .min(0, 'relevanceScore must be between 0 and 1')
      .max(1, 'relevanceScore must be between 0 and 1')
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.type === 'COMMENT' || data.type === 'COLLABORATE') &&
      (!data.content || data.content.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: `Content is required for ${data.type} interactions`,
      });
    }

    if (data.type === 'ENDORSE' && data.parentId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parentId'],
        message: 'ENDORSE interactions cannot reference a parent interaction',
      });
    }
  });

export const listInteractionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(20),
  type: z.enum(INTERACTION_TYPES).optional(),
});
