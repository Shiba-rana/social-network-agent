export const REFRESH_COOKIE_NAME = 'refreshToken';

/**
 * Parses an HTTP Cookie header string into a key-value map without extra dependencies.
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return {};
  }

  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const separatorIdx = part.indexOf('=');
    if (separatorIdx === -1) {
      continue;
    }
    const key = part.slice(0, separatorIdx).trim();
    const rawValue = part.slice(separatorIdx + 1).trim();
    if (!key) {
      continue;
    }
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

/**
 * Builds secure cookie attributes for the HTTP-only refresh token cookie.
 * Uses `SameSite=None` + `Secure` when configured for cross-origin production deployments
 * (e.g., Vercel frontend calling Render backend).
 * @param {{ NODE_ENV: string, COOKIE_SAME_SITE?: 'lax' | 'strict' | 'none' }} env
 * @param {number} [maxAgeMs]
 */
export function getRefreshCookieOptions(env, maxAgeMs) {
  const isProd = env.NODE_ENV === 'production';
  const sameSite = env.COOKIE_SAME_SITE ?? 'lax';
  return {
    httpOnly: true,
    sameSite,
    secure: isProd || sameSite === 'none',
    path: '/api/v1/auth',
    ...(typeof maxAgeMs === 'number' ? { maxAge: maxAgeMs } : {}),
  };
}

/**
 * Sets the HTTP-only refresh token cookie on the response.
 */
export function setRefreshCookie(res, token, env, maxAgeMs) {
  res.cookie(REFRESH_COOKIE_NAME, token, getRefreshCookieOptions(env, maxAgeMs));
}

/**
 * Clears the HTTP-only refresh token cookie on logout.
 */
export function clearRefreshCookie(res, env) {
  res.clearCookie(REFRESH_COOKIE_NAME, getRefreshCookieOptions(env));
}
