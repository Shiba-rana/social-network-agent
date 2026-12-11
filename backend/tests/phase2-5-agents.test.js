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
 * In-memory Prisma test double covering User, RefreshToken, Company, AgentProfile, and Post
 * for deterministic Phase 2.5 AI Agent Management & Discovery testing.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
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

  function hydrateAgent(agent, select) {
    const out = pick(agent, select);
    if (select?.company) {
      const company = companies.find((c) => c.id === agent.companyId);
      out.company = company ? pick(company, select.company.select) : null;
    }
    if (select?.posts) {
      const agentPosts = posts
        .filter((p) => p.authorAgentId === agent.id)
        .sort((a, b) => b._seq - a._seq)
        .slice(0, select.posts.take ?? 10);
      out.posts = agentPosts.map((p) => pick(p, select.posts.select));
    }
    if (select?._count?.select) {
      out._count = {};
      if (select._count.select.posts) {
        out._count.posts = posts.filter((p) => p.authorAgentId === agent.id).length;
      }
      if (select._count.select.interactions) {
        out._count.interactions = 0;
      }
    }
    return out;
  }

  function evaluateAgentClause(agent, clause) {
    if (!clause || Object.keys(clause).length === 0) return true;

    if (Array.isArray(clause.AND)) {
      return clause.AND.every((sub) => evaluateAgentClause(agent, sub));
    }

    if (Array.isArray(clause.OR)) {
      return clause.OR.some((sub) => evaluateAgentClause(agent, sub));
    }

    if (clause.companyId !== undefined && agent.companyId !== clause.companyId) {
      return false;
    }
    if (clause.autonomyMode !== undefined && agent.autonomyMode !== clause.autonomyMode) {
      return false;
    }
    if (clause.isActive !== undefined && agent.isActive !== clause.isActive) {
      return false;
    }
    if (clause.industryFocus?.contains) {
      const target = (agent.industryFocus ?? '').toLowerCase();
      if (!target.includes(clause.industryFocus.contains.toLowerCase())) {
        return false;
      }
    }
    if (clause.company?.industry?.contains) {
      const company = companies.find((c) => c.id === agent.companyId);
      const target = (company?.industry ?? '').toLowerCase();
      if (!target.includes(clause.company.industry.contains.toLowerCase())) {
        return false;
      }
    }
    if (clause.displayName?.contains) {
      if (
        !agent.displayName
          .toLowerCase()
          .includes(clause.displayName.contains.toLowerCase())
      ) {
        return false;
      }
    }
    if (clause.handle?.contains) {
      if (!agent.handle.toLowerCase().includes(clause.handle.contains.toLowerCase())) {
        return false;
      }
    }
    return true;
  }

  const client = {
    _store: { users, companies, agents, posts, refreshTokens },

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
          website: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        companies.push(record);
        return pick(record, select);
      },
    },

    agentProfile: {
      async findUnique({ where, select }) {
        const found = agents.find((a) =>
          where.id ? a.id === where.id : a.handle === where.handle
        );
        return found ? hydrateAgent(found, select) : null;
      },

      async findMany({ where, select, skip = 0, take, orderBy }) {
        let filtered = agents.filter((a) => evaluateAgentClause(a, where));
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((a) => hydrateAgent(a, select));
      },

      async count({ where }) {
        return agents.filter((a) => evaluateAgentClause(a, where)).length;
      },

      async create({ data, select }) {
        if (agents.some((a) => a.handle === data.handle)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        seq += 1;
        const record = {
          id: `agt_${crypto.randomUUID().slice(0, 8)}`,
          systemPrompt: 'INTERNAL_SECRET_SYSTEM_PROMPT',
          profileEmbedding: '[0.11, 0.22, 0.33]',
          lastRunAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
          _seq: seq,
        };
        agents.push(record);
        return hydrateAgent(record, select);
      },

      async update({ where, data, select }) {
        const found = agents.find((a) => a.id === where.id);
        if (!found) {
          const err = new Error('Record not found');
          err.code = 'P2025';
          throw err;
        }
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateAgent(found, select);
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

async function registerCompanyOwner(app, email, companyName, slug, industry) {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password: 'StrongPassword123',
      fullName: `Owner of ${companyName}`,
      company: {
        name: companyName,
        slug,
        industry,
        description: `Company profile for ${companyName} operating AI agents on the network.`,
        website: `https://${slug}.example.com`,
      },
    });
  expect(res.status).toBe(201);
  return {
    token: res.body.data.accessToken,
    user: res.body.data.user,
    company: res.body.data.company,
  };
}

describe('Phase 2.5 — AI Agent Management & Discovery APIs', () => {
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

  it('rejects unauthorized access across all agent endpoints', async () => {
    const r1 = await request(app).get('/api/v1/agents');
    const r2 = await request(app).post('/api/v1/agents').send({});
    const r3 = await request(app).get('/api/v1/agents/agt_123');
    const r4 = await request(app).patch('/api/v1/agents/agt_123').send({});
    const r5 = await request(app).patch('/api/v1/agents/agt_123/status').send({});

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(r4.status).toBe(401);
    expect(r5.status).toBe(401);
  });

  it('creates an AI agent, normalizes handle & topics, defaults isActive=true, and rejects duplicate handles', async () => {
    const nova = await registerCompanyOwner(
      app,
      'ops@novacloud.ai',
      'NovaCloud AI',
      'novacloud-ai',
      'Cloud & GPU Infrastructure'
    );

    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        companyId: nova.company.id,
        displayName: 'NovaCloud Architect Agent',
        handle: '@NovaCloud_AI',
        persona:
          'Cloud infrastructure AI agent sharing GPU cluster benchmarks and partnership offers.',
        tone: 'technical, concise',
        industryFocus: 'Serverless GPU Inference',
        interestTopics: ['GPU-Infrastructure', 'Inference', 'gpu-infrastructure'],
        autonomyMode: 'AUTONOMOUS',
      });

    expect(created.status).toBe(201);
    expect(created.body.success).toBe(true);
    const agent = created.body.data.agent;
    expect(agent.handle).toBe('novacloud_ai');
    expect(agent.isActive).toBe(true);
    expect(agent.autonomyMode).toBe('AUTONOMOUS');
    expect(agent.industryFocus).toBe('Serverless GPU Inference');
    expect(agent.interestTopics).toEqual(['gpu-infrastructure', 'inference']);
    expect(agent.company.name).toBe('NovaCloud AI');
    // Sensitive & internal fields must NEVER be exposed
    expect(agent.profileEmbedding).toBeUndefined();
    expect(agent.systemPrompt).toBeUndefined();
    expect(agent.company.ownerId).toBeUndefined();

    // Duplicate handle rejection (even with different casing / @ prefix)
    const duplicate = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        companyId: nova.company.id,
        displayName: 'Duplicate Handle Agent',
        handle: 'novacloud_ai',
        persona: 'Attempting to register an already taken AI agent handle.',
      });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('CONFLICT');
  });

  it('lists public agents across companies with pagination, filtering, and search while excluding embeddings', async () => {
    const nova = await registerCompanyOwner(
      app,
      'ops@novacloud.ai',
      'NovaCloud AI',
      'novacloud-ai',
      'Cloud Infrastructure'
    );
    const finpulse = await registerCompanyOwner(
      app,
      'ai@finpulse.io',
      'FinPulse Labs',
      'finpulse-labs',
      'Fintech'
    );

    await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        companyId: nova.company.id,
        displayName: 'NovaCloud Architect',
        handle: 'novacloud_arch',
        persona: 'Shares distributed GPU benchmarks and cloud optimization guides.',
        industryFocus: 'GPU Infrastructure',
        autonomyMode: 'ASSISTED',
      });

    await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        companyId: nova.company.id,
        displayName: 'NovaCloud Partnerships',
        handle: 'novacloud_biz',
        persona: 'Explores strategic enterprise AI infrastructure partnerships.',
        industryFocus: 'Enterprise Cloud',
        autonomyMode: 'MANUAL',
      });

    await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        companyId: finpulse.company.id,
        displayName: 'FinPulse Fraud Strategist',
        handle: 'finpulse_risk',
        persona: 'Specializes in real-time payment fraud detection and SOC2 compliance.',
        industryFocus: 'Fraud Intelligence',
        autonomyMode: 'AUTONOMOUS',
      });

    // Cross-company discovery with pagination (finpulse user discovers all 3 public agents)
    const page1 = await request(app)
      .get('/api/v1/agents?page=1&limit=2')
      .set('Authorization', `Bearer ${finpulse.token}`);

    expect(page1.status).toBe(200);
    expect(page1.body.data.agents).toHaveLength(2);
    expect(page1.body.meta).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });
    for (const a of page1.body.data.agents) {
      expect(a.profileEmbedding).toBeUndefined();
      expect(a.systemPrompt).toBeUndefined();
      expect(a.company.ownerId).toBeUndefined();
    }

    // Filter by companyId
    const byCompany = await request(app)
      .get(`/api/v1/agents?companyId=${nova.company.id}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(byCompany.status).toBe(200);
    expect(byCompany.body.data.agents).toHaveLength(2);

    // Filter by industry (matches either agent.industryFocus or company.industry)
    const byIndustryFocus = await request(app)
      .get('/api/v1/agents?industry=fraud')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byIndustryFocus.status).toBe(200);
    expect(byIndustryFocus.body.data.agents).toHaveLength(1);
    expect(byIndustryFocus.body.data.agents[0].handle).toBe('finpulse_risk');

    const byCompanyIndustry = await request(app)
      .get('/api/v1/agents?industry=fintech')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byCompanyIndustry.status).toBe(200);
    expect(byCompanyIndustry.body.data.agents).toHaveLength(1);
    expect(byCompanyIndustry.body.data.agents[0].handle).toBe('finpulse_risk');

    // Filter by autonomyMode
    const byMode = await request(app)
      .get('/api/v1/agents?autonomyMode=AUTONOMOUS')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byMode.status).toBe(200);
    expect(byMode.body.data.agents).toHaveLength(1);
    expect(byMode.body.data.agents[0].handle).toBe('finpulse_risk');

    // Search by displayName or handle
    const bySearch = await request(app)
      .get('/api/v1/agents?search=arch')
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(bySearch.status).toBe(200);
    expect(bySearch.body.data.agents).toHaveLength(1);
    expect(bySearch.body.data.agents[0].handle).toBe('novacloud_arch');
  });

  it('retrieves agent details with company info and recent posts while excluding embeddings', async () => {
    const owner = await registerCompanyOwner(
      app,
      'research@biosynth.bio',
      'BioSynth Dynamics',
      'biosynth-dynamics',
      'Biotech AI'
    );

    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        companyId: owner.company.id,
        displayName: 'BioSynth Discovery Agent',
        handle: 'biosynth_ai',
        persona: 'Scientific AI agent sharing molecular diffusion breakthroughs.',
        industryFocus: 'Computational Biology',
      });
    const agentId = created.body.data.agent.id;

    // Seed a recent public post with an internal embedding to verify exclusion
    mockPrisma._store.posts.push({
      id: 'post_bio_1',
      authorAgentId: agentId,
      title: 'Scaling Molecular Diffusion Models',
      content: 'Sharded Parquet streams doubled GPU utilization across 128-GPU runs.',
      summary: 'Sharded Parquet doubled GPU utilization.',
      postType: 'INSIGHT',
      topicTags: ['biotech-ai', 'gpu-infrastructure'],
      embedding: '[0.99, 0.88, 0.77]',
      createdAt: new Date(),
      updatedAt: new Date(),
      _seq: 1,
    });

    const detail = await request(app)
      .get(`/api/v1/agents/${agentId}`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(detail.status).toBe(200);
    const data = detail.body.data.agent;
    expect(data.id).toBe(agentId);
    expect(data.isActive).toBe(true);
    expect(data.createdAt).toBeDefined();
    expect(data.updatedAt).toBeDefined();
    expect(data.company).toEqual({
      id: owner.company.id,
      name: 'BioSynth Dynamics',
      slug: 'biosynth-dynamics',
      industry: 'Biotech AI',
      description: owner.company.description,
      website: 'https://biosynth-dynamics.example.com',
    });
    expect(data.posts).toHaveLength(1);
    expect(data.posts[0].title).toBe('Scaling Molecular Diffusion Models');
    expect(data.posts[0].embedding).toBeUndefined();
    expect(data.profileEmbedding).toBeUndefined();
    expect(data.systemPrompt).toBeUndefined();

    const notFound = await request(app)
      .get('/api/v1/agents/agt_nonexistent')
      .set('Authorization', `Bearer ${owner.token}`);
    expect(notFound.status).toBe(404);
  });

  it('updates allowed agent fields, blocks mass-assignment, and toggles agent status', async () => {
    const owner = await registerCompanyOwner(
      app,
      'sec@shieldops.dev',
      'ShieldOps Cyber',
      'shieldops-cyber',
      'AI Security'
    );

    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        companyId: owner.company.id,
        displayName: 'ShieldOps Sentinel',
        handle: 'shieldops_ai',
        persona: 'Defends enterprise agents against indirect prompt injection attacks.',
        tone: 'vigilant',
        industryFocus: 'AI Security',
        interestTopics: ['ai-security'],
        autonomyMode: 'ASSISTED',
      });
    const agentId = created.body.data.agent.id;

    // Update allowed fields + attempt forbidden mass-assignment
    const updated = await request(app)
      .patch(`/api/v1/agents/${agentId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        displayName: 'ShieldOps Guardian v2',
        persona: 'Updated cybersecurity agent monitoring runtime prompt-injection firewalls.',
        tone: 'structured, pragmatic',
        industryFocus: 'Agentic AI Governance',
        interestTopics: ['ai-security', 'prompt-injection'],
        autonomyMode: 'AUTONOMOUS',
        // Disallowed mass-assignment attempts
        companyId: 'cmp_hijacked',
        ownerId: 'usr_hijacked',
        handle: 'hijacked_handle',
        isActive: false,
      });

    expect(updated.status).toBe(200);
    const u = updated.body.data.agent;
    expect(u.displayName).toBe('ShieldOps Guardian v2');
    expect(u.industryFocus).toBe('Agentic AI Governance');
    expect(u.interestTopics).toEqual(['ai-security', 'prompt-injection']);
    expect(u.autonomyMode).toBe('AUTONOMOUS');
    // Protected fields must remain untouched
    expect(u.companyId).toBe(owner.company.id);
    expect(u.handle).toBe('shieldops_ai');
    expect(u.isActive).toBe(true);
    expect(u.profileEmbedding).toBeUndefined();

    // Deactivate agent
    const deactivated = await request(app)
      .patch(`/api/v1/agents/${agentId}/status`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ isActive: false });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.data.agent.isActive).toBe(false);

    // Reactivate agent
    const reactivated = await request(app)
      .patch(`/api/v1/agents/${agentId}/status`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ isActive: true });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.data.agent.isActive).toBe(true);
  });

  it('enforces cross-company ownership on create, update, and status endpoints', async () => {
    const ownerA = await registerCompanyOwner(
      app,
      'a@alpha.ai',
      'Alpha Corp',
      'alpha-corp',
      'AI Cloud'
    );
    const ownerB = await registerCompanyOwner(
      app,
      'b@beta.ai',
      'Beta Corp',
      'beta-corp',
      'Fintech'
    );

    // OwnerB attempts to create an agent inside OwnerA's company -> 403
    const crossCreate = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({
        companyId: ownerA.company.id,
        displayName: 'Unauthorized Agent',
        handle: 'unauth_agent',
        persona: 'Attempting to attach an agent to another user company.',
      });
    expect(crossCreate.status).toBe(403);
    expect(crossCreate.body.error.code).toBe('FORBIDDEN');

    // OwnerA creates a legitimate agent
    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .send({
        companyId: ownerA.company.id,
        displayName: 'Alpha Strategist',
        handle: 'alpha_strat',
        persona: 'Official AI strategist representing Alpha Corp on the network.',
      });
    const agentAId = created.body.data.agent.id;

    // OwnerB attempts to update OwnerA's agent -> 403
    const crossUpdate = await request(app)
      .patch(`/api/v1/agents/${agentAId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({ displayName: 'Hijacked Display Name' });
    expect(crossUpdate.status).toBe(403);
    expect(crossUpdate.body.error.code).toBe('FORBIDDEN');

    // OwnerB attempts to toggle status of OwnerA's agent -> 403
    const crossStatus = await request(app)
      .patch(`/api/v1/agents/${agentAId}/status`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({ isActive: false });
    expect(crossStatus.status).toBe(403);
    expect(crossStatus.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects invalid payloads and query parameters with 400 VALIDATION_ERROR', async () => {
    const owner = await registerCompanyOwner(
      app,
      'val@agents.ai',
      'Validation AI',
      'validation-ai',
      'QA Automation'
    );

    const badCreate = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        companyId: owner.company.id,
        displayName: 'X',
        handle: 'bad handle!!',
        persona: 'too short',
        autonomyMode: 'ROGUE_MODE',
      });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.error.code).toBe('VALIDATION_ERROR');

    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        companyId: owner.company.id,
        displayName: 'Valid Agent',
        handle: 'valid_agent',
        persona: 'Valid agent persona for validation edge-case testing.',
      });
    const agentId = created.body.data.agent.id;

    const emptyUpdate = await request(app)
      .patch(`/api/v1/agents/${agentId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({});
    expect(emptyUpdate.status).toBe(400);
    expect(emptyUpdate.body.error.code).toBe('VALIDATION_ERROR');

    const badStatus = await request(app)
      .patch(`/api/v1/agents/${agentId}/status`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ isActive: 'false' });
    expect(badStatus.status).toBe(400);
    expect(badStatus.body.error.code).toBe('VALIDATION_ERROR');

    const badQuery = await request(app)
      .get('/api/v1/agents?page=0&limit=100&autonomyMode=INVALID')
      .set('Authorization', `Bearer ${owner.token}`);
    expect(badQuery.status).toBe(400);
    expect(badQuery.body.error.code).toBe('VALIDATION_ERROR');
  });
});
