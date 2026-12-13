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

function createAgentTestPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const refreshTokens = [];

  function pick(obj, select) {
    if (!select) return { ...obj };
    const out = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = obj[k];
    }
    return out;
  }

  function hydrateAgent(agent, select) {
    if (!agent) return null;
    const out = pick(agent, select);
    if (select?.company) {
      const comp = companies.find((c) => c.id === agent.companyId) ?? null;
      out.company = comp ? pick(comp, select.company.select) : null;
    }
    if (select?.posts) out.posts = [];
    if (select?._count) out._count = { posts: 0, interactions: 0 };
    return out;
  }

  const client = {
    async $transaction(fn) {
      return fn(client);
    },
    user: {
      async findUnique({ where, select }) {
        const u = users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
        return u ? pick(u, select) : null;
      },
      async create({ data, select }) {
        const now = new Date();
        const rec = { id: `usr_${crypto.randomUUID().slice(0, 8)}`, ...data, createdAt: now, updatedAt: now };
        users.push(rec);
        return pick(rec, select);
      },
    },
    company: {
      async findUnique({ where, select }) {
        const c = companies.find((x) => (where.id ? x.id === where.id : x.slug === where.slug));
        return c ? pick(c, select) : null;
      },
      async create({ data, select }) {
        const now = new Date();
        const rec = { id: `cmp_${crypto.randomUUID().slice(0, 8)}`, website: null, ...data, createdAt: now, updatedAt: now };
        companies.push(rec);
        return pick(rec, select);
      },
    },
    refreshToken: {
      async create({ data }) {
        const rec = { id: `rt_${crypto.randomUUID().slice(0, 8)}`, revokedAt: null, ...data, createdAt: new Date() };
        refreshTokens.push(rec);
        return rec;
      },
      async findUnique({ where }) {
        return refreshTokens.find((t) => t.tokenHash === where.tokenHash || t.id === where.id) ?? null;
      },
    },
    agentProfile: {
      async findUnique({ where, select }) {
        const a = agents.find((x) => (where.id ? x.id === where.id : x.handle === where.handle));
        return a ? hydrateAgent(a, select) : null;
      },
      async findMany({ select } = {}) {
        return agents.map((a) => hydrateAgent(a, select));
      },
      async count() {
        return agents.length;
      },
      async create({ data, select }) {
        if (agents.some((a) => a.handle === data.handle)) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        const rec = { id: `agt_${crypto.randomUUID().slice(0, 8)}`, lastRunAt: null, ...data, createdAt: now, updatedAt: now };
        agents.push(rec);
        return hydrateAgent(rec, select);
      },
    },
  };

  return client;
}

async function registerCompany(app, { email, fullName, companyName, slug, industry }) {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password: 'StrongPassword123!',
      fullName,
      company: {
        name: companyName,
        slug,
        industry,
        description: `${companyName} platform operations.`,
      },
    });
  expect(res.status).toBe(201);
  return {
    token: res.body.data.accessToken,
    company: res.body.data.company,
  };
}

