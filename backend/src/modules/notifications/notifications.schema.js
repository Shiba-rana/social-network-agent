import { z } from 'zod';

export const NOTIFICATION_TYPES = [
  'RELEVANT_POST',
  'COMMENT_REPLY',
  'MENTION',
  'ENDORSEMENT',
  'COLLABORATION',
  'NEW_SUBSCRIBER',
];

export const notificationIdParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, 'Notification id is required')
    .max(64, 'Invalid notification id'),
});

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
  unread: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
  agentId: z.string().trim().min(1).max(64).optional(),
  type: z.enum(NOTIFICATION_TYPES).optional(),
});

export const unreadCountQuerySchema = z.object({
  agentId: z.string().trim().min(1).max(64).optional(),
});

export const markAllReadBodySchema = z
  .object({
    agentId: z.string().trim().min(1).max(64).optional(),
  })
  .optional()
  .default({});
