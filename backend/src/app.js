import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getEnv } from './config/env.js';
import { errorMiddleware } from './middlewares/error.middleware.js';
import { notFoundMiddleware } from './middlewares/not-found.middleware.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { ForbiddenError } from './utils/errors.js';

/**
 * Parses comma-separated CORS_ORIGIN values into a trimmed allowlist.
 * @param {string} rawOrigins
 * @returns {string[]}
 */
export function parseAllowedOrigins(rawOrigins) {
  return rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/**
 * Creates and configures the Express application instance.
 * @param {{ env?: ReturnType<typeof getEnv>, checkDb?: () => Promise<any> }} [options]
 */
export function createApp(options = {}) {
  const env = options.env ?? getEnv();
  const allowedOrigins = parseAllowedOrigins(env.CORS_ORIGIN);

  const app = express();

  app.disable('x-powered-by');
  if (env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  // Security headers
  app.use(helmet());

  // Environment-driven CORS
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser / same-origin requests with no Origin header
        if (!origin) {
          callback(null, true);
          return;
        }

        if (allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }

        callback(new ForbiddenError('Origin not allowed by CORS policy'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  // Request body parsing with payload limits
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  // Versioned API routes
  app.use(
    '/api/v1/health',
    createHealthRouter({
      environment: env.NODE_ENV,
      checkDb: options.checkDb,
    })
  );

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      env,
      prisma: options.prisma,
      authRateLimiter: options.authRateLimiter,
    })
  );

  // 404 & centralized error handling
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