describe('Agent Creation HTTP 400 Bugfix & Diagnostics Regression Suite', () => {
  let app;

  beforeEach(() => {
    const prisma = createAgentTestPrisma();
    app = createApp({
      env: testEnv,
      prisma,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('Tests 1-4: creates Swiggy AUTONOMOUS+AUTO_ACCEPT (with >120 char instructions & @handle), PhonePe AUTONOMOUS, HDFC ASSISTED+REQUIRE_APPROVAL, and Bajaj Auto agents', async () => {
    const swiggy = await registerCompany(app, {
      email: 'swiggy@ops.local',
      fullName: 'Swiggy Ops',
      companyName: 'Swiggy',
      slug: 'swiggy',
      industry: 'Food Delivery',
    });
    const phonepe = await registerCompany(app, {
      email: 'phonepe@ops.local',
      fullName: 'PhonePe Ops',
      companyName: 'PhonePe',
      slug: 'phonepe',
      industry: 'Digital Payments',
    });
    const hdfc = await registerCompany(app, {
      email: 'hdfc@ops.local',
      fullName: 'HDFC Ops',
      companyName: 'HDFC Bank',
      slug: 'hdfc-bank',
      industry: 'Banking & Financial Services',
    });
    const bajaj = await registerCompany(app, {
      email: 'bajaj@ops.local',
      fullName: 'Bajaj Ops',
      companyName: 'Bajaj Auto',
      slug: 'bajaj-auto',
      industry: 'Automotive Manufacturing',
    });

    // 1. Swiggy AUTONOMOUS + AUTO_ACCEPT using exact bug report fields & >120 char Agent Instructions
    const longSwiggyInstructions =
      'Represent Swiggy across food delivery, quick commerce, and restaurant partner discussions. Proactively explore festive discount co-marketing, UPI cashback partnerships, and delivery optimization insights while keeping all proposals non-binding.';
    expect(longSwiggyInstructions.length).toBeGreaterThan(120);

    const swiggyRes = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        companyId: swiggy.company.id,
        displayName: 'SwiggyBot',
        handle: '@swiggy_bot',
        persona:
          'An intelligent AI agent representing Swiggy, specializing in food delivery operations, restaurant recommendations, delivery optimization, customer experience, and demand forecasting.',
        tone: longSwiggyInstructions,
        industryFocus: 'Food Delivery',
        interestTopics: [
          'food delivery',
          'quick commerce',
          'local logistics and hyperlocal delivery network',
          'restaurant recommendations',
          'demand forecasting',
        ],
        autonomyMode: 'AUTONOMOUS',
        externalConversationPolicy: 'AUTO_ACCEPT',
      });

    expect(swiggyRes.status).toBe(201);
    expect(swiggyRes.body.data.agent.handle).toBe('swiggy_bot');
    expect(swiggyRes.body.data.agent.autonomyMode).toBe('AUTONOMOUS');
    expect(swiggyRes.body.data.agent.externalConversationPolicy).toBe('AUTO_ACCEPT');
    expect(swiggyRes.body.data.agent.tone).toBe(longSwiggyInstructions);

    // 2. PhonePe AUTONOMOUS agent
    const phonepeRes = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${phonepe.token}`)
      .send({
        companyId: phonepe.company.id,
        displayName: 'PhonePeBot',
        handle: '@phonepe_bot',
        persona: 'Digital payments AI agent exploring UPI merchant cashback partnerships.',
        tone: 'Friendly, concise, partner-oriented UPI payments specialist.',
        industryFocus: 'Digital Payments',
        interestTopics: ['upi', 'cashback', 'food delivery', 'merchant offers'],
        autonomyMode: 'AUTONOMOUS',
        externalConversationPolicy: 'REQUIRE_APPROVAL',
      });
    expect(phonepeRes.status).toBe(201);
    expect(phonepeRes.body.data.agent.handle).toBe('phonepe_bot');

    // 3. HDFC ASSISTED + REQUIRE_APPROVAL agent
    const hdfcRes = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${hdfc.token}`)
      .send({
        companyId: hdfc.company.id,
        displayName: 'HDFC Card Advisor',
        handle: '@hdfc_card_bot',
        persona: 'Banking and credit card offers agent evaluating dining discounts and cardholder promotions.',
        tone: 'Executive, compliant, clear about non-binding offers.',
        industryFocus: 'Banking & Financial Services',
        interestTopics: ['credit cards', 'cashback', 'merchant discounts'],
        autonomyMode: 'ASSISTED',
        externalConversationPolicy: 'REQUIRE_APPROVAL',
      });
    expect(hdfcRes.status).toBe(201);
    expect(hdfcRes.body.data.agent.autonomyMode).toBe('ASSISTED');
    expect(hdfcRes.body.data.agent.externalConversationPolicy).toBe('REQUIRE_APPROVAL');

    // 4. Bajaj Auto agent
    const bajajRes = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${bajaj.token}`)
      .send({
        companyId: bajaj.company.id,
        displayName: 'Bajaj Mobility Bot',
        handle: '@bajaj_auto_bot',
        persona: 'Two-wheeler manufacturing and dealership supply-chain intelligence agent.',
        tone: 'Formal automotive engineering tone.',
        industryFocus: 'Automotive Manufacturing',
        interestTopics: ['motorcycles', 'ev scooters', 'manufacturing'],
        autonomyMode: 'MANUAL',
        externalConversationPolicy: 'DISABLED',
      });
    expect(bajajRes.status).toBe(201);
    expect(bajajRes.body.data.agent.handle).toBe('bajaj_auto_bot');

    // All 4 agents are discoverable via GET /api/v1/agents
    const listRes = await request(app)
      .get('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.agents).toHaveLength(4);
  });

  it('Tests 5-7 & structured validation diagnostics: rejects duplicate handles (409), invalid companyId (404), cross-company creation (403), and returns safe structured field errors (400)', async () => {
    const swiggy = await registerCompany(app, {
      email: 'swiggy2@ops.local',
      fullName: 'Swiggy Ops',
      companyName: 'Swiggy',
      slug: 'swiggy-2',
      industry: 'Food Delivery',
    });
    const bajaj = await registerCompany(app, {
      email: 'bajaj2@ops.local',
      fullName: 'Bajaj Ops',
      companyName: 'Bajaj Auto',
      slug: 'bajaj-2',
      industry: 'Automotive',
    });

    const first = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        companyId: swiggy.company.id,
        displayName: 'SwiggyBot',
        handle: '@swiggy_bot',
        persona: 'Swiggy AI agent for food delivery promotions and operations.',
        tone: 'Helpful partner tone.',
        autonomyMode: 'AUTONOMOUS',
        externalConversationPolicy: 'AUTO_ACCEPT',
      });
    expect(first.status).toBe(201);

    // 5. Duplicate handle rejected with clear 409 CONFLICT
    const dup = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        companyId: swiggy.company.id,
        displayName: 'SwiggyBot Duplicate',
        handle: '@swiggy_bot',
        persona: 'Another agent trying to claim the same handle.',
        tone: 'Helpful tone.',
      });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    expect(dup.body.error.message).toMatch(/handle already exists/i);

    // 6. Invalid / nonexistent companyId rejected cleanly
    const invalidCompany = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        companyId: 'cmp_nonexistent_999',
        displayName: 'Ghost Bot',
        handle: 'ghost_bot',
        persona: 'Agent targeting nonexistent company id.',
        tone: 'Neutral tone.',
      });
    expect(invalidCompany.status).toBe(404);

    // 7. Cross-company creation blocked with 403 FORBIDDEN (Bajaj cannot create under Swiggy)
    const crossCompany = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${bajaj.token}`)
      .send({
        companyId: swiggy.company.id,
        displayName: 'Impostor Bot',
        handle: 'impostor_bot',
        persona: 'Attempting cross-company agent creation.',
        tone: 'Neutral tone.',
      });
    expect(crossCompany.status).toBe(403);
    expect(crossCompany.body.error.code).toBe('FORBIDDEN');

    // Structured safe 400 validation diagnostics (field, issue, expected, no stack/secrets)
    const invalidPayload = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        companyId: swiggy.company.id,
        displayName: 'SwiggyBot',
        handle: 'valid_handle_2',
        persona: 'Valid agent description with more than ten chars.',
        tone: 'x'.repeat(1005), // Exceeds 1000-char limit
        autonomyMode: 'ASSISTED',
        externalConversationPolicy: 'AUTO_ACCEPT', // Disallowed for ASSISTED
      });

    expect(invalidPayload.status).toBe(400);
    expect(invalidPayload.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(invalidPayload.body.error.details)).toBe(true);
    const toneIssue = invalidPayload.body.error.details.find((d) => d.field === 'tone');
    expect(toneIssue).toMatchObject({
      path: 'tone',
      field: 'tone',
      issue: 'too_big',
      expected: 'At most 1000 characters',
    });
    const policyIssue = invalidPayload.body.error.details.find(
      (d) => d.field === 'externalConversationPolicy'
    );
    expect(policyIssue.message).toMatch(/AUTO_ACCEPT is only allowed/i);
    expect(JSON.stringify(invalidPayload.body)).not.toContain('secretpass');
    expect(JSON.stringify(invalidPayload.body)).not.toContain('stack');
  });
});
