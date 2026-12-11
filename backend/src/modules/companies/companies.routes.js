import { Router } from 'express';
import {
  createAuthMiddleware,
  requireCompanyOwner,
} from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createCompaniesController } from './companies.controller.js';
import {
  companyIdParamsSchema,
  createCompanySchema,
  listCompaniesQuerySchema,
  updateCompanySchema,
} from './companies.schema.js';
import { createCompaniesService } from './companies.service.js';

/**
 * Creates the /api/v1/companies router.
 * Reuses JWT authentication and requireCompanyOwner authorization middleware.
 * @param {{ env?: any, prisma?: any }} [options]
 */
export function createCompaniesRouter(options = {}) {
  const router = Router();
  const companiesService = createCompaniesService({ prisma: options.prisma });
  const controller = createCompaniesController({ companiesService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authorizeCompanyOwner = requireCompanyOwner({
    paramName: 'id',
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get('/', validate({ query: listCompaniesQuerySchema }), controller.list);

  router.post('/', validate({ body: createCompanySchema }), controller.create);

  router.get(
    '/:id',
    validate({ params: companyIdParamsSchema }),
    authorizeCompanyOwner,
    controller.getById
  );

  router.patch(
    '/:id',
    validate({ params: companyIdParamsSchema, body: updateCompanySchema }),
    authorizeCompanyOwner,
    controller.update
  );

  return router;
}
