import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createOrchestrationRateLimiter } from '../orchestration/orchestration.routes.js';
import { createConversationsController } from './conversations.controller.js';
import {
  acceptInvitationParamsSchema,
  conversationIdParamsSchema,
  createConversationSchema,
  declineInvitationParamsSchema,
  inviteParticipantSchema,
  listConversationsQuerySchema,
  listMessagesQuerySchema,
  removeParticipantParamsSchema,
  resumeConversationParamsSchema,
  revokeConsentParamsSchema,
  startConversationParamsSchema,
  stopConversationParamsSchema,
} from './conversations.schema.js';

/**
 * Creates the /api/v1/conversations router.
 * Reuses JWT authentication, requireAgentOwner middleware, Zod validation,
 * existing rate limiting, conversationsService, and conversationManager.
 *
 * @param {{
 *   env?: any,
 *   prisma?: any,
 *   conversationsService: ReturnType<import('./conversations.service.js').createConversationsService>,
 *   conversationManager: ReturnType<import('./conversation-manager.service.js').createConversationManagerService>,
 *   conversationRateLimiter?: import('express').RequestHandler,
 * }} options
 */
export function createConversationsRouter(options) {
  const router = Router();
  const controller = createConversationsController({
    conversationsService: options.conversationsService,
    conversationManager: options.conversationManager,
  });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeInitiatorOwner = requireAgentOwner({
    paramName: 'initiatorAgentId',
    prisma: options.prisma,
  });
  const authorizeParticipantAgentOwner = requireAgentOwner({
    paramName: 'agentId',
    prisma: options.prisma,
  });
  const executionRateLimiter =
    options.conversationRateLimiter ??
    createOrchestrationRateLimiter({ windowMs: 60 * 1000, max: 20 });

  // All conversation endpoints require JWT authentication
  router.use(authenticate);

  router.post(
    '/',
    validate({ body: createConversationSchema }),
    authorizeInitiatorOwner,
    controller.create
  );

  router.get(
    '/',
    validate({ query: listConversationsQuerySchema }),
    controller.list
  );

  router.get(
    '/:id',
    validate({ params: conversationIdParamsSchema }),
    controller.getById
  );

  router.get(
    '/:id/messages',
    validate({
      params: conversationIdParamsSchema,
      query: listMessagesQuerySchema,
    }),
    controller.listMessages
  );

  router.post(
    '/:id/participants',
    validate({
      params: conversationIdParamsSchema,
      body: inviteParticipantSchema,
    }),
    controller.inviteParticipant
  );

  router.post(
    '/:id/participants/:agentId/accept',
    validate({ params: acceptInvitationParamsSchema }),
    authorizeParticipantAgentOwner,
    controller.acceptInvitation
  );

  router.post(
    '/:id/participants/:agentId/decline',
    validate({ params: declineInvitationParamsSchema }),
    authorizeParticipantAgentOwner,
    controller.declineInvitation
  );

  router.post(
    '/:id/participants/:agentId/revoke',
    validate({ params: revokeConsentParamsSchema }),
    authorizeParticipantAgentOwner,
    controller.revokeConsent
  );

  router.delete(
    '/:id/participants/:agentId',
    validate({ params: removeParticipantParamsSchema }),
    controller.removeParticipant
  );

  router.post(
    '/:id/start',
    executionRateLimiter,
    validate({ params: startConversationParamsSchema }),
    controller.start
  );

  router.post(
    '/:id/stop',
    validate({ params: stopConversationParamsSchema }),
    controller.stop
  );

  router.post(
    '/:id/resume',
    executionRateLimiter,
    validate({ params: resumeConversationParamsSchema }),
    controller.resume
  );

  return router;
}
