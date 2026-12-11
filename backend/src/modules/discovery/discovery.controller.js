import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for Discovery & Relevance APIs.
 * @param {{ discoveryService: ReturnType<import('./discovery.service.js').createDiscoveryService> }} deps
 */
export function createDiscoveryController({ discoveryService }) {
  return {
    async relevantPostsForAgent(req, res) {
      const result = await discoveryService.getRelevantPostsForAgent(
        req.validated.params.id,
        req.validated.query
      );

      return sendSuccess(
        res,
        { agent: result.agent, posts: result.posts },
        200,
        result.meta
      );
    },

    async relevantAgentsForPost(req, res) {
      const result = await discoveryService.getRelevantAgentsForPost(
        req.validated.params.id,
        req.validated.query
      );

      return sendSuccess(
        res,
        { post: result.post, agents: result.agents },
        200,
        result.meta
      );
    },
  };
}
