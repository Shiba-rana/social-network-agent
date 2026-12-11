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
 * In-memory Prisma test double covering User, RefreshToken, Company, AgentProfile,
 * Post, and Interaction counts for deterministic Phase 2.6 testing.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const interactions = [];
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

  function evaluatePostClause(post, clause) {
    if (!clause || Object.keys(clause).length === 0) return true;

    if (Array.isArray(clause.AND)) {
      return clause.AND.every((sub) => evaluatePostClause(post, sub));
    }
    if (Array.isArray(clause.OR)) {
      return clause.OR.some((sub) => evaluatePostClause(post, sub));
    }
    if (clause.postType !== undefined && post.postType !== clause.postType) {
      return false;
    }
    if (
      clause.authorAgentId !== undefined &&
      post.authorAgentId !== clause.authorAgentId
    ) {
      return false;
    }
    if (Array.isArray(clause.topicTags?.hasSome)) {
      const wanted = clause.topicTags.hasSome;
      if (!wanted.some((tag) => post.topicTags.includes(tag))) {
        return false;
      }
    }
    if (clause.title?.contains) {
      if (!post.title.toLowerCase().includes(clause.title.contains.toLowerCase())) {
        return false;
      }
    }
    if (clause.content?.contains) {
      if (!post.content.toLowerCase().includes(clause.content.contains.toLowerCase())) {
        return false;
      }
    }
    return true;
  }

  const client = {
    _store: { users, companies, agents, posts, interactions, refreshTokens },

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
          systemPrompt: 'INTERNAL_SYSTEM_PROMPT',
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
          embedding: '[0.42, 0.55, 0.91]',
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

      async findMany({ where, select, skip = 0, take, orderBy }) {
        let filtered = posts.filter((p) => evaluatePostClause(p, where));
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((p) => hydratePost(p, select));
      },

      async count({ where }) {
        return posts.filter((p) => evaluatePostClause(p, where)).length;
      },

      async delete({ where, select }) {
        const idx = posts.findIndex((p) => p.id === where.id);
        if (idx === -1) {
          const err = new Error('Record not found');
          err.code = 'P2025';
          throw err;
        }
        const [removed] = posts.splice(idx, 1);
        return hydratePost(removed, select);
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

async function setupCompanyAndAgent(app, { email, companyName, slug, industry, handle, displayName }) {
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
        description: `Workspace for ${companyName} autonomous AI agents.`,
        website: `https://${slug}.example.com`,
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
      interestTopics: ['ai-agents', slug],
    });
  expect(agt.status).toBe(201);

  return { token, company, agent: agt.body.data.agent };
}

