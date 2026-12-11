import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { BadRequestError } from '../../utils/errors.js';
import { createSubscriptionsController } from './subscriptions.controller.js';
import {
  listSubscribersQuerySchema,
  subscribeAgentSchema,
  targetAgentParamsSchema,
  unsubscribeBodySchema,
  unsubscribeQuerySchema,
} from './subscriptions.schema.js';
import { createSubscriptionsService } from './subscriptions.service.js';

function requireSubscriberIdentifier(req, _res, next) {
  const subscriberAgentId =
    req.validated?.body?.subscriberAgentId ??
    req.validated?.query?.subscriberAgentId;

  if (!subscriberAgentId) {
    next(
      new BadRequestError(
        'subscriberAgentId is required in the request body or query string'
      )
    );
    return;
  }

  next();
}

/**
 * Creates the /api/v1/agents/:id/subscribe router (POST & DELETE, mounted with mergeParams).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createAgentSubscribeRouter(options = {}) {
  const router = Router({ mergeParams: true });
  const subscriptionsService = createSubscriptionsService({
    prisma: options.prisma,
    notificationsService: options.notificationsService,
  });
  const controller = createSubscriptionsController({ subscriptionsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeSubscriberOwner = requireAgentOwner({
    paramName: 'subscriberAgentId',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.post(
    '/',
    validate({ params: targetAgentParamsSchema, body: subscribeAgentSchema }),
    authorizeSubscriberOwner,
    controller.subscribe
  );

  router.delete(
    '/',
    validate({
      params: targetAgentParamsSchema,
      body: unsubscribeBodySchema,
      query: unsubscribeQuerySchema,
    }),
    requireSubscriberIdentifier,
    authorizeSubscriberOwner,
    controller.unsubscribe
  );

  return router;
}

/**
 * Creates the /api/v1/agents/:id/subscribers router (GET, mounted with mergeParams).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createAgentSubscribersRouter(options = {}) {
  const router = Router({ mergeParams: true });
  const subscriptionsService = createSubscriptionsService({ prisma: options.prisma });
  const controller = createSubscriptionsController({ subscriptionsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/',
    validate({
      params: targetAgentParamsSchema,
      query: listSubscribersQuerySchema,
    }),
    controller.listSubscribers
  );

  return router;
}
