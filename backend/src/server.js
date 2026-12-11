import http from 'node:http';
import { getEnv } from './config/env.js';
import { logger } from './config/logger.js';
import { connectPrisma, disconnectPrisma } from './config/prisma.js';
import { createApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function startServer() {
  const env = getEnv();
  const app = createApp({ env });
  const server = http.createServer(app);

  // Connect Prisma without exposing database credentials
  const dbResult = await connectPrisma();
  if (dbResult.connected) {
    logger.info('PostgreSQL connected via Prisma');
  } else if (env.NODE_ENV === 'production') {
    logger.error('Failed to connect to PostgreSQL on startup', {
      errorCode: dbResult.errorCode,
    });
    process.exit(1);
  } else {
    logger.warn(
      'PostgreSQL is not reachable on startup; /api/v1/health will report database status as disconnected',
      { errorCode: dbResult.errorCode }
    );
  }

  let isShuttingDown = false;

  async function shutdown(signal, exitCode = 0) {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info('Graceful shutdown initiated', { signal });

    const forceTimer = setTimeout(() => {
      logger.error('Forced shutdown after timeout exceeded');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    try {
      await new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
      logger.info('HTTP server closed');

      await disconnectPrisma();
      logger.info('Prisma disconnected cleanly');

      clearTimeout(forceTimer);
      process.exit(exitCode);
    } catch (err) {
      logger.error('Error during graceful shutdown', { error: err });
      clearTimeout(forceTimer);
      process.exit(1);
    }
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: reason });
    void shutdown('unhandledRejection', 1);
  });

  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', { error: err });
    void shutdown('uncaughtException', 1);
  });

  server.listen(env.PORT, () => {
    logger.info('Express backend server started', {
      port: env.PORT,
      environment: env.NODE_ENV,
      healthEndpoint: `http://localhost:${env.PORT}/api/v1/health`,
    });
  });
}

startServer().catch((err) => {
  logger.error('Fatal error during server startup', { error: err });
  process.exit(1);
});
