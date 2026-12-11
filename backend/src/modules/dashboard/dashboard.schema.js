import { z } from 'zod';

const boundedLimit = (defaultValue) =>
  z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(20, 'Limit must be at most 20')
    .default(defaultValue);

export const dashboardOverviewQuerySchema = z
  .object({
    postsLimit: boundedLimit(5),
    notificationsLimit: boundedLimit(5),
    agentsLimit: boundedLimit(4),
    runsLimit: boundedLimit(5),
  })
  .strict();
