import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { UnauthorizedError } from './errors.js';

const DURATION_UNITS_MS = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * Parses a JWT duration string (e.g., "15m", "7d", "3600s") into milliseconds.
 * @param {string} duration
 * @returns {number}
 */
export function parseDurationToMs(duration) {
  const match = /^(\d+)([smhd])$/.exec(String(duration).trim());
  if (!match) {
    throw new Error(`Unsupported JWT duration format: ${duration}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  return amount * DURATION_UNITS_MS[unit];
}

/**
 * Computes a deterministic SHA-256 hex digest of a token for safe DB storage.
 * @param {string} token
 * @returns {string}
 */
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Generates a signed JWT access token.
 * @param {{ id: string, email: string }} user
 * @param {{ JWT_SECRET: string, JWT_EXPIRES_IN: string }} env
 * @returns {{ token: string, expiresIn: string }}
 */
export function signAccessToken(user, env) {
  const token = jwt.sign(
    {
      sub: user.id,
      email: user.email,
      type: 'access',
      jti: crypto.randomUUID(),
    },
    env.JWT_SECRET,
    {
      expiresIn: env.JWT_EXPIRES_IN,
      algorithm: 'HS256',
    }
  );

  return { token, expiresIn: env.JWT_EXPIRES_IN };
}

/**
 * Generates a signed JWT refresh token bound to a rotation family.
 * @param {{ userId: string, familyId?: string }} params
 * @param {{ JWT_REFRESH_SECRET: string, JWT_REFRESH_EXPIRES_IN: string }} env
 * @returns {{ token: string, tokenHash: string, familyId: string, expiresAt: Date, maxAgeMs: number }}
 */
export function signRefreshToken({ userId, familyId = crypto.randomUUID() }, env) {
  const maxAgeMs = parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN);
  const expiresAt = new Date(Date.now() + maxAgeMs);

  const token = jwt.sign(
    {
      sub: userId,
      familyId,
      type: 'refresh',
      jti: crypto.randomUUID(),
    },
    env.JWT_REFRESH_SECRET,
    {
      expiresIn: env.JWT_REFRESH_EXPIRES_IN,
      algorithm: 'HS256',
    }
  );

  return {
    token,
    tokenHash: hashToken(token),
    familyId,
    expiresAt,
    maxAgeMs,
  };
}

/**
 * Verifies a JWT access token and validates its type claim.
 * @param {string} token
 * @param {{ JWT_SECRET: string }} env
 * @returns {{ sub: string, email: string, type: 'access', jti: string }}
 */
export function verifyAccessToken(token, env) {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      payload.type !== 'access' ||
      typeof payload.sub !== 'string'
    ) {
      throw new UnauthorizedError('Invalid access token');
    }

    return payload;
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    if (err?.name === 'TokenExpiredError') {
      throw new UnauthorizedError('Access token has expired');
    }
    throw new UnauthorizedError('Invalid access token');
  }
}

/**
 * Verifies a JWT refresh token and validates its type and family claims.
 * @param {string} token
 * @param {{ JWT_REFRESH_SECRET: string }} env
 * @returns {{ sub: string, familyId: string, type: 'refresh', jti: string }}
 */
export function verifyRefreshToken(token, env) {
  try {
    const payload = jwt.verify(token, env.JWT_REFRESH_SECRET, {
      algorithms: ['HS256'],
    });

    if (
      typeof payload !== 'object' ||
      payload === null ||
      payload.type !== 'refresh' ||
      typeof payload.sub !== 'string' ||
      typeof payload.familyId !== 'string'
    ) {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    return payload;
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError('Invalid or expired refresh token');
  }
}
