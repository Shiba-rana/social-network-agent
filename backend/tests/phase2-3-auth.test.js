import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import {
  createAuthMiddleware,
  requireCompanyOwner,
} from '../src/middlewares/auth.middleware.js';
import { errorMiddleware } from '../src/middlewares/error.middleware.js';
import {
  createAuthRateLimiter,
  createRefreshRateLimiter,
} from '../src/middlewares/rate-limit.middleware.js';
import { getRefreshCookieOptions, REFRESH_COOKIE_NAME } from '../src/utils/cookies.js';
import { hashToken } from '../src/utils/jwt.js';
import { verifyPassword } from '../src/utils/password.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CORS_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  GOOGLE_GENERATIVE_AI_API_KEY: '',
});

/**
 * Lightweight in-memory Prisma double covering User, Company, and RefreshToken operations
 * so auth tests remain deterministic and fast without requiring external DB mutation.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const refreshTokens = [];

  function pick(obj, select) {
    if (!select) return { ...obj };
    const out = {};
    for (const [key, val] of Object.entries(select)) {
      if (val === true) {
        out[key] = obj[key];
      }
    }
    return out;
  }

  const client = {
    _store: { users, companies, refreshTokens },

    async $transaction(fn) {
      return fn(client);
    },

    user: {
      async findUnique({ where, select }) {
        const found = users.find((u) =>
          where.id ? u.id === where.id : u.email === where.email
        );
        if (!found) return null;
        const result = pick(found, select);
        if (select?.companies) {
          result.companies = companies
            .filter((c) => c.ownerId === found.id)
            .map((c) => {
              const cOut = pick(c, select.companies.select);
              if (select.companies.select?.agents) {
                cOut.agents = [];
              }
              return cOut;
            });
        }
        return result;
      },

      async create({ data, select }) {
        if (users.some((u) => u.email === data.email)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        const record = {
          id: `usr_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        users.push(record);
        return pick(record, select);
      },
    },

    company: {
      async findUnique({ where, select }) {
        const found = companies.find((c) =>
          where.id ? c.id === where.id : c.slug === where.slug
        );
        return found ? pick(found, select) : null;
      },

      async create({ data, select }) {
        if (companies.some((c) => c.slug === data.slug)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        const record = {
          id: `cmp_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        companies.push(record);
        return pick(record, select);
      },
    },

    refreshToken: {
      async create({ data }) {
        const record = {
          id: `rt_${crypto.randomUUID().slice(0, 8)}`,
          revokedAt: null,
          replacedById: null,
          createdAt: new Date(),
          ...data,
        };
        refreshTokens.push(record);
        return { ...record };
      },

      async findUnique({ where, include }) {
        const found = refreshTokens.find((t) =>
          where.tokenHash ? t.tokenHash === where.tokenHash : t.id === where.id
        );
        if (!found) return null;
        const result = { ...found };
        if (include?.user) {
          const u = users.find((x) => x.id === found.userId);
          result.user = u ? pick(u, include.user.select) : null;
        }
        return result;
      },

      async update({ where, data }) {
        const found = refreshTokens.find((t) => t.id === where.id);
        if (!found) return null;
        Object.assign(found, data);
        return { ...found };
      },

      async updateMany({ where, data }) {
        let count = 0;
        for (const t of refreshTokens) {
          const matchesHash =
            where.tokenHash === undefined || t.tokenHash === where.tokenHash;
          const matchesFamily =
            where.familyId === undefined || t.familyId === where.familyId;
          const matchesRevoked =
            where.revokedAt === undefined || t.revokedAt === where.revokedAt;
          if (matchesHash && matchesFamily && matchesRevoked) {
            Object.assign(t, data);
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  return client;
}

function extractCookieValue(setCookieHeaders, name) {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : [];
  const target = list.find((header) => header.startsWith(`${name}=`));
  if (!target) return null;
  const firstPart = target.split(';')[0];
  return decodeURIComponent(firstPart.slice(name.length + 1));
}

const VALID_REGISTER_PAYLOAD = {
  email: 'Founder@NovaCloud.ai',
  password: 'StrongPassword123',
  fullName: 'Elena Vance',
  company: {
    name: 'NovaCloud AI',
    industry: 'Cloud & GPU Infrastructure',
    description: 'Serverless GPU clusters and low-latency inference infrastructure.',
    website: 'https://novacloud.example.com',
  },
};

describe('Phase 2.3 — JWT Authentication System', () => {
  let mockPrisma;
  let app;

  beforeEach(() => {
    mockPrisma = createMockPrisma();
    app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 2, pgvectorEnabled: true }),
    });
  });

  it('registers a user + initial company, sets HTTP-only cookie, and hashes password & refresh token', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.email).toBe('founder@novacloud.ai');
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.refreshToken).toBeUndefined();
    expect(res.body.data.company.slug).toBe('novacloud-ai');
    expect(typeof res.body.data.accessToken).toBe('string');

    // Verify HTTP-only & SameSite cookie attributes
    const setCookie = res.headers['set-cookie'];
    expect(setCookie).toBeDefined();
    expect(setCookie[0]).toContain(`${REFRESH_COOKIE_NAME}=`);
    expect(setCookie[0]).toContain('HttpOnly');
    expect(setCookie[0]).toContain('SameSite=Lax');
    expect(setCookie[0]).toContain('Path=/api/v1/auth');

    // Verify DB never stores plain-text password or raw refresh token
    const storedUser = mockPrisma._store.users[0];
    expect(storedUser.passwordHash).not.toBe(VALID_REGISTER_PAYLOAD.password);
    expect(storedUser.passwordHash).toContain(':');

    const rawRefresh = extractCookieValue(setCookie, REFRESH_COOKIE_NAME);
    const storedRefresh = mockPrisma._store.refreshTokens[0];
    expect(storedRefresh.tokenHash).toBe(hashToken(rawRefresh));
    expect(storedRefresh.tokenHash).not.toBe(rawRefresh);
  });

  it('rejects duplicate email registration with 409 CONFLICT', async () => {
    const first = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    expect(first.status).toBe(201);

    const duplicate = await request(app)
      .post('/api/v1/auth/register')
      .send({
        ...VALID_REGISTER_PAYLOAD,
        email: '  founder@novacloud.ai ',
        company: {
          ...VALID_REGISTER_PAYLOAD.company,
          name: 'Another Company',
        },
      });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.success).toBe(false);
    expect(duplicate.body.error.code).toBe('CONFLICT');
  });

  it('validates registration payload with Zod', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: 'not-an-email',
        password: 'weak',
        fullName: 'A',
        company: { name: 'X', industry: 'Y', description: 'short' },
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it('logs in valid users and rejects invalid credentials with identical generic error messages', async () => {
    await request(app).post('/api/v1/auth/register').send(VALID_REGISTER_PAYLOAD);

    const loginOk = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'founder@novacloud.ai',
        password: VALID_REGISTER_PAYLOAD.password,
      });

    expect(loginOk.status).toBe(200);
    expect(loginOk.body.success).toBe(true);
    expect(loginOk.body.data.user.passwordHash).toBeUndefined();
    expect(loginOk.body.data.companies).toHaveLength(1);
    expect(typeof loginOk.body.data.accessToken).toBe('string');

    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'founder@novacloud.ai',
        password: 'WrongPassword123',
      });

    const unknownEmail = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: 'ghost@unknown.ai',
        password: 'WrongPassword123',
      });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.error.message).toBe('Invalid email or password');
    expect(unknownEmail.body.error.message).toBe(wrongPassword.body.error.message);
  });

  it('protects GET /api/v1/auth/me and rejects missing, invalid, wrong-type, or expired tokens', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const accessToken = reg.body.data.accessToken;
    const refreshToken = extractCookieValue(
      reg.headers['set-cookie'],
      REFRESH_COOKIE_NAME
    );

    const noToken = await request(app).get('/api/v1/auth/me');
    expect(noToken.status).toBe(401);

    const badToken = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badToken.status).toBe(401);

    const refreshAsBearer = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refreshToken}`);
    expect(refreshAsBearer.status).toBe(401);

    const expiredToken = jwt.sign(
      { sub: reg.body.data.user.id, email: reg.body.data.user.email, type: 'access' },
      testEnv.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.message).toBe('Access token has expired');

    const okRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.user.email).toBe('founder@novacloud.ai');
    expect(okRes.body.data.user.passwordHash).toBeUndefined();
    expect(okRes.body.data.user.companies).toHaveLength(1);
  });

  it('rotates refresh tokens and revokes entire token family on reuse detection', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const initialCookie = reg.headers['set-cookie'][0];
    const token1 = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME);

    // Legitimate refresh rotates token1 -> token2
    const refresh1 = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', initialCookie);

    expect(refresh1.status).toBe(200);
    expect(typeof refresh1.body.data.accessToken).toBe('string');
    const token2 = extractCookieValue(
      refresh1.headers['set-cookie'],
      REFRESH_COOKIE_NAME
    );
    expect(token2).toBeTruthy();
    expect(token2).not.toBe(token1);

    // Replay of already-rotated token1 triggers reuse detection and revokes family
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: token1 });
    expect(replay.status).toBe(401);

    // Even token2 (same family) is now invalidated
    const afterReuse = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: token2 });
    expect(afterReuse.status).toBe(401);
  });

  it('revokes refresh session and clears cookie on logout', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const cookieHeader = reg.headers['set-cookie'][0];

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookieHeader);

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.success).toBe(true);
    expect(logoutRes.headers['set-cookie'][0]).toContain(`${REFRESH_COOKIE_NAME}=;`);

    const refreshAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader);
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('protects login against brute-force attempts via rate limiting', async () => {
    const strictApp = createApp({
      env: testEnv,
      prisma: mockPrisma,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 2 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const payload = { email: 'test@example.com', password: 'WrongPassword123' };
    const r1 = await request(strictApp).post('/api/v1/auth/login').send(payload);
    const r2 = await request(strictApp).post('/api/v1/auth/login').send(payload);
    const r3 = await request(strictApp).post('/api/v1/auth/login').send(payload);

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('enforces company ownership authorization middleware', async () => {
    const userA = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const userB = await request(app)
      .post('/api/v1/auth/register')
      .send({
        ...VALID_REGISTER_PAYLOAD,
        email: 'other@finpulse.io',
        company: {
          name: 'FinPulse Labs',
          industry: 'Fintech',
          description: 'Real-time payment fraud intelligence for global institutions.',
        },
      });

    const companyAId = userA.body.data.company.id;

    // Build minimal test router using the reusable auth & ownership middlewares
    const testRouterApp = express();
    testRouterApp.get(
      '/companies/:companyId/secret',
      createAuthMiddleware({ env: testEnv, prisma: mockPrisma }),
      requireCompanyOwner({ paramName: 'companyId', prisma: mockPrisma }),
      (req, res) => res.json({ success: true, companyId: req.company.id })
    );
    testRouterApp.use(errorMiddleware);

    const ownerRes = await request(testRouterApp)
      .get(`/companies/${companyAId}/secret`)
      .set('Authorization', `Bearer ${userA.body.data.accessToken}`);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.companyId).toBe(companyAId);

    const nonOwnerRes = await request(testRouterApp)
      .get(`/companies/${companyAId}/secret`)
      .set('Authorization', `Bearer ${userB.body.data.accessToken}`);
    expect(nonOwnerRes.status).toBe(403);
    expect(nonOwnerRes.body.error.code).toBe('FORBIDDEN');

    const missingCompanyRes = await request(testRouterApp)
      .get('/companies/cmp_does_not_exist/secret')
      .set('Authorization', `Bearer ${userA.body.data.accessToken}`);
    expect(missingCompanyRes.status).toBe(404);
  });

  it('enables Secure flag on refresh cookies in production and supports cross-origin SameSite=None', () => {
    const prodOpts = getRefreshCookieOptions({ NODE_ENV: 'production' }, 3600_000);
    expect(prodOpts.secure).toBe(true);
    expect(prodOpts.httpOnly).toBe(true);
    expect(prodOpts.sameSite).toBe('lax');

    const crossOriginOpts = getRefreshCookieOptions(
      { NODE_ENV: 'production', COOKIE_SAME_SITE: 'none' },
      3600_000
    );
    expect(crossOriginOpts.secure).toBe(true);
    expect(crossOriginOpts.httpOnly).toBe(true);
    expect(crossOriginOpts.sameSite).toBe('none');
    expect(crossOriginOpts.path).toBe('/api/v1/auth');

    const devOpts = getRefreshCookieOptions({ NODE_ENV: 'development' }, 3600_000);
    expect(devOpts.secure).toBe(false);
  });

  it('rejects identical JWT_SECRET and JWT_REFRESH_SECRET and invalid duration formats in parseEnv', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
        JWT_SECRET: 's'.repeat(32),
        JWT_REFRESH_SECRET: 's'.repeat(32),
        GOOGLE_GENERATIVE_AI_API_KEY: '',
      })
    ).toThrow(/JWT_REFRESH_SECRET must be different from JWT_SECRET/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
        JWT_SECRET: 'a'.repeat(32),
        JWT_REFRESH_SECRET: 'b'.repeat(32),
        JWT_EXPIRES_IN: 'forever',
        GOOGLE_GENERATIVE_AI_API_KEY: '',
      })
    ).toThrow(/JWT_EXPIRES_IN must match format/);
  });

  it('sets Cache-Control: no-store and Pragma: no-cache headers on all auth responses', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);

    expect(reg.headers['cache-control']).toBe('no-store');
    expect(reg.headers.pragma).toBe('no-cache');

    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${reg.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.headers['cache-control']).toBe('no-store');
    expect(me.headers.pragma).toBe('no-cache');
  });

  it('rate-limits excessive /auth/refresh attempts with 429 RATE_LIMIT_EXCEEDED', async () => {
    const strictRefreshApp = createApp({
      env: testEnv,
      prisma: mockPrisma,
      refreshRateLimiter: createRefreshRateLimiter({ windowMs: 60_000, max: 2 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const r1 = await request(strictRefreshApp).post('/api/v1/auth/refresh').send({});
    const r2 = await request(strictRefreshApp).post('/api/v1/auth/refresh').send({});
    const r3 = await request(strictRefreshApp).post('/api/v1/auth/refresh').send({});

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('prevents concurrent refresh double-rotation and revokes token family on race', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const cookieHeader = reg.headers['set-cookie'][0];

    // Simulate two concurrent refresh requests with the identical token
    const [res1, res2] = await Promise.all([
      request(app).post('/api/v1/auth/refresh').set('Cookie', cookieHeader),
      request(app).post('/api/v1/auth/refresh').set('Cookie', cookieHeader),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);

    // The newly issued token from the winning request must now also be revoked by reuse detection
    const winner = res1.status === 200 ? res1 : res2;
    const rotatedCookie = winner.headers['set-cookie'][0];
    const followUp = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', rotatedCookie);
    expect(followUp.status).toBe(401);
  });

  it('handles expired refresh tokens, deleted-user refresh tokens, and preserves cookie on transient 500 errors', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const cookieHeader = reg.headers['set-cookie'][0];

    // 1. Transient DB 500 during refresh must NOT clear the client's refresh cookie
    const origFindUnique = mockPrisma.refreshToken.findUnique;
    mockPrisma.refreshToken.findUnique = async () => {
      throw new Error('Temporary PostgreSQL connection timeout');
    };
    const dbErrRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader);
    expect(dbErrRes.status).toBe(500);
    expect(dbErrRes.headers['set-cookie']).toBeUndefined();
    mockPrisma.refreshToken.findUnique = origFindUnique;

    // 2. Expired DB record rejects with 401 and clears the refresh cookie
    mockPrisma._store.refreshTokens[0].expiresAt = new Date(Date.now() - 60_000);
    const expiredRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.headers['set-cookie'][0]).toContain(`${REFRESH_COOKIE_NAME}=;`);

    // 3. Deleted user associated with a valid refresh token returns 401 (never 500)
    const reg2 = await request(app)
      .post('/api/v1/auth/register')
      .send({
        ...VALID_REGISTER_PAYLOAD,
        email: 'ephemeral@novacloud.ai',
        company: {
          ...VALID_REGISTER_PAYLOAD.company,
          name: 'Ephemeral Co',
        },
      });
    const cookie2 = reg2.headers['set-cookie'][0];
    const user2Idx = mockPrisma._store.users.findIndex(
      (u) => u.email === 'ephemeral@novacloud.ai'
    );
    mockPrisma._store.users.splice(user2Idx, 1);

    const deletedUserRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie2);
    expect(deletedUserRes.status).toBe(401);
  });

  it('safely handles malformed or non-string inputs in verifyPassword and enforces per-user /auth/me isolation', async () => {
    expect(await verifyPassword('Password123', null)).toBe(false);
    expect(await verifyPassword(null, 'abcd:1234')).toBe(false);
    expect(await verifyPassword('Password123', 'abcd:not-hex!')).toBe(false);
    expect(await verifyPassword('Password123', 'abcd:123')).toBe(false);

    const userA = await request(app)
      .post('/api/v1/auth/register')
      .send(VALID_REGISTER_PAYLOAD);
    const userB = await request(app)
      .post('/api/v1/auth/register')
      .send({
        ...VALID_REGISTER_PAYLOAD,
        email: 'isolated@finpulse.io',
        fullName: 'Bob Isolated',
        company: {
          name: 'FinPulse Isolated',
          industry: 'Fintech',
          description: 'Independent fintech analytics organization.',
        },
      });

    const meA = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${userA.body.data.accessToken}`);
    const meB = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${userB.body.data.accessToken}`);

    expect(meA.status).toBe(200);
    expect(meB.status).toBe(200);
    expect(meA.body.data.user.email).toBe('founder@novacloud.ai');
    expect(meA.body.data.user.companies.map((c) => c.name)).toEqual(['NovaCloud AI']);
    expect(meB.body.data.user.email).toBe('isolated@finpulse.io');
    expect(meB.body.data.user.companies.map((c) => c.name)).toEqual([
      'FinPulse Isolated',
    ]);
  });
});
