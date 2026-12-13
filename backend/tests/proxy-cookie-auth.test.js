import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { REFRESH_COOKIE_NAME } from '../src/utils/cookies.js';

const prodProxyEnv = parseEnv({
  NODE_ENV: 'production',
  PORT: '4000',
  CORS_ORIGIN: 'https://ainetwork.vercel.app',
  COOKIE_SAME_SITE: 'none',
  DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
  JWT_SECRET: 'p'.repeat(32),
  JWT_REFRESH_SECRET: 'r'.repeat(32),
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  GOOGLE_GENERATIVE_AI_API_KEY: 'test-dummy-gemini-key-for-proxy-suite',
});

function createInMemoryAuthPrisma() {
  const users = [];
  const companies = [];
  const refreshTokens = [];

  function pick(obj, select) {
    if (!select) return { ...obj };
    const out = {};
    for (const [key, val] of Object.entries(select)) {
      if (val === true) out[key] = obj[key];
    }
    return out;
  }

  const client = {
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
              if (select.companies.select?.agents) cOut.agents = [];
              return cOut;
            });
        }
        return result;
      },
      async create({ data, select }) {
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
          replacedByTokenId: null,
          createdAt: new Date(),
          ...data,
        };
        refreshTokens.push(record);
        return record;
      },
      async findUnique({ where, include, select }) {
        const found = refreshTokens.find((t) =>
          where.tokenHash ? t.tokenHash === where.tokenHash : t.id === where.id
        );
        if (!found) return null;
        if (select) return pick(found, select);
        const out = { ...found };
        if (include?.user) {
          out.user = users.find((u) => u.id === found.userId) ?? null;
        }
        return out;
      },
      async update({ where, data }) {
        const found = refreshTokens.find((t) => t.id === where.id);
        if (!found) return null;
        Object.assign(found, data);
        return found;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const t of refreshTokens) {
          const matchesHash = where.tokenHash ? t.tokenHash === where.tokenHash : true;
          const matchesUser = where.userId ? t.userId === where.userId : true;
          const matchesRevoked = where.revokedAt === null ? t.revokedAt === null : true;
          if (matchesHash && matchesUser && matchesRevoked) {
            Object.assign(t, data);
            count += 1;
          }
        }
        return { count };
      },
      async count({ where }) {
        return refreshTokens.filter(
          (t) =>
            (!where.userId || t.userId === where.userId) &&
            (where.revokedAt === null ? t.revokedAt === null : true) &&
            (!where.expiresAt?.gt || t.expiresAt > where.expiresAt.gt)
        ).length;
      },
    },
  };

  return client;
}

function extractRefreshCookiePair(setCookieHeaders) {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : [];
  const match = list.find((h) => h.startsWith(`${REFRESH_COOKIE_NAME}=`));
  return match ? match.split(';')[0] : null;
}

describe('Stage 1 — Same-Origin Vercel Proxy Cookie & Auth Contract (Backend)', () => {
  let app;

  beforeEach(() => {
    const prisma = createInMemoryAuthPrisma();
    app = createApp({
      env: prodProxyEnv,
      prisma,
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('issues host-only Secure HttpOnly refresh cookies without Domain= so Vercel proxy binds cookies first-party, supports repeated refresh rotations, and rejects revoked/expired tokens', async () => {
    // Register through proxied headers (Vercel -> Render)
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'https://ainetwork.vercel.app')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({
        email: 'proxy-user@ainetwork.ai',
        password: 'StrongPassword123!',
        fullName: 'Proxy Tester',
        company: {
          name: 'Proxy Test Corp',
          industry: 'AI Platforms',
          description: 'Verifies first-party proxy cookies.',
        },
      });

    expect(regRes.status).toBe(201);

    // Login through same-origin Vercel proxy
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://ainetwork.vercel.app')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({
        email: 'proxy-user@ainetwork.ai',
        password: 'StrongPassword123!',
      });

    expect(loginRes.status).toBe(200);
    const setCookies = loginRes.headers['set-cookie'] ?? [];
    const refreshHeader = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
    expect(refreshHeader).toBeTruthy();
    expect(refreshHeader).toMatch(/HttpOnly/i);
    expect(refreshHeader).toMatch(/Secure/i);
    expect(refreshHeader).toMatch(/Path=\/api\/v1\/auth/i);
    // Crucial for Vercel same-origin proxy: MUST NOT hardcode Domain=onrender.com
    expect(refreshHeader).not.toMatch(/Domain=/i);

    let currentCookie = extractRefreshCookiePair(setCookies);
    let currentAccessToken = loginRes.body.data.accessToken;
    expect(currentCookie).toBeTruthy();

    // Simulate 3 repeated browser reloads rotating the first-party cookie via /api/v1/auth/refresh
    for (let i = 0; i < 3; i += 1) {
      const previousCookie = currentCookie;
      const refreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://ainetwork.vercel.app')
        .set('X-Forwarded-Proto', 'https')
        .set('X-Forwarded-For', '203.0.113.10')
        .set('Cookie', currentCookie)
        .send({});

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.data.accessToken).toBeTruthy();
      currentAccessToken = refreshRes.body.data.accessToken;

      const nextCookie = extractRefreshCookiePair(refreshRes.headers['set-cookie']);
      expect(nextCookie).toBeTruthy();
      expect(nextCookie).not.toBe(previousCookie);
      currentCookie = nextCookie;

      // Protected /me request succeeds (also when proxy omits Origin on same-origin GET)
      const meRes = await request(app)
        .get('/api/v1/auth/me')
        .set('X-Forwarded-Proto', 'https')
        .set('Authorization', `Bearer ${currentAccessToken}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.user.email).toBe('proxy-user@ainetwork.ai');
    }

    // Expired access token is rejected with 401
    const expiredToken = jwt.sign(
      { sub: loginRes.body.data.user.id, email: 'proxy-user@ainetwork.ai', type: 'access' },
      prodProxyEnv.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Origin', 'https://ainetwork.vercel.app')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    // Logout through proxy invalidates session and clears cookie
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://ainetwork.vercel.app')
      .set('Authorization', `Bearer ${currentAccessToken}`)
      .set('Cookie', currentCookie)
      .send({});
    expect(logoutRes.status).toBe(200);

    // Replaying revoked refresh cookie is rejected with 401
    const replayRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://ainetwork.vercel.app')
      .set('Cookie', currentCookie)
      .send({});
    expect(replayRes.status).toBe(401);
  });

  it('forwards standardized validation & unauthorized error envelopes through the proxy', async () => {
    const unauth = await request(app)
      .get('/api/v1/auth/me')
      .set('Origin', 'https://ainetwork.vercel.app');
    expect(unauth.status).toBe(401);
    expect(unauth.body.success).toBe(false);
    expect(unauth.body.error.code).toBe('UNAUTHORIZED');

    const badLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://ainetwork.vercel.app')
      .send({ email: 'not-an-email', password: '' });
    expect(badLogin.status).toBe(400);
    expect(badLogin.body.success).toBe(false);
    expect(badLogin.body.error.code).toBe('VALIDATION_ERROR');
  });
});
