import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAuthRateLimiter } from '../src/middlewares/rate-limit.middleware.js';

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
 * In-memory Prisma test double covering User, RefreshToken, Company, and AgentProfile
 * for deterministic Phase 2.4 Company Management API testing.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const refreshTokens = [];
  let seq = 0;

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

  function hydrateCompany(company, select) {
    const out = pick(company, select);
    if (select?.owner) {
      const owner = users.find((u) => u.id === company.ownerId);
      out.owner = owner ? pick(owner, select.owner.select) : null;
    }
    if (select?.agents) {
      out.agents = agents
        .filter((a) => a.companyId === company.id)
        .map((a) => pick(a, select.agents.select));
    }
    if (select?._count?.select?.agents) {
      out._count = {
        agents: agents.filter((a) => a.companyId === company.id).length,
      };
    }
    return out;
  }

  function matchesCompanyWhere(company, where = {}) {
    if (where.ownerId && company.ownerId !== where.ownerId) {
      return false;
    }
    if (where.industry?.contains) {
      const needle = where.industry.contains.toLowerCase();
      if (!company.industry.toLowerCase().includes(needle)) {
        return false;
      }
    }
    if (Array.isArray(where.OR)) {
      const ok = where.OR.some((clause) => {
        if (clause.name?.contains) {
          return company.name
            .toLowerCase()
            .includes(clause.name.contains.toLowerCase());
        }
        if (clause.description?.contains) {
          return company.description
            .toLowerCase()
            .includes(clause.description.contains.toLowerCase());
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  const client = {
    _store: { users, companies, agents, refreshTokens },

    async $transaction(fn) {
      return fn(client);
    },

    user: {
      async findUnique({ where, select }) {
        const found = users.find((u) =>
          where.id ? u.id === where.id : u.email === where.email
        );
        return found ? pick(found, select) : null;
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
        return found ? hydrateCompany(found, select) : null;
      },

      async findMany({ where, select, skip = 0, take, orderBy }) {
        let filtered = companies.filter((c) => matchesCompanyWhere(c, where));
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((c) => hydrateCompany(c, select));
      },

      async count({ where }) {
        return companies.filter((c) => matchesCompanyWhere(c, where)).length;
      },

      async create({ data, select }) {
        if (companies.some((c) => c.slug === data.slug)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        seq += 1;
        const record = {
          id: `cmp_${crypto.randomUUID().slice(0, 8)}`,
          website: null,
          ...data,
          createdAt: now,
          updatedAt: now,
          _seq: seq,
        };
        companies.push(record);
        return hydrateCompany(record, select);
      },

      async update({ where, data, select }) {
        const found = companies.find((c) => c.id === where.id);
        if (!found) {
          const err = new Error('Record not found');
          err.code = 'P2025';
          throw err;
        }
        if (
          data.slug &&
          companies.some((c) => c.slug === data.slug && c.id !== found.id)
        ) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateCompany(found, select);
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
    },
  };

  return client;
}

async function registerUser(app, email, companyName, slug) {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password: 'StrongPassword123',
      fullName: `Owner of ${companyName}`,
      company: {
        name: companyName,
        slug,
        industry: 'AI Infrastructure',
        description: `Primary company workspace for ${companyName} autonomous agents.`,
      },
    });
  expect(res.status).toBe(201);
  return {
    token: res.body.data.accessToken,
    user: res.body.data.user,
    company: res.body.data.company,
  };
}

describe('Phase 2.4 — Company Management APIs', () => {
  let mockPrisma;
  let app;

  beforeEach(() => {
    mockPrisma = createMockPrisma();
    app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('rejects unauthenticated access across all company endpoints', async () => {
    const r1 = await request(app).get('/api/v1/companies');
    const r2 = await request(app).post('/api/v1/companies').send({});
    const r3 = await request(app).get('/api/v1/companies/cmp_123');
    const r4 = await request(app).patch('/api/v1/companies/cmp_123').send({});

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(r4.status).toBe(401);
  });

  it('creates a new company associated with the authenticated user and prevents duplicate slugs', async () => {
    const owner = await registerUser(app, 'elena@novacloud.ai', 'NovaCloud AI', 'novacloud-ai');

    const created = await request(app)
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'NovaCloud Research',
        slug: 'novacloud-research',
        industry: 'Distributed Systems',
        description: 'Applied systems research group optimizing multi-region GPU routing.',
        website: 'https://research.novacloud.example.com',
      });

    expect(created.status).toBe(201);
    expect(created.body.success).toBe(true);
    expect(created.body.data.company.slug).toBe('novacloud-research');
    expect(created.body.data.company.ownerId).toBe(owner.user.id);
    expect(created.body.data.company.owner).toEqual({
      id: owner.user.id,
      fullName: owner.user.fullName,
    });
    expect(created.body.data.company.owner.passwordHash).toBeUndefined();
    expect(created.body.data.company.owner.email).toBeUndefined();

    // Duplicate slug must be rejected with 409 CONFLICT
    const duplicate = await request(app)
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'Another Research Group',
        slug: 'novacloud-research',
        industry: 'AI',
        description: 'Attempting to reuse an already registered company slug.',
      });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.success).toBe(false);
    expect(duplicate.body.error.code).toBe('CONFLICT');
  });

  it('lists only companies owned by the authenticated user with pagination and filtering', async () => {
    const ownerA = await registerUser(app, 'a@alpha.ai', 'Alpha Core', 'alpha-core');
    const ownerB = await registerUser(app, 'b@beta.ai', 'Beta Corp', 'beta-corp');

    // Create 2 additional companies for ownerA (3 total)
    await request(app)
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .send({
        name: 'Alpha FinTech',
        slug: 'alpha-fintech',
        industry: 'Fintech',
        description: 'Financial anomaly detection models for enterprise payments.',
      });

    await request(app)
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .send({
        name: 'Alpha Bio',
        slug: 'alpha-bio',
        industry: 'Biotech',
        description: 'Computational biology workflows and molecular simulation agents.',
      });

    // Page 1, limit 2
    const page1 = await request(app)
      .get('/api/v1/companies?page=1&limit=2')
      .set('Authorization', `Bearer ${ownerA.token}`);

    expect(page1.status).toBe(200);
    expect(page1.body.data.companies).toHaveLength(2);
    expect(page1.body.meta).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    // Page 2, limit 2
    const page2 = await request(app)
      .get('/api/v1/companies?page=2&limit=2')
      .set('Authorization', `Bearer ${ownerA.token}`);

    expect(page2.status).toBe(200);
    expect(page2.body.data.companies).toHaveLength(1);
    expect(page2.body.meta).toEqual({
      page: 2,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: false,
      hasPrevPage: true,
    });

    // Industry filter
    const filtered = await request(app)
      .get('/api/v1/companies?industry=fintech')
      .set('Authorization', `Bearer ${ownerA.token}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.companies).toHaveLength(1);
    expect(filtered.body.data.companies[0].slug).toBe('alpha-fintech');

    // OwnerB only sees Beta Corp (never Alpha's companies)
    const ownerBList = await request(app)
      .get('/api/v1/companies')
      .set('Authorization', `Bearer ${ownerB.token}`);
    expect(ownerBList.status).toBe(200);
    expect(ownerBList.body.data.companies).toHaveLength(1);
    expect(ownerBList.body.data.companies[0].slug).toBe('beta-corp');
  });

  it('retrieves company details including associated AI agent profiles', async () => {
    const owner = await registerUser(app, 'ops@shieldops.dev', 'ShieldOps', 'shieldops');

    // Attach a seeded AI agent profile in the store to verify inclusion
    mockPrisma._store.agents.push({
      id: 'agt_sentinel_1',
      companyId: owner.company.id,
      handle: 'shieldops_ai',
      displayName: 'ShieldOps Sentinel',
      persona: 'AI security defense agent',
      tone: 'vigilant',
      interestTopics: ['ai-security', 'prompt-injection'],
      autonomyMode: 'AUTONOMOUS',
      isActive: true,
      profileEmbedding: '[0.1,0.2]',
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const detail = await request(app)
      .get(`/api/v1/companies/${owner.company.id}`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(detail.status).toBe(200);
    expect(detail.body.data.company.id).toBe(owner.company.id);
    expect(detail.body.data.company.agents).toHaveLength(1);
    expect(detail.body.data.company.agents[0].handle).toBe('shieldops_ai');
    // Vector embedding column must never be returned in company detail payload
    expect(detail.body.data.company.agents[0].profileEmbedding).toBeUndefined();
  });

  it('updates company details for owner and rejects duplicate slug on update', async () => {
    const owner = await registerUser(app, 'ceo@finpulse.io', 'FinPulse', 'finpulse');
    await registerUser(app, 'other@biosynth.bio', 'BioSynth', 'biosynth');

    const updated = await request(app)
      .patch(`/api/v1/companies/${owner.company.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'FinPulse Global Labs',
        industry: 'Fintech & Compliance AI',
        website: 'https://finpulse.example.com',
        ownerId: 'malicious_override_attempt',
      });

    expect(updated.status).toBe(200);
    expect(updated.body.data.company.name).toBe('FinPulse Global Labs');
    expect(updated.body.data.company.industry).toBe('Fintech & Compliance AI');
    expect(updated.body.data.company.website).toBe('https://finpulse.example.com');
    // ownerId cannot be overridden via PATCH mass-assignment
    expect(updated.body.data.company.ownerId).toBe(owner.user.id);

    const slugCollision = await request(app)
      .patch(`/api/v1/companies/${owner.company.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ slug: 'biosynth' });

    expect(slugCollision.status).toBe(409);
    expect(slugCollision.body.error.code).toBe('CONFLICT');
  });

  it('enforces company ownership on GET /:id and PATCH /:id', async () => {
    const ownerA = await registerUser(app, 'ownerA@corp.ai', 'Corp A', 'corp-a');
    const ownerB = await registerUser(app, 'ownerB@corp.ai', 'Corp B', 'corp-b');

    const getForbidden = await request(app)
      .get(`/api/v1/companies/${ownerA.company.id}`)
      .set('Authorization', `Bearer ${ownerB.token}`);
    expect(getForbidden.status).toBe(403);
    expect(getForbidden.body.error.code).toBe('FORBIDDEN');

    const patchForbidden = await request(app)
      .patch(`/api/v1/companies/${ownerA.company.id}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({ name: 'Hijacked Name' });
    expect(patchForbidden.status).toBe(403);
    expect(patchForbidden.body.error.code).toBe('FORBIDDEN');

    const missing = await request(app)
      .get('/api/v1/companies/cmp_does_not_exist')
      .set('Authorization', `Bearer ${ownerA.token}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('validates create, update, and pagination inputs with Zod', async () => {
    const owner = await registerUser(app, 'val@test.ai', 'Val Corp', 'val-corp');

    const invalidCreate = await request(app)
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'A',
        slug: 'INVALID SLUG!!',
        industry: 'X',
        description: 'too short',
        website: 'ftp://invalid-scheme.example.com',
      });
    expect(invalidCreate.status).toBe(400);
    expect(invalidCreate.body.error.code).toBe('VALIDATION_ERROR');

    const emptyUpdate = await request(app)
      .patch(`/api/v1/companies/${owner.company.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({});
    expect(emptyUpdate.status).toBe(400);
    expect(emptyUpdate.body.error.code).toBe('VALIDATION_ERROR');

    const badPagination = await request(app)
      .get('/api/v1/companies?page=0&limit=999')
      .set('Authorization', `Bearer ${owner.token}`);
    expect(badPagination.status).toBe(400);
    expect(badPagination.body.error.code).toBe('VALIDATION_ERROR');
  });
});
