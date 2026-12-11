import { Router } from 'express';
import { validate } from '../../middlewares/validate.middleware.js';
import { createHealthController, healthQuerySchema } from './health.controller.js';

/**
 * Creates the /api/v1/health router.
 * @param {{ environment: string, checkDb?: () => Promise<any> }} options
 */
export function createHealthRouter({ environment, checkDb }) {
  const router = Router();
  const controller = createHealthController({ environment, checkDb });

  router.get('/', validate({ query: healthQuerySchema }), controller);

  return router;
}
