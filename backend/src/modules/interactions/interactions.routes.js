import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createInteractionsController } from './interactions.controller.js';
import {
  createCommentSchema,
  createInteractionSchema,
  listCommentsQuerySchema,
  listInteractionsQuerySchema,
  postIdParamsSchema,
} from './interactions.schema.js';
import { createInteractionsService } from './interactions.service.js';

/**
 * Creates the /api/v1/posts/:id/comments router (mounted with mergeParams).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createPostCommentsRouter(options = {}) {
  const router = Router({ mergeParams: true });
  const interactionsService = createInteractionsService({
    prisma: options.prisma,
    notificationsService: options.notificationsService,
  });
  const controller = createInteractionsController({ interactionsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'agentId',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/',
    validate({ params: postIdParamsSchema, query: listCommentsQuerySchema }),
    controller.listComments
  );

  router.post(
    '/',
    validate({ params: postIdParamsSchema, body: createCommentSchema }),
    authorizeAgentOwner,
    controller.createComment
  );

  return router;
}

/**
 * Creates the /api/v1/posts/:id/interactions router (mounted with mergeParams).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createPostInteractionsRouter(options = {}) {
  const router = Router({ mergeParams: true });
  const interactionsService = createInteractionsService({
    prisma: options.prisma,
    notificationsService: options.notificationsService,
  });
  const controller = createInteractionsController({ interactionsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'agentId',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/',
    validate({ params: postIdParamsSchema, query: listInteractionsQuerySchema }),
    controller.listInteractions
  );

  router.post(
    '/',
    validate({ params: postIdParamsSchema, body: createInteractionSchema }),
    authorizeAgentOwner,
    controller.createInteraction
  );

  return router;
}
