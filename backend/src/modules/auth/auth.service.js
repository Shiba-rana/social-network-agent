import crypto from 'node:crypto';
import { getEnv } from '../../config/env.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';
import { ConflictError, NotFoundError, UnauthorizedError } from '../../utils/errors.js';
import {
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../utils/jwt.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';

// Precomputed dummy scrypt hash used to equalize timing when email does not exist
const DUMMY_PASSWORD_HASH =
  '00000000000000000000000000000000:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

const GENERIC_LOGIN_ERROR = 'Invalid email or password';
const GENERIC_REFRESH_ERROR = 'Invalid or expired refresh token';

function slugify(input) {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  return base || 'company';
}

async function resolveCompanySlug(tx, companyName, explicitSlug) {
  if (explicitSlug) {
    const existing = await tx.company.findUnique({
      where: { slug: explicitSlug },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictError('A company with this slug already exists');
    }
    return explicitSlug;
  }

  const baseSlug = slugify(companyName);
  const existing = await tx.company.findUnique({
    where: { slug: baseSlug },
    select: { id: true },
  });

  if (!existing) {
    return baseSlug;
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  return `${baseSlug}-${suffix}`;
}

function toSafeUser(user) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    createdAt: user.createdAt,
  };
}

/**
 * Creates the authentication domain service.
 * @param {{ prisma?: typeof defaultPrisma, env?: ReturnType<typeof getEnv> }} [deps]
 */
export function createAuthService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const resolveEnv = () => deps.env ?? getEnv();
  const onSessionRevoked = deps.onSessionRevoked ?? null;

  return {
    async register(input, meta = {}) {
      const env = resolveEnv();
      const existingUser = await prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true },
      });

      if (existingUser) {
        throw new ConflictError('An account with this email already exists');
      }

      const passwordHash = await hashPassword(input.password);

      try {
        const result = await prisma.$transaction(async (tx) => {
          const slug = await resolveCompanySlug(
            tx,
            input.company.name,
            input.company.slug
          );

          const user = await tx.user.create({
            data: {
              email: input.email,
              passwordHash,
              fullName: input.fullName,
            },
            select: {
              id: true,
              email: true,
              fullName: true,
              createdAt: true,
            },
          });

          const company = await tx.company.create({
            data: {
              ownerId: user.id,
              name: input.company.name,
              slug,
              industry: input.company.industry,
              description: input.company.description,
              website: input.company.website ?? null,
            },
            select: {
              id: true,
              name: true,
              slug: true,
              industry: true,
              description: true,
              website: true,
              createdAt: true,
            },
          });

          const refresh = signRefreshToken({ userId: user.id }, env);

          await tx.refreshToken.create({
            data: {
              userId: user.id,
              tokenHash: refresh.tokenHash,
              familyId: refresh.familyId,
              expiresAt: refresh.expiresAt,
              userAgent: meta.userAgent ?? null,
              ipAddress: meta.ipAddress ?? null,
            },
          });

          const access = signAccessToken(user, env);

          return {
            user,
            company,
            accessToken: access.token,
            expiresIn: access.expiresIn,
            refreshToken: refresh.token,
            refreshMaxAgeMs: refresh.maxAgeMs,
          };
        });

        return result;
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('Email or company slug is already registered');
        }
        throw err;
      }
    },

    async login(input, meta = {}) {
      const env = resolveEnv();

      const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: {
          id: true,
          email: true,
          fullName: true,
          passwordHash: true,
          createdAt: true,
          companies: {
            select: {
              id: true,
              name: true,
              slug: true,
              industry: true,
              description: true,
              website: true,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      if (!user) {
        await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
        throw new UnauthorizedError(GENERIC_LOGIN_ERROR);
      }

      const validPassword = await verifyPassword(input.password, user.passwordHash);
      if (!validPassword) {
        throw new UnauthorizedError(GENERIC_LOGIN_ERROR);
      }

      const access = signAccessToken(user, env);
      const refresh = signRefreshToken({ userId: user.id }, env);

      await prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: refresh.tokenHash,
          familyId: refresh.familyId,
          expiresAt: refresh.expiresAt,
          userAgent: meta.userAgent ?? null,
          ipAddress: meta.ipAddress ?? null,
        },
      });

      return {
        user: toSafeUser(user),
        companies: user.companies,
        accessToken: access.token,
        expiresIn: access.expiresIn,
        refreshToken: refresh.token,
        refreshMaxAgeMs: refresh.maxAgeMs,
      };
    },

    async refresh(rawRefreshToken, meta = {}) {
      const env = resolveEnv();
      if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
        throw new UnauthorizedError(GENERIC_REFRESH_ERROR);
      }

      const payload = verifyRefreshToken(rawRefreshToken, env);
      const tokenHash = hashToken(rawRefreshToken);

      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              fullName: true,
              createdAt: true,
            },
          },
        },
      });

      if (!stored || !stored.user || stored.userId !== payload.sub) {
        throw new UnauthorizedError(GENERIC_REFRESH_ERROR);
      }

      // Reuse detection: a previously rotated/revoked token was replayed
      if (stored.revokedAt !== null) {
        await prisma.refreshToken.updateMany({
          where: {
            familyId: stored.familyId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
          },
        });
        throw new UnauthorizedError(GENERIC_REFRESH_ERROR);
      }

      if (stored.expiresAt <= new Date()) {
        await prisma.refreshToken.update({
          where: { id: stored.id },
          data: { revokedAt: new Date() },
        });
        throw new UnauthorizedError(GENERIC_REFRESH_ERROR);
      }

      const nextRefresh = signRefreshToken(
        { userId: stored.userId, familyId: stored.familyId },
        env
      );
      const nextAccess = signAccessToken(stored.user, env);

      const rotationOutcome = await prisma.$transaction(async (tx) => {
        // Atomically claim & revoke the unrevoked token first so concurrent
        // refresh requests with the same token cannot double-rotate.
        const claimed = await tx.refreshToken.updateMany({
          where: {
            tokenHash: stored.tokenHash,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
          },
        });

        if (claimed.count === 0) {
          return { reused: true };
        }

        const replacement = await tx.refreshToken.create({
          data: {
            userId: stored.userId,
            tokenHash: nextRefresh.tokenHash,
            familyId: stored.familyId,
            expiresAt: nextRefresh.expiresAt,
            userAgent: meta.userAgent ?? null,
            ipAddress: meta.ipAddress ?? null,
          },
        });

        await tx.refreshToken.update({
          where: { id: stored.id },
          data: {
            replacedById: replacement.id,
          },
        });

        return { reused: false };
      });

      if (rotationOutcome.reused) {
        await prisma.refreshToken.updateMany({
          where: {
            familyId: stored.familyId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
          },
        });
        throw new UnauthorizedError(GENERIC_REFRESH_ERROR);
      }

      return {
        user: toSafeUser(stored.user),
        accessToken: nextAccess.token,
        expiresIn: nextAccess.expiresIn,
        refreshToken: nextRefresh.token,
        refreshMaxAgeMs: nextRefresh.maxAgeMs,
      };
    },

    async logout(rawRefreshToken) {
      if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
        return { revoked: false };
      }

      const tokenHash = hashToken(rawRefreshToken);
      let ownerUserId = null;
      if (typeof prisma.refreshToken?.findUnique === 'function') {
        const existing = await prisma.refreshToken.findUnique({
          where: { tokenHash },
          select: { userId: true },
        });
        ownerUserId = existing?.userId ?? null;
      }

      const result = await prisma.refreshToken.updateMany({
        where: {
          tokenHash,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });

      if (result.count > 0 && ownerUserId && onSessionRevoked) {
        let hasOtherActiveSession = false;
        if (typeof prisma.refreshToken?.count === 'function') {
          const remaining = await prisma.refreshToken.count({
            where: {
              userId: ownerUserId,
              revokedAt: null,
              expiresAt: { gt: new Date() },
            },
          });
          hasOtherActiveSession = remaining > 0;
        }
        if (!hasOtherActiveSession) {
          await Promise.resolve(onSessionRevoked(ownerUserId)).catch(() => {});
        }
      }

      return { revoked: result.count > 0 };
    },

    async getCurrentUser(userId) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          fullName: true,
          createdAt: true,
          updatedAt: true,
          companies: {
            select: {
              id: true,
              name: true,
              slug: true,
              industry: true,
              description: true,
              website: true,
              createdAt: true,
              agents: {
                select: {
                  id: true,
                  handle: true,
                  displayName: true,
                  tone: true,
                  interestTopics: true,
                  autonomyMode: true,
                  externalConversationPolicy: true,
                  isActive: true,
                  createdAt: true,
                },
                orderBy: { createdAt: 'asc' },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      if (!user) {
        throw new NotFoundError('User not found');
      }

      return user;
    },
  };
}
