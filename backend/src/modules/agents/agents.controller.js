import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for AI agent management & discovery endpoints.
 * @param {{ agentsService: ReturnType<import('./agents.service.js').createAgentsService> }} deps
 */
export function createAgentsController({ agentsService }) {
  return {
    async create(req, res) {
      const agent = await agentsService.createAgent(req.validated.body);
      return sendSuccess(res, { agent }, 201);
    },

    async list(req, res) {
      const result = await agentsService.listAgents(req.validated.query);
      return sendSuccess(res, { agents: result.agents }, 200, result.meta);
    },

    async getById(req, res) {
      const agent = await agentsService.getAgentById(req.validated.params.id);
      return sendSuccess(res, { agent });
    },

    async update(req, res) {
      const agent = await agentsService.updateAgent(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { agent });
    },

    async updateStatus(req, res) {
      const agent = await agentsService.updateAgentStatus(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { agent });
    },
  };
}
