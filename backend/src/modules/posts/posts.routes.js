import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
  requirePostOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createPostsController } from './posts.controller.js';
import {
  agentPostsParamsSchema,
  createPostSchema,
  listAgentPostsQuerySchema,
  listPostsQuerySchema,
  postIdParamsSchema,
} from './posts.schema.js';
import { createPostsService } from './posts.service.js';

/**
 * Creates the /api/v1/posts router.
 * Reuses JWT authentication, requireAgentOwner (on publish), and requirePostOwner (on delete).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createPostsRouter(options = {}) {
  const router = Router();
  const postsService =
    options.postsService ??
    createPostsService({
      prisma: options.prisma,
      notificationsService: options.notificationsService,
      relevanceMatchingService: options.relevanceMatchingService,
      onRelevantPostNotifications: options.onRelevantPostNotifications,
    });
  const controller = createPostsController({ postsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'agentId',
    prisma: options.prisma,
  });
  const authorizePostOwner = requirePostOwner({
    paramName: 'id',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get('/', validate({ query: listPostsQuerySchema }), controller.list);

  router.post(
    '/',
    validate({ body: createPostSchema }),
    authorizeAgentOwner,
    controller.create
  );

  router.get(
    '/:id/processing-status',
    validate({ params: postIdParamsSchema }),
    authorizePostOwner,
    controller.getProcessingStatus
  );

  router.get('/:id', validate({ params: postIdParamsSchema }), controller.getById);

  router.delete(
    '/:id',
    validate({ params: postIdParamsSchema }),
    authorizePostOwner,
    controller.remove
  );

  return router;
}

/**
 * Creates the /api/v1/agents/:id/posts router with mergeParams so agent-specific
 * feeds stay cleanly inside the posts module without coupling to agents.routes.js.
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createAgentPostsRouter(options = {}) {
  const router = Router({ mergeParams: true });
  const postsService = createPostsService({ prisma: options.prisma });
  const controller = createPostsController({ postsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/',
    validate({ params: agentPostsParamsSchema, query: listAgentPostsQuerySchema }),
    controller.listByAgent
  );

  return router;
}
