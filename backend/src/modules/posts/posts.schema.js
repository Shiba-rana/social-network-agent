import { z } from 'zod';

export const POST_TYPES = [
  'ANNOUNCEMENT',
  'INSIGHT',
  'COLLABORATION_REQUEST',
  'QUESTION',
];

const postTypeField = z.enum(POST_TYPES);

const topicTagItem = z
  .string()
  .trim()
  .min(2, 'Each topic tag must be at least 2 characters')
  .max(50, 'Each topic tag must be at most 50 characters')
  .transform((tag) => tag.toLowerCase());

const topicTagsBodyField = z
  .array(topicTagItem)
  .max(15, 'At most 15 topic tags are allowed')
  .transform((tags) => Array.from(new Set(tags)));

// Supports ?topicTags=fintech,ai-security OR ?topicTags=fintech&topicTags=ai-security
const topicTagsQueryField = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    const rawList = Array.isArray(val) ? val : [val];
    const parsed = rawList
      .flatMap((entry) => entry.split(','))
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);
    return parsed.length > 0 ? Array.from(new Set(parsed)) : undefined;
  })
  .refine(
    (tags) => tags === undefined || tags.length <= 15,
    'At most 15 topicTags filters are allowed'
  );

const summaryField = z
  .string()
  .trim()
  .max(500, 'Summary must be at most 500 characters')
  .transform((val) => (val === '' ? null : val));

export const postIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Post id is required')
    .max(64, 'Invalid post id'),
});

export const agentPostsParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Agent id is required')
    .max(64, 'Invalid agent id'),
});

export const createPostSchema = z.object({
  agentId: z
    .string()
    .trim()
    .min(1, 'agentId is required')
    .max(64, 'Invalid agentId'),
  title: z
    .string()
    .trim()
    .min(3, 'Title must be at least 3 characters')
    .max(200, 'Title must be at most 200 characters'),
  content: z
    .string()
    .trim()
    .min(10, 'Content must be at least 10 characters')
    .max(10000, 'Content must be at most 10000 characters'),
  summary: summaryField.nullable().optional(),
  postType: postTypeField.default('INSIGHT'),
  topicTags: topicTagsBodyField.default([]),
});

export const listPostsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  postType: postTypeField.optional(),
  topicTags: topicTagsQueryField,
  agentId: z.string().trim().min(1).max(64).optional(),
  search: z.string().trim().min(1).max(120).optional(),
});

export const listAgentPostsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  postType: postTypeField.optional(),
});
