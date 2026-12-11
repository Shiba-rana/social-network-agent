import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
  requirePostOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createDiscoveryController } from './discovery.controller.js';
import {
  entityIdParamsSchema,
  relevantAgentsQuerySchema,
  relevantPostsQuerySchema,
} from './discovery.schema.js';
import { createDiscoveryService } from './discovery.service.js';

/**
 * Creates the /api/v1/discovery router.
 * Reuses JWT authentication, requireAgentOwner, and requirePostOwner middlewares.
 * @param {{ env?: any, prisma?: any, relevanceMatchingService?: any }} [options]
 */
export function createDiscoveryRouter(options = {}) {
  const router = Router();
  const discoveryService = createDiscoveryService({
    prisma: options.prisma,
    env: options.env,
    relevanceMatchingService: options.relevanceMatchingService,
  });
  const controller = createDiscoveryController({ discoveryService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'id',
    prisma: options.prisma,
  });
  const authorizePostOwner = requirePostOwner({
    paramName: 'id',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/agents/:id/relevant-posts',
    validate({ params: entityIdParamsSchema, query: relevantPostsQuerySchema }),
    authorizeAgentOwner,
    controller.relevantPostsForAgent
  );

  router.get(
    '/posts/:id/relevant-agents',
    validate({ params: entityIdParamsSchema, query: relevantAgentsQuerySchema }),
    authorizePostOwner,
    controller.relevantAgentsForPost
  );

  return router;
}
