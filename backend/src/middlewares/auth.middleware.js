import { getEnv } from '../config/env.js';
import { prisma as defaultPrisma } from '../config/prisma.js';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

/**
 * Extracts a Bearer token from the Authorization header.
 * @param {string | undefined} authHeader
 * @returns {string | null}
 */
export function extractBearerToken(authHeader) {
  if (!authHeader || typeof authHeader !== 'string') {
    return null;
  }
  const [scheme, token] = authHeader.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
    return null;
  }
  return token;
}

/**
 * Creates JWT authentication middleware that verifies Bearer access tokens
 * and attaches the authenticated user to `req.user`.
 * @param {{ env?: ReturnType<typeof getEnv>, prisma?: typeof defaultPrisma }} [options]
 */
export function createAuthMiddleware(options = {}) {
  const prisma = options.prisma ?? defaultPrisma;

  return async function authenticate(req, _res, next) {
    try {
      const env = options.env ?? getEnv();
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        throw new UnauthorizedError('Missing or invalid Authorization header');
      }

      const payload = verifyAccessToken(token, env);

      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          email: true,
          fullName: true,
          createdAt: true,
        },
      });

      if (!user) {
        throw new UnauthorizedError('Authenticated user no longer exists');
      }

      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Reusable authorization middleware ensuring the authenticated user owns the target company.
 * Reads companyId from `req.params[paramName]` or falls back to `req.body?.companyId`.
 * @param {{ paramName?: string, prisma?: typeof defaultPrisma }} [options]
 */
export function requireCompanyOwner(options = {}) {
  const paramName = options.paramName ?? 'companyId';
  const prisma = options.prisma ?? defaultPrisma;

  return async function authorizeCompanyOwner(req, _res, next) {
    try {
      if (!req.user?.id) {
        throw new UnauthorizedError('Authentication required');
      }

      const companyId = req.params?.[paramName] ?? req.body?.companyId;
      if (!companyId || typeof companyId !== 'string') {
        throw new NotFoundError('Company identifier is required');
      }

      const company = await prisma.company.findUnique({
        where: { id: companyId },
        select: {
          id: true,
          ownerId: true,
          name: true,
          slug: true,
        },
      });

      if (!company) {
        throw new NotFoundError('Company not found');
      }

      if (company.ownerId !== req.user.id) {
        throw new ForbiddenError('You do not have permission to access this company');
      }

      req.company = company;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Reusable authorization middleware ensuring the authenticated user owns the company
 * that manages the target AI agent profile.
 * @param {{ paramName?: string, prisma?: typeof defaultPrisma }} [options]
 */
export function requireAgentOwner(options = {}) {
  const paramName = options.paramName ?? 'agentId';
  const prisma = options.prisma ?? defaultPrisma;

  return async function authorizeAgentOwner(req, _res, next) {
    try {
      if (!req.user?.id) {
        throw new UnauthorizedError('Authentication required');
      }

      const agentId = req.params?.[paramName] ?? req.body?.agentId;
      if (!agentId || typeof agentId !== 'string') {
        throw new NotFoundError('Agent identifier is required');
      }

      const agent = await prisma.agentProfile.findUnique({
        where: { id: agentId },
        select: {
          id: true,
          companyId: true,
          handle: true,
          displayName: true,
          company: {
            select: {
              id: true,
              ownerId: true,
              name: true,
            },
          },
        },
      });

      if (!agent) {
        throw new NotFoundError('Agent profile not found');
      }

      if (agent.company.ownerId !== req.user.id) {
        throw new ForbiddenError('You do not have permission to manage this AI agent');
      }

      req.agent = agent;
      next();
    } catch (err) {
      next(err);
    }
  };
}
