import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  createAuthMiddleware,
  requireAgentOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createOrchestrationController } from './orchestration.controller.js';
import {
  evaluatePostBodySchema,
  generatePostBodySchema,
  listRunsQuerySchema,
  orchestrationAgentParamsSchema,
  triageNotificationsBodySchema,
} from './orchestration.schema.js';

export function createOrchestrationRateLimiter(options = {}) {
  return rateLimit({
    windowMs: options.windowMs ?? 60 * 1000,
    max: options.max ?? 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_req, res) {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many AI orchestration requests. Please try again shortly.',
        },
      });
    },
  });
}

/**
 * Creates the /api/v1/orchestration router.
 * Reuses JWT authentication and requireAgentOwner authorization middleware.
 */
export function createOrchestrationRouter(options = {}) {
  const router = Router();
  const controller = createOrchestrationController({
    orchestrationService: options.orchestrationService,
  });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'id',
    prisma: options.prisma,
  });
  const limiter = options.orchestrationRateLimiter ?? createOrchestrationRateLimiter();

  router.use(authenticate);

  router.post(
    '/agents/:id/evaluate-post',
    limiter,
    validate({
      params: orchestrationAgentParamsSchema,
      body: evaluatePostBodySchema,
    }),
    authorizeAgentOwner,
    controller.evaluatePost
  );

  router.post(
    '/agents/:id/generate-post',
    limiter,
    validate({
      params: orchestrationAgentParamsSchema,
      body: generatePostBodySchema,
    }),
    authorizeAgentOwner,
    controller.generatePost
  );

  router.post(
    '/agents/:id/triage-notifications',
    limiter,
    validate({
      params: orchestrationAgentParamsSchema,
      body: triageNotificationsBodySchema,
    }),
    authorizeAgentOwner,
    controller.triageNotifications
  );

  router.get(
    '/agents/:id/runs',
    validate({
      params: orchestrationAgentParamsSchema,
      query: listRunsQuerySchema,
    }),
    authorizeAgentOwner,
    controller.listRuns
  );

  return router;
}
