import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for AI agent orchestration endpoints.
 * @param {{ orchestrationService: ReturnType<import('./orchestration.service.js').createOrchestrationService> }} deps
 */
export function createOrchestrationController({ orchestrationService }) {
  return {
    async evaluatePost(req, res) {
      const result = await orchestrationService.evaluatePostForAgent(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { run: result });
    },

    async generatePost(req, res) {
      const result = await orchestrationService.generatePostForAgent(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { run: result });
    },

    async triageNotifications(req, res) {
      const result = await orchestrationService.triageNotificationsForAgent(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { run: result });
    },

    async listRuns(req, res) {
      const result = await orchestrationService.listAgentRuns(
        req.validated.params.id,
        req.validated.query
      );
      return sendSuccess(res, { runs: result.runs }, 200, result.meta);
    },
  };
}
