import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis;

export const prisma =
  globalForPrisma.__socialAgentsPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__socialAgentsPrisma = prisma;
}

/**
 * Establishes an explicit connection to PostgreSQL without exposing credentials.
 * @returns {Promise<{ connected: boolean, errorCode?: string }>}
 */
export async function connectPrisma() {
  try {
    await prisma.$connect();
    return { connected: true };
  } catch (err) {
    return {
      connected: false,
      errorCode: typeof err?.code === 'string' ? err.code : 'DB_CONNECTION_FAILED',
    };
  }
}

/**
 * Runs a lightweight PostgreSQL + pgvector readiness check with a strict timeout.
 * Never returns raw database URLs or credentials.
 * @param {number} [timeoutMs]
 * @returns {Promise<{ status: 'connected' | 'disconnected', latencyMs?: number, pgvectorEnabled?: boolean }>}
 */
export async function checkDatabaseHealth(timeoutMs = 2000) {
  const start = Date.now();
  let timeoutId;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('DB_HEALTH_TIMEOUT'));
    }, timeoutMs);
    if (typeof timeoutId.unref === 'function') {
      timeoutId.unref();
    }
  });

  try {
    await Promise.race([prisma.$queryRaw`SELECT 1`, timeoutPromise]);

    let pgvectorEnabled = false;
    try {
      const extensions = await Promise.race([
        prisma.$queryRaw`SELECT extname FROM pg_extension WHERE extname = 'vector'`,
        timeoutPromise,
      ]);
      pgvectorEnabled = Array.isArray(extensions) && extensions.length > 0;
    } catch {
      pgvectorEnabled = false;
    }

    return {
      status: 'connected',
      latencyMs: Date.now() - start,
      pgvectorEnabled,
    };
  } catch {
    return {
      status: 'disconnected',
    };
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

export async function disconnectPrisma() {
  await prisma.$disconnect();
}
