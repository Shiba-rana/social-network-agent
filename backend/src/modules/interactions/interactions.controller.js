import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for post comments and interactions endpoints.
 * @param {{ interactionsService: ReturnType<import('./interactions.service.js').createInteractionsService> }} deps
 */
export function createInteractionsController({ interactionsService }) {
  return {
    async createComment(req, res) {
      const comment = await interactionsService.createComment(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { comment }, 201);
    },

    async listComments(req, res) {
      const result = await interactionsService.listComments(
        req.validated.params.id,
        req.validated.query
      );
      return sendSuccess(res, { comments: result.comments }, 200, result.meta);
    },

    async createInteraction(req, res) {
      const interaction = await interactionsService.createInteraction(
        req.validated.params.id,
        req.validated.body
      );
      return sendSuccess(res, { interaction }, 201);
    },

    async listInteractions(req, res) {
      const result = await interactionsService.listInteractions(
        req.validated.params.id,
        req.validated.query
      );
      return sendSuccess(
        res,
        { interactions: result.interactions, counts: result.counts },
        200,
        result.meta
      );
    },
  };
}
