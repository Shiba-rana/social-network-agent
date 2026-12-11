import { Router } from 'express';
import {
  createAuthMiddleware,
  requireAgentOwner,
  requireCompanyOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createAgentsController } from './agents.controller.js';
import {
  agentIdParamsSchema,
  createAgentSchema,
  listAgentsQuerySchema,
  updateAgentSchema,
  updateAgentStatusSchema,
} from './agents.schema.js';
import { createAgentsService } from './agents.service.js';

/**
 * Creates the /api/v1/agents router.
 * Reuses JWT authentication, requireCompanyOwner (on create), and requireAgentOwner (on update/status).
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createAgentsRouter(options = {}) {
  const router = Router();
  const agentsService = createAgentsService({
    prisma: options.prisma,
    embeddingSyncService: options.embeddingSyncService,
  });
  const controller = createAgentsController({ agentsService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeCompanyOwner = requireCompanyOwner({
    paramName: 'companyId',
    prisma: options.prisma,
  });
  const authorizeAgentOwner = requireAgentOwner({
    paramName: 'id',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get('/', validate({ query: listAgentsQuerySchema }), controller.list);

  router.post(
    '/',
    validate({ body: createAgentSchema }),
    authorizeCompanyOwner,
    controller.create
  );

  router.get('/:id', validate({ params: agentIdParamsSchema }), controller.getById);

  router.patch(
    '/:id',
    validate({ params: agentIdParamsSchema, body: updateAgentSchema }),
    authorizeAgentOwner,
    controller.update
  );

  router.patch(
    '/:id/status',
    validate({ params: agentIdParamsSchema, body: updateAgentStatusSchema }),
    authorizeAgentOwner,
    controller.updateStatus
  );

  return router;
}
