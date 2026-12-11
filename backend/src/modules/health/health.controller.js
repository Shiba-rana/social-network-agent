import { z } from 'zod';
import { sendSuccess } from '../../utils/response.js';
import { getHealthStatus } from './health.service.js';

export const healthQuerySchema = z.object({
  strict: z.enum(['true', 'false']).optional(),
});

/**
 * Creates the health check controller.
 * @param {{ environment: string, checkDb?: () => Promise<any> }} options
 */
export function createHealthController({ environment, checkDb }) {
  return async function handleHealthCheck(req, res) {
    const strict = req.validated?.query?.strict === 'true';
    const health = await getHealthStatus({ environment, checkDb });
    const statusCode = strict && health.database.status !== 'connected' ? 503 : 200;

    return sendSuccess(res, health, statusCode);
  };
}
