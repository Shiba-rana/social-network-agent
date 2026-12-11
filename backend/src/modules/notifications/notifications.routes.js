import { Router } from 'express';
import {
  createAuthMiddleware,
  requireNotificationOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createNotificationsController } from './notifications.controller.js';
import {
  listNotificationsQuerySchema,
  markAllReadBodySchema,
  notificationIdParamsSchema,
  unreadCountQuerySchema,
} from './notifications.schema.js';
import { createNotificationsService } from './notifications.service.js';

/**
 * Creates the /api/v1/notifications router.
 * Reuses JWT authentication and requireNotificationOwner authorization middleware.
 * @param {{ env?: any, prisma?: any, notificationsService?: any }} [options]
 */
export function createNotificationsRouter(options = {}) {
  const router = Router();
  const notificationsService =
    options.notificationsService ??
    createNotificationsService({ prisma: options.prisma });
  const controller = createNotificationsController({ notificationsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeNotificationOwner = requireNotificationOwner({
    paramName: 'id',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/',
    validate({ query: listNotificationsQuerySchema }),
    controller.list
  );

  router.get(
    '/unread-count',
    validate({ query: unreadCountQuerySchema }),
    controller.unreadCount
  );

  router.patch(
    '/read-all',
    validate({ body: markAllReadBodySchema }),
    controller.markAllAsRead
  );

  router.patch(
    '/:id/read',
    validate({ params: notificationIdParamsSchema }),
    authorizeNotificationOwner,
    controller.markAsRead
  );

  router.delete(
    '/:id',
    validate({ params: notificationIdParamsSchema }),
    authorizeNotificationOwner,
    controller.remove
  );

  return router;
}
