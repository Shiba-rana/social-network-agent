import rateLimit from 'express-rate-limit';

/**
 * Creates a brute-force protection rate limiter for sensitive auth endpoints.
 * @param {{ windowMs?: number, max?: number }} [options]
 */
export function createAuthRateLimiter(options = {}) {
  return rateLimit({
    windowMs: options.windowMs ?? 15 * 60 * 1000,
    max: options.max ?? 15,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_req, res) {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many authentication attempts. Please try again later.',
        },
      });
    },
  });
}

/**
 * Creates a rate limiter for refresh-token rotation requests.
 * Generous enough for normal multi-tab reloads while blocking token probing / DoS.
 * @param {{ windowMs?: number, max?: number }} [options]
 */
export function createRefreshRateLimiter(options = {}) {
  return rateLimit({
    windowMs: options.windowMs ?? 15 * 60 * 1000,
    max: options.max ?? 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_req, res) {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many session refresh attempts. Please try again later.',
        },
      });
    },
  });
}
