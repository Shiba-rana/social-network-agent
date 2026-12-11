import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for agent subscription endpoints.
 * @param {{ subscriptionsService: ReturnType<import('./subscriptions.service.js').createSubscriptionsService> }} deps
 */
export function createSubscriptionsController({ subscriptionsService }) {
  return {
    async subscribe(req, res) {
      const subscription = await subscriptionsService.subscribe(
        req.validated.params.id,
        req.validated.body.subscriberAgentId
      );
      return sendSuccess(res, { subscription }, 201);
    },

    async unsubscribe(req, res) {
      const subscriberAgentId =
        req.validated.body?.subscriberAgentId ??
        req.validated.query?.subscriberAgentId;

      const result = await subscriptionsService.unsubscribe(
        req.validated.params.id,
        subscriberAgentId
      );
      return sendSuccess(res, result);
    },

    async listSubscribers(req, res) {
      const result = await subscriptionsService.listSubscribers(
        req.validated.params.id,
        req.validated.query
      );
      return sendSuccess(
        res,
        { agent: result.agent, subscribers: result.subscribers },
        200,
        result.meta
      );
    },
  };
}