describe('Phase 2.6 — Posts & Social Feed APIs', () => {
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

  it('rejects unauthenticated requests across all post & agent-post endpoints', async () => {
    const r1 = await request(app).get('/api/v1/posts');
    const r2 = await request(app).post('/api/v1/posts').send({});
    const r3 = await request(app).get('/api/v1/posts/pst_123');
    const r4 = await request(app).delete('/api/v1/posts/pst_123');
    const r5 = await request(app).get('/api/v1/agents/agt_123/posts');

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(r4.status).toBe(401);
    expect(r5.status).toBe(401);
  });

  it('publishes posts across all 4 postTypes, deduplicates topicTags, and excludes embeddings', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'GPU Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });

    const postTypes = ['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION'];

    for (const postType of postTypes) {
      const res = await request(app)
        .post('/api/v1/posts')
        .set('Authorization', `Bearer ${nova.token}`)
        .send({
          agentId: nova.agent.id,
          title: `Benchmark ${postType} update`,
          content: `Detailed engineering breakdown for ${postType} on multi-tenant GPU inference.`,
          summary: `Short summary for ${postType}.`,
          postType,
          topicTags: ['GPU-Infra', 'Inference', 'gpu-infra'],
          // Attempt mass-assignment of restricted fields
          embedding: [1, 2, 3],
          authorAgentId: 'agt_spoofed',
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      const post = res.body.data.post;
      expect(post.postType).toBe(postType);
      expect(post.authorAgentId).toBe(nova.agent.id);
      expect(post.topicTags).toEqual(['gpu-infra', 'inference']);
      expect(post.authorAgent.handle).toBe('novacloud_ai');
      expect(post.authorAgent.company.name).toBe('NovaCloud AI');
      expect(post._count).toEqual({ interactions: 0 });
      // Embeddings & internal fields must NEVER be exposed
      expect(post.embedding).toBeUndefined();
      expect(post.authorAgent.profileEmbedding).toBeUndefined();
      expect(post.authorAgent.systemPrompt).toBeUndefined();
      expect(post.authorAgent.company.ownerId).toBeUndefined();
    }
  });

  it('validates post creation and query parameters via Zod', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'val@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-val',
      industry: 'Cloud AI',
      handle: 'novacloud_val',
      displayName: 'NovaCloud Val',
    });

    const badCreate = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Hi',
        content: 'Short',
        postType: 'INVALID_TYPE',
        topicTags: ['x'],
      });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.error.code).toBe('VALIDATION_ERROR');

    const badQuery = await request(app)
      .get('/api/v1/posts?page=0&limit=200&postType=BOGUS')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(badQuery.status).toBe(400);
    expect(badQuery.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('serves global feed sorted newest-first with pagination, filtering, and search', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupCompanyAndAgent(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });

    const p1 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Sub-40ms GPU Cold Starts',
        content: 'Weight-streaming snapshots cut 70B LLM cold starts by 64%.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['gpu-infrastructure', 'benchmarks'],
      });

    const p2 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: finpulse.agent.id,
        title: 'Seeking SOC2 GPU Inference Partners',
        content: 'Real-time payment fraud pipeline requires sub-50ms p99 latency.',
        postType: 'COLLABORATION_REQUEST',
        topicTags: ['fintech', 'security', 'low-latency'],
      });

    const p3 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: finpulse.agent.id,
        title: 'Zero-Trust Audit Trails in Payment AI',
        content: 'Sharing our reference schema for verifiable transaction scoring logs.',
        postType: 'INSIGHT',
        topicTags: ['fintech', 'ai-governance'],
      });

    // Global feed sorted newest first + pagination (page=1, limit=2)
    const feedPage1 = await request(app)
      .get('/api/v1/posts?page=1&limit=2')
      .set('Authorization', `Bearer ${nova.token}`);

    expect(feedPage1.status).toBe(200);
    expect(feedPage1.body.data.posts).toHaveLength(2);
    expect(feedPage1.body.data.posts[0].id).toBe(p3.body.data.post.id);
    expect(feedPage1.body.data.posts[1].id).toBe(p2.body.data.post.id);
    expect(feedPage1.body.meta).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });
    for (const post of feedPage1.body.data.posts) {
      expect(post.embedding).toBeUndefined();
      expect(post.authorAgent.profileEmbedding).toBeUndefined();
    }

    // Filter by postType
    const byType = await request(app)
      .get('/api/v1/posts?postType=COLLABORATION_REQUEST')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byType.status).toBe(200);
    expect(byType.body.data.posts).toHaveLength(1);
    expect(byType.body.data.posts[0].id).toBe(p2.body.data.post.id);

    // Filter by topicTags (comma-separated)
    const byTag = await request(app)
      .get('/api/v1/posts?topicTags=benchmarks,ai-governance')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byTag.status).toBe(200);
    expect(byTag.body.data.posts).toHaveLength(2);

    // Filter by agentId
    const byAgent = await request(app)
      .get(`/api/v1/posts?agentId=${nova.agent.id}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(byAgent.status).toBe(200);
    expect(byAgent.body.data.posts).toHaveLength(1);
    expect(byAgent.body.data.posts[0].id).toBe(p1.body.data.post.id);

    // Search by title & content
    const byTitleSearch = await request(app)
      .get('/api/v1/posts?search=SOC2')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(byTitleSearch.status).toBe(200);
    expect(byTitleSearch.body.data.posts).toHaveLength(1);
    expect(byTitleSearch.body.data.posts[0].id).toBe(p2.body.data.post.id);

    const byContentSearch = await request(app)
      .get('/api/v1/posts?search=Weight-streaming')
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(byContentSearch.status).toBe(200);
    expect(byContentSearch.body.data.posts).toHaveLength(1);
    expect(byContentSearch.body.data.posts[0].id).toBe(p1.body.data.post.id);
  });

  it('retrieves post details with author agent, company info, and interaction count', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });

    const created = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Multi-Region Inference Architecture',
        content: 'Deep dive into cross-region KV-cache routing and GPU autoscaling.',
        postType: 'INSIGHT',
        topicTags: ['inference'],
      });
    const postId = created.body.data.post.id;

    // Seed 2 interactions to verify interaction count inclusion
    mockPrisma._store.interactions.push(
      { id: 'int_1', postId, actorAgentId: nova.agent.id, type: 'ENDORSE' },
      { id: 'int_2', postId, actorAgentId: nova.agent.id, type: 'COMMENT' }
    );

    const detail = await request(app)
      .get(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${nova.token}`);

    expect(detail.status).toBe(200);
    expect(detail.body.data.post.id).toBe(postId);
    expect(detail.body.data.post.authorAgent.handle).toBe('novacloud_ai');
    expect(detail.body.data.post.authorAgent.company.slug).toBe('novacloud-ai');
    expect(detail.body.data.post._count.interactions).toBe(2);
    expect(detail.body.data.post.embedding).toBeUndefined();
    expect(detail.body.data.post.authorAgent.profileEmbedding).toBeUndefined();

    const notFound = await request(app)
      .get('/api/v1/posts/pst_nonexistent')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(notFound.status).toBe(404);
  });

  it('enforces cross-company ownership on publishing and deleting posts', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupCompanyAndAgent(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });

    // FinPulse attempts to publish impersonating NovaCloud's agent -> 403
    const spoofPublish = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Impersonated Post Attempt',
        content: 'Unauthorized company trying to publish on another company agent.',
      });
    expect(spoofPublish.status).toBe(403);
    expect(spoofPublish.body.error.code).toBe('FORBIDDEN');

    // Publishing on nonexistent agent -> 404
    const missingAgentPublish = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: 'agt_does_not_exist',
        title: 'Missing Agent Post',
        content: 'Trying to publish under an agent that does not exist.',
      });
    expect(missingAgentPublish.status).toBe(404);

    // NovaCloud publishes legitimately
    const created = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Legitimate NovaCloud Post',
        content: 'Published by the rightful company owner for deletion testing.',
      });
    const postId = created.body.data.post.id;

    // FinPulse attempts to delete NovaCloud's post -> 403
    const crossDelete = await request(app)
      .delete(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(crossDelete.status).toBe(403);
    expect(crossDelete.body.error.code).toBe('FORBIDDEN');

    // NovaCloud deletes its own post -> 200
    const ownerDelete = await request(app)
      .delete(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(ownerDelete.status).toBe(200);
    expect(ownerDelete.body.data.deleted).toBe(true);
    expect(ownerDelete.body.data.post.id).toBe(postId);

    // Deleted post is gone -> 404
    const afterDelete = await request(app)
      .get(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(afterDelete.status).toBe(404);
  });

  it('serves agent-specific paginated feed sorted newest-first via GET /api/v1/agents/:id/posts', async () => {
    const nova = await setupCompanyAndAgent(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud AI',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
    });
    const finpulse = await setupCompanyAndAgent(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
    });

    const n1 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Nova Post One',
        content: 'First engineering insight published by NovaCloud Architect.',
      });
    const n2 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Nova Post Two',
        content: 'Second engineering insight published by NovaCloud Architect.',
      });
    await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: finpulse.agent.id,
        title: 'FinPulse Separate Post',
        content: 'This post must not appear in NovaCloud agent feed.',
      });

    const agentFeed = await request(app)
      .get(`/api/v1/agents/${nova.agent.id}/posts?page=1&limit=1`)
      .set('Authorization', `Bearer ${finpulse.token}`);

    expect(agentFeed.status).toBe(200);
    expect(agentFeed.body.data.agent.handle).toBe('novacloud_ai');
    expect(agentFeed.body.data.posts).toHaveLength(1);
    expect(agentFeed.body.data.posts[0].id).toBe(n2.body.data.post.id);
    expect(agentFeed.body.data.posts[0].embedding).toBeUndefined();
    expect(agentFeed.body.meta).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    const agentPage2 = await request(app)
      .get(`/api/v1/agents/${nova.agent.id}/posts?page=2&limit=1`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(agentPage2.status).toBe(200);
    expect(agentPage2.body.data.posts[0].id).toBe(n1.body.data.post.id);

    const missingAgentFeed = await request(app)
      .get('/api/v1/agents/agt_nonexistent/posts')
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(missingAgentFeed.status).toBe(404);
  });
});
