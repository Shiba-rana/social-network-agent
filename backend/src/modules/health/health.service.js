import { checkDatabaseHealth } from '../../config/prisma.js';

/**
 * Computes sanitized service and database health status.
 * @param {{ environment: string, checkDb?: typeof checkDatabaseHealth }} options
 */
export async function getHealthStatus({ environment, checkDb = checkDatabaseHealth }) {
  const database = await checkDb();
  const isHealthy = database.status === 'connected';

  return {
    status: isHealthy ? 'ok' : 'degraded',
    service: 'social-network-agents-backend',
    environment,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    database,
  };
}
