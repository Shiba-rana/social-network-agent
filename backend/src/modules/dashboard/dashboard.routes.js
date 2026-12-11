import { Router } from 'express';
import { createAuthMiddleware } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createDashboardController } from './dashboard.controller.js';
import { dashboardOverviewQuerySchema } from './dashboard.schema.js';
import { createDashboardService } from './dashboard.service.js';

/**
 * Creates the /api/v1/dashboard router.
 * Requires JWT authentication for all dashboard aggregation endpoints.
 * @param {{ env?: any, prisma?: any, dashboardService?: any }} [options]
 */
export function createDashboardRouter(options = {}) {
  const router = Router();
  const dashboardService =
    options.dashboardService ??
    createDashboardService({ prisma: options.prisma });
  const controller = createDashboardController({ dashboardService });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });

  router.use(authenticate);

  router.get(
    '/overview',
    validate({ query: dashboardOverviewQuerySchema }),
    controller.getOverview
  );

  return router;
}
