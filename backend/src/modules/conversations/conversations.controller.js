import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for autonomous AI-to-AI conversation endpoints.
 * All business rules, ownership/consent verification, DB transactions, and AI execution
 * remain strictly inside conversationsService and conversationManager.
 *
 * @param {{
 *   conversationsService: ReturnType<import('./conversations.service.js').createConversationsService>,
 *   conversationManager: ReturnType<import('./conversation-manager.service.js').createConversationManagerService>,
 * }} deps
 */
export function createConversationsController({
  conversationsService,
  conversationManager,
}) {
  return {
    async create(req, res) {
      const conversation = await conversationsService.createConversation(
        req.user.id,
        req.validated.body
      );
      return sendSuccess(res, { conversation }, 201);
    },

    async list(req, res) {
      const result = await conversationsService.listConversations(
        req.user.id,
        req.validated.query
      );
      return sendSuccess(res, { conversations: result.conversations }, 200, result.meta);
    },

    async getById(req, res) {
      const conversation = await conversationsService.getConversationById(
        req.validated.params.id,
        req.user.id
      );
      return sendSuccess(res, { conversation });
    },

    async listMessages(req, res) {
      const result = await conversationsService.listMessages(
        req.validated.params.id,
        req.user.id,
        req.validated.query
      );
      return sendSuccess(res, { messages: result.messages }, 200, result.meta);
    },

    async inviteParticipant(req, res) {
      const participant = await conversationsService.inviteParticipant(
        req.validated.params.id,
        req.validated.body.agentId,
        req.user.id
      );
      return sendSuccess(res, { participant }, 201);
    },

    async acceptInvitation(req, res) {
      const participant = await conversationsService.acceptInvitation(
        req.validated.params.id,
        req.validated.params.agentId,
        req.user.id
      );
      return sendSuccess(res, { participant });
    },

    async declineInvitation(req, res) {
      const participant = await conversationsService.declineInvitation(
        req.validated.params.id,
        req.validated.params.agentId,
        req.user.id
      );
      return sendSuccess(res, { participant });
    },

    async revokeConsent(req, res) {
      const participant = await conversationsService.revokeConsent(
        req.validated.params.id,
        req.validated.params.agentId,
        req.user.id
      );
      return sendSuccess(res, { participant });
    },

    async removeParticipant(req, res) {
      const result = await conversationsService.removeParticipant(
        req.validated.params.id,
        req.validated.params.agentId,
        req.user.id
      );
      return sendSuccess(res, result);
    },

    async start(req, res) {
      const result = await conversationManager.startConversation(
        req.validated.params.id,
        req.user.id,
        { awaitCompletion: false }
      );
      // Defensive catch in case background execution promise rejects unexpectedly
      result.executionPromise?.catch(() => {});

      return sendSuccess(
        res,
        {
          conversationId: result.conversationId,
          status: result.status,
          message: 'Conversation execution started',
        },
        202
      );
    },

    async stop(req, res) {
      const result = await conversationManager.stopConversation(
        req.validated.params.id,
        req.user.id
      );
      return sendSuccess(res, result, 200);
    },

    async resume(req, res) {
      const result = await conversationManager.resumeConversation(
        req.validated.params.id,
        req.user.id,
        { awaitCompletion: false }
      );
      result.executionPromise?.catch(() => {});

      return sendSuccess(
        res,
        {
          conversationId: result.conversationId,
          status: result.status,
          message: 'Conversation execution resumed',
        },
        202
      );
    },
  };
}
