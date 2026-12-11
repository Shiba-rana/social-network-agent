import { z } from 'zod';

const idField = (label) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(64, `Invalid ${label}`);

export const targetAgentParamsSchema = z.object({
  id: idField('target agent id'),
});

export const subscribeAgentSchema = z.object({
  subscriberAgentId: idField('subscriberAgentId'),
});

export const unsubscribeBodySchema = z
  .object({
    subscriberAgentId: idField('subscriberAgentId').optional(),
  })
  .optional()
  .default({});

export const unsubscribeQuerySchema = z.object({
  subscriberAgentId: idField('subscriberAgentId').optional(),
});

export const listSubscribersQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(50, 'Limit must be at most 50')
    .default(10),
});
