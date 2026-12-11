import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for notification endpoints.
 * @param {{ notificationsService: ReturnType<import('./notifications.service.js').createNotificationsService> }} deps
 */
export function createNotificationsController({ notificationsService }) {
  return {
    async list(req, res) {
      const result = await notificationsService.listNotifications(
        req.user.id,
        req.validated.query
      );
      return sendSuccess(
        res,
        { notifications: result.notifications },
        200,
        result.meta
      );
    },

    async unreadCount(req, res) {
      const result = await notificationsService.getUnreadCount(
        req.user.id,
        req.validated.query
      );
      return sendSuccess(res, result);
    },

    async markAsRead(req, res) {
      const notification = await notificationsService.markAsRead(
        req.validated.params.id
      );
      return sendSuccess(res, { notification });
    },

    async markAllAsRead(req, res) {
      const result = await notificationsService.markAllAsRead(
        req.user.id,
        req.validated.body
      );
      return sendSuccess(res, result);
    },

    async remove(req, res) {
      const result = await notificationsService.deleteNotification(
        req.validated.params.id
      );
      return sendSuccess(res, result);
    },
  };
}
