import { getEnv } from '../../config/env.js';
import {
  clearRefreshCookie,
  parseCookies,
  REFRESH_COOKIE_NAME,
  setRefreshCookie,
} from '../../utils/cookies.js';
import { UnauthorizedError } from '../../utils/errors.js';
import { sendSuccess } from '../../utils/response.js';

function extractRequestMeta(req) {
  return {
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 255)
        : undefined,
    ipAddress: req.ip,
  };
}

function extractRefreshToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[REFRESH_COOKIE_NAME] ?? req.validated?.body?.refreshToken ?? null;
}

/**
 * Creates thin HTTP controllers for authentication endpoints.
 * Refresh tokens are stored in HTTP-only cookies and never returned in JSON payloads.
 * @param {{ authService: ReturnType<import('./auth.service.js').createAuthService>, env?: ReturnType<typeof getEnv> }} deps
 */
export function createAuthController({ authService, env }) {
  const resolveEnv = () => env ?? getEnv();

  return {
    async register(req, res) {
      const currentEnv = resolveEnv();
      const result = await authService.register(
        req.validated.body,
        extractRequestMeta(req)
      );

      setRefreshCookie(res, result.refreshToken, currentEnv, result.refreshMaxAgeMs);

      return sendSuccess(
        res,
        {
          user: result.user,
          company: result.company,
          accessToken: result.accessToken,
          expiresIn: result.expiresIn,
        },
        201
      );
    },

    async login(req, res) {
      const currentEnv = resolveEnv();
      const result = await authService.login(
        req.validated.body,
        extractRequestMeta(req)
      );

      setRefreshCookie(res, result.refreshToken, currentEnv, result.refreshMaxAgeMs);

      return sendSuccess(res, {
        user: result.user,
        companies: result.companies,
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
      });
    },

    async refresh(req, res) {
      const currentEnv = resolveEnv();
      const rawToken = extractRefreshToken(req);

      try {
        const result = await authService.refresh(rawToken, extractRequestMeta(req));

        setRefreshCookie(res, result.refreshToken, currentEnv, result.refreshMaxAgeMs);

        return sendSuccess(res, {
          user: result.user,
          accessToken: result.accessToken,
          expiresIn: result.expiresIn,
        });
      } catch (err) {
        // Only clear the refresh cookie on explicit 401 auth rejection, not transient 5xx DB errors
        if (err instanceof UnauthorizedError) {
          clearRefreshCookie(res, currentEnv);
        }
        throw err;
      }
    },

    async logout(req, res) {
      const currentEnv = resolveEnv();
      const rawToken = extractRefreshToken(req);

      await authService.logout(rawToken);
      clearRefreshCookie(res, currentEnv);

      return sendSuccess(res, { message: 'Logged out successfully' });
    },

    async me(req, res) {
      const profile = await authService.getCurrentUser(req.user.id);
      return sendSuccess(res, { user: profile });
    },
  };
}
