import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getEnv } from './config/env.js';
import { prisma as defaultPrisma } from './config/prisma.js';
import { errorMiddleware } from './middlewares/error.middleware.js';
import { notFoundMiddleware } from './middlewares/not-found.middleware.js';
import { createAgentsRouter } from './modules/agents/agents.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createCompaniesRouter } from './modules/companies/companies.routes.js';
import { createDashboardRouter } from './modules/dashboard/dashboard.routes.js';
import { createDiscoveryRouter } from './modules/discovery/discovery.routes.js';
import { createEmbeddingSyncService } from './modules/discovery/embedding-sync.service.js';
import { createRelevanceMatchingService } from './modules/discovery/relevance-matching.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import {
  createPostCommentsRouter,
  createPostInteractionsRouter,
} from './modules/interactions/interactions.routes.js';
import { createInteractionsService } from './modules/interactions/interactions.service.js';
import { createNotificationsRouter } from './modules/notifications/notifications.routes.js';
import { createNotificationsService } from './modules/notifications/notifications.service.js';
import { createOrchestrationRouter } from './modules/orchestration/orchestration.routes.js';
import { createOrchestrationService } from './modules/orchestration/orchestration.service.js';
import {
  createAgentPostsRouter,
  createPostsRouter,
} from './modules/posts/posts.routes.js';
import { createPostsService } from './modules/posts/posts.service.js';
import {
  createAgentSubscribeRouter,
  createAgentSubscribersRouter,
} from './modules/subscriptions/subscriptions.routes.js';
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

  const effectivePrisma = options.prisma ?? defaultPrisma;
  const notificationsService =
    options.notificationsService ??
    (effectivePrisma?.notification
      ? createNotificationsService({ prisma: effectivePrisma })
      : null);

  const relevanceMatchingService =
    options.relevanceMatchingService ??
    (typeof effectivePrisma?.$queryRaw === 'function'
      ? createRelevanceMatchingService({
          prisma: effectivePrisma,
          notificationsService,
          env,
        })
      : null);

  const interactionsService = createInteractionsService({
    prisma: options.prisma,
    notificationsService,
  });

  // Late-bound reference so postsService -> orchestrationService -> postsService avoids circular init
  let orchestrationService = null;

  const embeddingSyncService =
    options.embeddingSyncService ??
    (typeof effectivePrisma?.$executeRaw === 'function'
      ? createEmbeddingSyncService({ prisma: effectivePrisma })
      : null);

  const postsService = createPostsService({
    prisma: options.prisma,
    notificationsService,
    relevanceMatchingService,
    embeddingSyncService,
    onRelevantPostNotifications: async (payload) => {
      if (orchestrationService) {
        return orchestrationService.handleRelevantPostNotifications(payload);
      }
      return undefined;
    },
  });

  orchestrationService =
    options.orchestrationService ??
    createOrchestrationService({
      prisma: options.prisma,
      env,
      postsService,
      interactionsService,
      notificationsService,
      engine: options.aiEngine,
      engineFactory: options.aiEngineFactory,
    });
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
      refreshRateLimiter: options.refreshRateLimiter,
    })
  );

  app.use(
    '/api/v1/companies',
    createCompaniesRouter({
      env,
      prisma: options.prisma,
    })
  );

  app.use(
    '/api/v1/agents/:id/posts',
    createAgentPostsRouter({
      env,
      prisma: options.prisma,
    })
  );

  app.use(
    '/api/v1/agents/:id/subscribe',
    createAgentSubscribeRouter({
      env,
      prisma: options.prisma,
      notificationsService,
    })
  );

  app.use(
    '/api/v1/agents/:id/subscribers',
    createAgentSubscribersRouter({
      env,
      prisma: options.prisma,
    })
  );

  app.use(
    '/api/v1/agents',
    createAgentsRouter({
      env,
      prisma: options.prisma,
      embeddingSyncService,
    })
  );

  app.use(
    '/api/v1/posts/:id/comments',
    createPostCommentsRouter({
      env,
      prisma: options.prisma,
      notificationsService,
    })
  );

  app.use(
    '/api/v1/posts/:id/interactions',
    createPostInteractionsRouter({
      env,
      prisma: options.prisma,
      notificationsService,
    })
  );

  app.use(
    '/api/v1/posts',
    createPostsRouter({
      env,
      prisma: options.prisma,
      postsService,
      notificationsService,
      relevanceMatchingService,
    })
  );

  app.use(
    '/api/v1/dashboard',
    createDashboardRouter({
      env,
      prisma: options.prisma,
      dashboardService: options.dashboardService,
    })
  );

  app.use(
    '/api/v1/discovery',
    createDiscoveryRouter({
      env,
      prisma: options.prisma,
      relevanceMatchingService: relevanceMatchingService ?? undefined,
    })
  );

  app.use(
    '/api/v1/notifications',
    createNotificationsRouter({
      env,
      prisma: options.prisma,
      notificationsService: notificationsService ?? undefined,
    })
  );

  app.use(
    '/api/v1/orchestration',
    createOrchestrationRouter({
      env,
      prisma: options.prisma,
      orchestrationService,
      orchestrationRateLimiter: options.orchestrationRateLimiter,
    })
  );

  // 404 & centralized error handling
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
