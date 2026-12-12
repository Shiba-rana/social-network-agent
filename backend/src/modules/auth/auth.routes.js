import { Router } from 'express';
import { createAuthMiddleware } from '../../middlewares/auth.middleware.js';
import {
  createAuthRateLimiter,
  createRefreshRateLimiter,
} from '../../middlewares/rate-limit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createAuthController } from './auth.controller.js';
import {
  loginSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
} from './auth.schema.js';
import { createAuthService } from './auth.service.js';

function noStoreAuthHeaders(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}

/**
 * Creates the /api/v1/auth router.
 * @param {{ env?: any, prisma?: any, authRateLimiter?: any, refreshRateLimiter?: any }} [options]
 */
export function createAuthRouter(options = {}) {
  const router = Router();
  const authService = createAuthService({
    prisma: options.prisma,
    env: options.env,
    onSessionRevoked: options.onSessionRevoked,
  });
  const controller = createAuthController({
    authService,
    env: options.env,
  });

  const authenticate = createAuthMiddleware({
    env: options.env,
    prisma: options.prisma,
  });
  const authRateLimiter = options.authRateLimiter ?? createAuthRateLimiter();
  const refreshRateLimiter =
    options.refreshRateLimiter ?? createRefreshRateLimiter();

  router.use(noStoreAuthHeaders);

  router.post(
    '/register',
    authRateLimiter,
    validate({ body: registerSchema }),
    controller.register
  );

  router.post(
    '/login',
    authRateLimiter,
    validate({ body: loginSchema }),
    controller.login
  );

  router.post(
    '/refresh',
    refreshRateLimiter,
    validate({ body: refreshSchema }),
    controller.refresh
  );

  router.post('/logout', validate({ body: logoutSchema }), controller.logout);

  router.get('/me', authenticate, controller.me);

  return router;
}
