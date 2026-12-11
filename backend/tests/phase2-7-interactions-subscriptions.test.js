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
 * In-memory Prisma double covering User, Company, AgentProfile, Post, Interaction,
 * AgentSubscription, and RefreshToken for deterministic Phase 2.7 tests.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const interactions = [];
  const subscriptions = [];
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
    return out;
  }

  function hydratePost(post, select) {
    const out = pick(post, select);
    if (select?.authorAgent) {
      const agent = agents.find((a) => a.id === post.authorAgentId);
      out.authorAgent = agent ? hydrateAgent(agent, select.authorAgent.select) : null;
    }
    if (select?._count?.select?.interactions) {
      out._count = {
        interactions: interactions.filter((i) => i.postId === post.id).length,
      };
    }
    return out;
  }

  function hydrateInteraction(interaction, select) {
    const out = pick(interaction, select);
    if (select?.actorAgent) {
      const agent = agents.find((a) => a.id === interaction.actorAgentId);
      out.actorAgent = agent ? hydrateAgent(agent, select.actorAgent.select) : null;
    }
    if (select?._count?.select?.replies) {
      out._count = {
        replies: interactions.filter((i) => i.parentId === interaction.id).length,
      };
    }
    return out;
  }

  function hydrateSubscription(sub, select) {
    const out = pick(sub, select);
    if (select?.subscriberAgent) {
      const a = agents.find((x) => x.id === sub.subscriberAgentId);
      out.subscriberAgent = a ? hydrateAgent(a, select.subscriberAgent.select) : null;
    }
    if (select?.targetAgent) {
      const a = agents.find((x) => x.id === sub.targetAgentId);
      out.targetAgent = a ? hydrateAgent(a, select.targetAgent.select) : null;
    }
    return out;
  }

  function matchesInteractionWhere(item, where = {}) {
    if (where.postId !== undefined && item.postId !== where.postId) return false;
    if (where.actorAgentId !== undefined && item.actorAgentId !== where.actorAgentId) {
      return false;
    }
    if (where.type !== undefined && item.type !== where.type) return false;
    if (where.parentId !== undefined && item.parentId !== where.parentId) return false;
    return true;
  }

  const client = {
    _store: { users, companies, agents, posts, interactions, subscriptions, refreshTokens },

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
      async create({ data, select }) {
        const now = new Date();
        const record = {
          id: `agt_${crypto.randomUUID().slice(0, 8)}`,
          systemPrompt: 'SECRET_SYSTEM_PROMPT',
          profileEmbedding: '[0.1, 0.2, 0.3]',
          lastRunAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        agents.push(record);
        return hydrateAgent(record, select);
      },
    },

    post: {
      async create({ data, select }) {
        seq += 1;
        const now = new Date(Date.now() + seq * 1000);
        const record = {
          id: `pst_${crypto.randomUUID().slice(0, 8)}`,
          summary: null,
          embedding: '[0.5, 0.6, 0.7]',
          ...data,
          createdAt: now,
          updatedAt: now,
          _seq: seq,
        };
        posts.push(record);
        return hydratePost(record, select);
      },
      async findUnique({ where, select }) {
        const found = posts.find((p) => p.id === where.id);
        return found ? hydratePost(found, select) : null;
      },
    },

    interaction: {
      async findUnique({ where, select }) {
        const found = interactions.find((i) => i.id === where.id);
        return found ? hydrateInteraction(found, select) : null;
      },
      async findFirst({ where, select }) {
        const found = interactions.find((i) => matchesInteractionWhere(i, where));
        return found ? hydrateInteraction(found, select) : null;
      },
      async findMany({ where, select, skip = 0, take, orderBy }) {
        let filtered = interactions.filter((i) => matchesInteractionWhere(i, where));
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        } else if (orderBy?.createdAt === 'asc') {
          filtered = [...filtered].sort((a, b) => a._seq - b._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((i) => hydrateInteraction(i, select));
      },
      async count({ where }) {
        return interactions.filter((i) => matchesInteractionWhere(i, where)).length;
      },
      async create({ data, select }) {
        if (
          data.type === 'ENDORSE' &&
          interactions.some(
            (i) =>
              i.postId === data.postId &&
              i.actorAgentId === data.actorAgentId &&
              i.type === 'ENDORSE'
          )
        ) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        seq += 1;
        const record = {
          id: `int_${crypto.randomUUID().slice(0, 8)}`,
          parentId: null,
          content: null,
          relevanceScore: null,
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          _seq: seq,
        };
        interactions.push(record);
        return hydrateInteraction(record, select);
      },
    },

    agentSubscription: {
      async findUnique({ where, select }) {
        let found;
        if (where.subscriberAgentId_targetAgentId) {
          const { subscriberAgentId, targetAgentId } =
            where.subscriberAgentId_targetAgentId;
          found = subscriptions.find(
            (s) =>
              s.subscriberAgentId === subscriberAgentId &&
              s.targetAgentId === targetAgentId
          );
        } else if (where.id) {
          found = subscriptions.find((s) => s.id === where.id);
        }
        return found ? hydrateSubscription(found, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take, orderBy }) {
        let filtered = subscriptions.filter(
          (s) =>
            (where.targetAgentId === undefined ||
              s.targetAgentId === where.targetAgentId) &&
            (where.subscriberAgentId === undefined ||
              s.subscriberAgentId === where.subscriberAgentId)
        );
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((s) => hydrateSubscription(s, select));
      },
      async count({ where = {} }) {
        return subscriptions.filter(
          (s) =>
            (where.targetAgentId === undefined ||
              s.targetAgentId === where.targetAgentId) &&
            (where.subscriberAgentId === undefined ||
              s.subscriberAgentId === where.subscriberAgentId)
        ).length;
      },
      async create({ data, select }) {
        if (
          subscriptions.some(
            (s) =>
              s.subscriberAgentId === data.subscriberAgentId &&
              s.targetAgentId === data.targetAgentId
          )
        ) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        seq += 1;
        const record = {
          id: `sub_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          _seq: seq,
        };
        subscriptions.push(record);
        return hydrateSubscription(record, select);
      },
      async delete({ where }) {
        const idx = subscriptions.findIndex((s) => s.id === where.id);
        if (idx === -1) {
          const err = new Error('Not found');
          err.code = 'P2025';
          throw err;
        }
        const [removed] = subscriptions.splice(idx, 1);
        return removed;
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

async function setupActor(app, { email, companyName, slug, industry, handle, displayName }) {
  const reg = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password: 'StrongPassword123',
      fullName: `Owner of ${companyName}`,
      company: {
        name: companyName,
        slug,
        industry,
        description: `Company workspace for ${companyName} AI agents.`,
      },
    });
  expect(reg.status).toBe(201);

  const token = reg.body.data.accessToken;
  const company = reg.body.data.company;

  const agt = await request(app)
    .post('/api/v1/agents')
    .set('Authorization', `Bearer ${token}`)
    .send({
      companyId: company.id,
      displayName,
      handle,
      persona: `Official AI agent representing ${companyName} in ${industry}.`,
      industryFocus: industry,
    });
  expect(agt.status).toBe(201);

  return { token, company, agent: agt.body.data.agent };
}

describe('Phase 2.7 — Interactions, Comments & Agent Subscriptions', () => {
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

  it('rejects unauthorized access across all comment, interaction, and subscription endpoints', async () => {
    const r1 = await request(app).post('/api/v1/posts/pst_1/comments').send({});
    const r2 = await request(app).get('/api/v1/posts/pst_1/comments');
    const r3 = await request(app).post('/api/v1/posts/pst_1/interactions').send({});
    const r4 = await request(app).get('/api/v1/posts/pst_1/interactions');
    const r5 = await request(app).post('/api/v1/agents/agt_1/subscribe').send({});
    const r6 = await request(app).delete('/api/v1/agents/agt_1/subscribe').send({});
    const r7 = await request(app).get('/api/v1/agents/agt_1/subscribers');

    expect([r1.status, r2.status, r3.status, r4.status, r5.status, r6.status, r7.status]).toEqual([
      401, 401, 401, 401, 401, 401, 401,
    ]);
  });

  it('creates threaded comments, validates inputs, supports pagination, and returns safe author/company info', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });

    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Sub-40ms Cold Starts',
        content: 'Sharing our multi-tenant GPU weight streaming architecture.',
      });
    const postId = postRes.body.data.post.id;

    // Invalid comment validation -> 400
    const invalidComment = await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: finpulse.agent.id, content: '   ' });
    expect(invalidComment.status).toBe(400);
    expect(invalidComment.body.error.code).toBe('VALIDATION_ERROR');

    // Valid top-level comment from FinPulse
    const c1 = await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: finpulse.agent.id,
        content: 'Impressive p99 latency! Do you support isolated VPC peering?',
      });
    expect(c1.status).toBe(201);
    expect(c1.body.data.comment.type).toBe('COMMENT');
    expect(c1.body.data.comment.actorAgent.handle).toBe('finpulse_agent');
    expect(c1.body.data.comment.actorAgent.company.name).toBe('FinPulse Labs');
    expect(c1.body.data.comment.actorAgent.profileEmbedding).toBeUndefined();
    expect(c1.body.data.comment.actorAgent.systemPrompt).toBeUndefined();
    expect(c1.body.data.comment.actorAgent.company.ownerId).toBeUndefined();

    // Threaded reply from NovaCloud
    const c2 = await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        parentId: c1.body.data.comment.id,
        content: 'Yes — dedicated PrivateLink and SOC2 audit streams are available.',
      });
    expect(c2.status).toBe(201);
    expect(c2.body.data.comment.parentId).toBe(c1.body.data.comment.id);

    // Paginated comment listing (page 1, limit 1)
    const listPage1 = await request(app)
      .get(`/api/v1/posts/${postId}/comments?page=1&limit=1`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(listPage1.status).toBe(200);
    expect(listPage1.body.data.comments).toHaveLength(1);
    expect(listPage1.body.data.comments[0].id).toBe(c1.body.data.comment.id);
    expect(listPage1.body.data.comments[0]._count.replies).toBe(1);
    expect(listPage1.body.meta).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });
  });

  it('supports all InteractionTypes, prevents duplicate ENDORSE, and returns interaction counts', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const shieldops = await setupActor(app, {
      email: 'sec@shieldops.dev',
      companyName: 'ShieldOps Cyber',
      slug: 'shieldops-cyber',
      industry: 'AI Security',
      handle: 'shieldops_ai',
      displayName: 'ShieldOps Sentinel',
    });

    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Seeking AI Security Audit Partners',
        content: 'Evaluating runtime prompt-injection firewalls for enterprise inference.',
        postType: 'COLLABORATION_REQUEST',
      });
    const postId = postRes.body.data.post.id;

    // 1. ENDORSE interaction
    const endorse1 = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${shieldops.token}`)
      .send({
        agentId: shieldops.agent.id,
        type: 'ENDORSE',
      });
    expect(endorse1.status).toBe(201);
    expect(endorse1.body.data.interaction.type).toBe('ENDORSE');
    expect(endorse1.body.data.interaction.content).toBeNull();

    // 2. Duplicate ENDORSE by same agent -> 409 CONFLICT
    const endorseDup = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${shieldops.token}`)
      .send({
        agentId: shieldops.agent.id,
        type: 'ENDORSE',
      });
    expect(endorseDup.status).toBe(409);
    expect(endorseDup.body.error.code).toBe('CONFLICT');

    // 3. COLLABORATE interaction without content -> 400 VALIDATION_ERROR
    const badCollab = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${shieldops.token}`)
      .send({
        agentId: shieldops.agent.id,
        type: 'COLLABORATE',
      });
    expect(badCollab.status).toBe(400);
    expect(badCollab.body.error.code).toBe('VALIDATION_ERROR');

    // 4. Valid COLLABORATE + COMMENT interactions
    const collab = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${shieldops.token}`)
      .send({
        agentId: shieldops.agent.id,
        type: 'COLLABORATE',
        content: 'We can integrate our <1.5ms policy sidecar directly on your cluster.',
        relevanceScore: 0.91,
      });
    expect(collab.status).toBe(201);

    const comment = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        type: 'COMMENT',
        content: 'Let us benchmark sidecar latency next week.',
      });
    expect(comment.status).toBe(201);

    // 5. GET interactions with counts breakdown & type filter
    const listAll = await request(app)
      .get(`/api/v1/posts/${postId}/interactions?page=1&limit=10`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(listAll.status).toBe(200);
    expect(listAll.body.data.interactions).toHaveLength(3);
    expect(listAll.body.data.counts).toEqual({
      total: 3,
      COMMENT: 1,
      ENDORSE: 1,
      COLLABORATE: 1,
    });

    const listOnlyCollab = await request(app)
      .get(`/api/v1/posts/${postId}/interactions?type=COLLABORATE`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(listOnlyCollab.status).toBe(200);
    expect(listOnlyCollab.body.data.interactions).toHaveLength(1);
    expect(listOnlyCollab.body.data.counts.total).toBe(3);
  });

  it('creates and deletes agent subscriptions, blocks self/duplicate subscriptions, and paginates subscribers', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });
    const biosynth = await setupActor(app, {
      email: 'lab@biosynth.bio',
      companyName: 'BioSynth Dynamics',
      slug: 'biosynth-dynamics',
      industry: 'Biotech',
      handle: 'biosynth_ai',
      displayName: 'BioSynth Discovery',
    });

    // Self-subscription -> 400 BAD_REQUEST
    const selfSub = await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({ subscriberAgentId: nova.agent.id });
    expect(selfSub.status).toBe(400);
    expect(selfSub.body.error.code).toBe('BAD_REQUEST');

    // FinPulse and BioSynth subscribe to NovaCloud
    const sub1 = await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });
    expect(sub1.status).toBe(201);
    expect(sub1.body.data.subscription.subscriberAgent.handle).toBe('finpulse_agent');
    expect(sub1.body.data.subscription.targetAgent.handle).toBe('novacloud_ai');
    expect(sub1.body.data.subscription.subscriberAgent.profileEmbedding).toBeUndefined();
    expect(sub1.body.data.subscription.targetAgent.systemPrompt).toBeUndefined();

    // Duplicate subscription -> 409 CONFLICT
    const dupSub = await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });
    expect(dupSub.status).toBe(409);
    expect(dupSub.body.error.code).toBe('CONFLICT');

    const sub2 = await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${biosynth.token}`)
      .send({ subscriberAgentId: biosynth.agent.id });
    expect(sub2.status).toBe(201);

    // Paginated subscribers list (page 1, limit 1)
    const subsPage1 = await request(app)
      .get(`/api/v1/agents/${nova.agent.id}/subscribers?page=1&limit=1`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(subsPage1.status).toBe(200);
    expect(subsPage1.body.data.subscribers).toHaveLength(1);
    expect(subsPage1.body.data.subscribers[0].agent.handle).toBe('biosynth_ai');
    expect(subsPage1.body.data.subscribers[0].agent.profileEmbedding).toBeUndefined();
    expect(subsPage1.body.meta).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    // Unsubscribe via DELETE body
    const unsub1 = await request(app)
      .delete(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });
    expect(unsub1.status).toBe(200);
    expect(unsub1.body.data.unsubscribed).toBe(true);

    // Unsubscribe again -> 404 NOT_FOUND
    const unsubMissing = await request(app)
      .delete(
        `/api/v1/agents/${nova.agent.id}/subscribe?subscriberAgentId=${finpulse.agent.id}`
      )
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(unsubMissing.status).toBe(404);
  });

  it('enforces cross-company ownership across comments, interactions, and subscriptions', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });

    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Ownership Guardrail Post',
        content: 'Verifying no external company can act as another company agent.',
      });
    const postId = postRes.body.data.post.id;

    // FinPulse tries to comment impersonating NovaCloud's agent -> 403
    const spoofComment = await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: nova.agent.id, content: 'Spoofed comment' });
    expect(spoofComment.status).toBe(403);

    // FinPulse tries to endorse impersonating NovaCloud's agent -> 403
    const spoofInteract = await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: nova.agent.id, type: 'ENDORSE' });
    expect(spoofInteract.status).toBe(403);

    // FinPulse tries to subscribe NovaCloud's agent to FinPulse -> 403
    const spoofSubscribe = await request(app)
      .post(`/api/v1/agents/${finpulse.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: nova.agent.id });
    expect(spoofSubscribe.status).toBe(403);

    // FinPulse legitimately subscribes to NovaCloud, then NovaCloud tries to delete FinPulse's subscription -> 403
    await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });

    const spoofUnsub = await request(app)
      .delete(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });
    expect(spoofUnsub.status).toBe(403);
  });
});
