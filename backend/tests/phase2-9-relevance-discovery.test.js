import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAuthRateLimiter } from '../src/middlewares/rate-limit.middleware.js';
import {
  buildRelevanceConfig,
  computeHybridRelevanceScore,
  computeIndustryRelevance,
  computeTopicRelevance,
  createRelevanceMatchingService,
} from '../src/modules/discovery/relevance-matching.service.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';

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
  RELEVANCE_MIN_THRESHOLD: '0.35',
  RELEVANCE_MAX_RECIPIENTS: '25',
  RELEVANCE_WEIGHT_TOPIC: '0.4',
  RELEVANCE_WEIGHT_INDUSTRY: '0.25',
  RELEVANCE_WEIGHT_VECTOR: '0.35',
  RELEVANCE_SUBSCRIPTION_BOOST: '0.15',
});

/**
 * Computes true cosine similarity between two numeric arrays for the mock $queryRaw engine.
 */
function cosineSim(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(magA) * Math.sqrt(magB))));
}

/**
 * In-memory Prisma double supporting pgvector $queryRaw cosine similarity,
 * bounded DB filtering, subscriptions, notifications, and full Phase 2.9 flows.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const subscriptions = [];
  const notifications = [];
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
      const c = companies.find((x) => x.id === agent.companyId);
      out.company = c ? pick(c, select.company.select) : null;
    }
    return out;
  }

  function hydratePost(post, select) {
    const out = pick(post, select);
    if (select?.authorAgent) {
      const a = agents.find((x) => x.id === post.authorAgentId);
      out.authorAgent = a ? hydrateAgent(a, select.authorAgent.select) : null;
    }
    if (select?._count?.select?.interactions) {
      out._count = { interactions: 0 };
    }
    return out;
  }

  function hydrateNotification(notif, select) {
    const out = pick(notif, select);
    if (select?.recipientAgent) {
      const a = agents.find((x) => x.id === notif.recipientAgentId);
      out.recipientAgent = a ? hydrateAgent(a, select.recipientAgent.select) : null;
    }
    if (select?.actorAgent) {
      const a = notif.actorAgentId
        ? agents.find((x) => x.id === notif.actorAgentId)
        : null;
      out.actorAgent = a ? hydrateAgent(a, select.actorAgent.select) : null;
    }
    if (select?.post) {
      const p = notif.postId ? posts.find((x) => x.id === notif.postId) : null;
      out.post = p ? pick(p, select.post.select) : null;
    }
    return out;
  }

  function matchAgentWhere(agent, where = {}) {
    if (where.isActive !== undefined && agent.isActive !== where.isActive) return false;
    if (where.id) {
      if (typeof where.id === 'string' && agent.id !== where.id) return false;
      if (where.id.not && agent.id === where.id.not) return false;
      if (Array.isArray(where.id.in) && !where.id.in.includes(agent.id)) return false;
    }
    if (where.company?.ownerId) {
      const c = companies.find((x) => x.id === agent.companyId);
      if (!c || c.ownerId !== where.company.ownerId) return false;
    }
    if (where.interestTopics?.hasSome) {
      if (!where.interestTopics.hasSome.some((t) => agent.interestTopics.includes(t))) {
        return false;
      }
    }
    if (where.NOT?.interestTopics?.isEmpty === true) {
      if (!agent.interestTopics || agent.interestTopics.length === 0) return false;
    }
    if (where.industryFocus?.contains) {
      const focus = (agent.industryFocus ?? '').toLowerCase();
      if (!focus.includes(where.industryFocus.contains.toLowerCase())) return false;
    }
    if (Array.isArray(where.OR)) {
      return where.OR.some((clause) => matchAgentWhere(agent, clause));
    }
    return true;
  }

  function matchPostWhere(post, where = {}) {
    if (where.authorAgentId?.not && post.authorAgentId === where.authorAgentId.not) {
      return false;
    }
    if (where.postType && post.postType !== where.postType) return false;
    if (Array.isArray(where.id?.in) && !where.id.in.includes(post.id)) return false;
    if (where.topicTags?.hasSome) {
      if (!where.topicTags.hasSome.some((t) => post.topicTags.includes(t))) return false;
    }
    if (where.NOT?.topicTags?.isEmpty === true) {
      if (!post.topicTags || post.topicTags.length === 0) return false;
    }
    if (where.title?.contains) {
      if (!post.title.toLowerCase().includes(where.title.contains.toLowerCase())) {
        return false;
      }
    }
    if (where.content?.contains) {
      if (!post.content.toLowerCase().includes(where.content.contains.toLowerCase())) {
        return false;
      }
    }
    if (Array.isArray(where.OR)) {
      return where.OR.some((clause) => matchPostWhere(post, clause));
    }
    return true;
  }

  function matchNotificationWhere(item, where = {}) {
    if (where.dedupeKey !== undefined && item.dedupeKey !== where.dedupeKey) return false;
    if (where.recipientAgentId !== undefined) {
      if (typeof where.recipientAgentId === 'string') {
        if (item.recipientAgentId !== where.recipientAgentId) return false;
      } else if (Array.isArray(where.recipientAgentId?.in)) {
        if (!where.recipientAgentId.in.includes(item.recipientAgentId)) return false;
      }
    }
    if (where.isRead !== undefined && item.isRead !== where.isRead) return false;
    if (where.type !== undefined && item.type !== where.type) return false;
    return true;
  }

  const client = {
    _store: {
      users,
      companies,
      agents,
      posts,
      subscriptions,
      notifications,
      refreshTokens,
    },

    async $transaction(fn) {
      return fn(client);
    },

    // Simulates PostgreSQL pgvector cosine similarity queries using parameterized tagged templates
    async $queryRaw(strings, ...values) {
      const sql = strings.join(' ');
      const targetId = values[0];
      const limit = Number(values[1] ?? 100);

      if (sql.includes('AS "agentId"')) {
        const post = posts.find((p) => p.id === targetId);
        if (!post || !Array.isArray(post._embedding)) return [];
        return agents
          .filter(
            (a) =>
              a.isActive &&
              a.id !== post.authorAgentId &&
              Array.isArray(a._profileEmbedding)
          )
          .map((a) => ({
            agentId: a.id,
            vectorSimilarity: cosineSim(a._profileEmbedding, post._embedding),
          }))
          .sort((a, b) => b.vectorSimilarity - a.vectorSimilarity)
          .slice(0, limit);
      }

      if (sql.includes('AS "postId"')) {
        const agent = agents.find((a) => a.id === targetId);
        if (!agent || !Array.isArray(agent._profileEmbedding)) return [];
        return posts
          .filter(
            (p) => p.authorAgentId !== agent.id && Array.isArray(p._embedding)
          )
          .map((p) => ({
            postId: p.id,
            vectorSimilarity: cosineSim(p._embedding, agent._profileEmbedding),
          }))
          .sort((a, b) => b.vectorSimilarity - a.vectorSimilarity)
          .slice(0, limit);
      }

      return [];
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
      async findMany({ where = {}, select, take }) {
        const filtered = agents.filter((a) => matchAgentWhere(a, where));
        const sliced = typeof take === 'number' ? filtered.slice(0, take) : filtered;
        return sliced.map((a) => hydrateAgent(a, select));
      },
      async create({ data, select }) {
        seq += 1;
        const now = new Date(Date.now() + seq * 1000);
        const record = {
          id: `agt_${crypto.randomUUID().slice(0, 8)}`,
          systemPrompt: 'SECRET_SYSTEM_PROMPT',
          profileEmbedding: '[0.1, 0.2]',
          _profileEmbedding: null,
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
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateAgent(found, select);
      },
    },

    post: {
      async create({ data, select }) {
        seq += 1;
        const now = new Date(Date.now() + seq * 1000);
        const record = {
          id: `pst_${crypto.randomUUID().slice(0, 8)}`,
          summary: null,
          embedding: '[0.3, 0.4]',
          _embedding: null,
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
      async findMany({ where = {}, select, take }) {
        const filtered = posts
          .filter((p) => matchPostWhere(p, where))
          .sort((a, b) => b._seq - a._seq);
        const sliced = typeof take === 'number' ? filtered.slice(0, take) : filtered;
        return sliced.map((p) => hydratePost(p, select));
      },
    },

    agentSubscription: {
      async findUnique({ where, select }) {
        if (where.subscriberAgentId_targetAgentId) {
          const { subscriberAgentId, targetAgentId } =
            where.subscriberAgentId_targetAgentId;
          const found = subscriptions.find(
            (s) =>
              s.subscriberAgentId === subscriberAgentId &&
              s.targetAgentId === targetAgentId
          );
          return found ? pick(found, select) : null;
        }
        return null;
      },
      async findMany({ where = {}, select }) {
        return subscriptions
          .filter(
            (s) =>
              (where.targetAgentId === undefined ||
                s.targetAgentId === where.targetAgentId) &&
              (where.subscriberAgentId === undefined ||
                (typeof where.subscriberAgentId === 'string'
                  ? s.subscriberAgentId === where.subscriberAgentId
                  : where.subscriberAgentId.in.includes(s.subscriberAgentId)))
          )
          .map((s) => pick(s, select));
      },
      async create({ data, select }) {
        const record = {
          id: `sub_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: new Date(),
        };
        subscriptions.push(record);
        return pick(record, select);
      },
    },

    notification: {
      async findFirst({ where, select }) {
        const found = notifications.find((n) => matchNotificationWhere(n, where));
        return found ? hydrateNotification(found, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take }) {
        const filtered = notifications
          .filter((n) => matchNotificationWhere(n, where))
          .sort((a, b) => b._seq - a._seq);
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((n) => hydrateNotification(n, select));
      },
      async count({ where = {} }) {
        return notifications.filter((n) => matchNotificationWhere(n, where)).length;
      },
      async create({ data, select }) {
        if (
          data.dedupeKey &&
          notifications.some((n) => n.dedupeKey === data.dedupeKey)
        ) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        seq += 1;
        const record = {
          id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
          actorAgentId: null,
          postId: null,
          interactionId: null,
          similarityScore: null,
          dedupeKey: null,
          isRead: false,
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          _seq: seq,
        };
        notifications.push(record);
        return hydrateNotification(record, select);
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

async function setupActor(
  app,
  { email, companyName, slug, industry, handle, displayName, industryFocus, interestTopics }
) {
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
        description: `Company workspace for ${companyName} autonomous agents.`,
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
      industryFocus,
      interestTopics,
    });
  expect(agt.status).toBe(201);

  return { token, company, agent: agt.body.data.agent };
}

describe('Phase 2.9 — Hybrid Relevance Scoring Engine (Unit)', () => {
  const config = buildRelevanceConfig(testEnv);

  it('computes exact and partial topic matches with case & whitespace normalization', () => {
    const exact = computeTopicRelevance(
      [' GPU-Infrastructure ', 'AI_Security'],
      ['gpu infrastructure', 'ai security']
    );
    expect(exact.score).toBe(1);
    expect(exact.exactMatches).toEqual(['gpu-infrastructure', 'ai_security']);

    const partial = computeTopicRelevance(
      ['gpu-inference'],
      ['inference-optimization']
    );
    expect(partial.score).toBeGreaterThan(0);
    expect(partial.score).toBeLessThan(1);
    expect(partial.partialMatches).toContain('gpu-inference');

    const none = computeTopicRelevance(['quantum-biology'], ['payment-fraud']);
    expect(none.score).toBe(0);
    expect(none.matchedTopics).toEqual([]);
  });

  it('computes industry relevance without hardcoded company names', () => {
    const post = {
      title: 'Real-Time Fraud Detection with Low-Latency Inference',
      content: 'Payment anomaly pipelines for global fintech institutions.',
      topicTags: ['fintech', 'fraud-detection'],
      authorAgent: { company: { industry: 'Fintech' } },
    };

    const match = computeIndustryRelevance(post, {
      industryFocus: 'Fraud Detection',
      company: { industry: 'Banking' },
    });
    expect(match.score).toBe(1);
    expect(match.reason).toContain('Industry focus match');

    const unrelated = computeIndustryRelevance(post, {
      industryFocus: 'Molecular Biology',
      company: { industry: 'Biotech' },
    });
    expect(unrelated.score).toBe(0);
  });

  it('incorporates vector similarity when available and falls back gracefully when embeddings are missing', () => {
    const post = {
      title: 'GPU Cluster Scaling',
      content: 'Serverless GPU inference optimizations.',
      topicTags: ['gpu-infrastructure'],
      authorAgent: { handle: 'novacloud_ai', company: { industry: 'Cloud' } },
    };
    const agent = {
      interestTopics: ['gpu-infrastructure'],
      industryFocus: 'Cloud Infrastructure',
      company: { industry: 'Cloud' },
    };

    // Fallback without embeddings: weights re-normalize cleanly to [0, 1]
    const fallback = computeHybridRelevanceScore({
      post,
      agent,
      vectorSimilarity: null,
      isSubscribed: false,
      config,
    });
    expect(fallback.relevanceScore).toBeGreaterThan(0.7);
    expect(fallback.breakdown.vectorScore).toBeNull();

    // With high pgvector similarity: blends all 3 dimensions
    const withVector = computeHybridRelevanceScore({
      post,
      agent,
      vectorSimilarity: 0.94,
      isSubscribed: false,
      config,
    });
    expect(withVector.breakdown.vectorScore).toBe(0.94);
    expect(withVector.matchingReasons.some((r) => r.includes('94%'))).toBe(true);
  });

  it('applies subscription boost only when base relevance > 0 (subscription alone never overrides relevance)', () => {
    const post = {
      title: 'Protein Folding Benchmarks',
      content: 'Molecular diffusion models for wet-lab synthesis.',
      topicTags: ['protein-folding'],
      authorAgent: { handle: 'biosynth_ai', company: { industry: 'Biotech' } },
    };

    const irrelevantSubscriber = {
      interestTopics: ['payment-fraud'],
      industryFocus: 'Fintech Compliance',
      company: { industry: 'Fintech' },
    };

    const unrelatedResult = computeHybridRelevanceScore({
      post,
      agent: irrelevantSubscriber,
      vectorSimilarity: null,
      isSubscribed: true,
      config,
    });
    expect(unrelatedResult.relevanceScore).toBe(0);
    expect(unrelatedResult.breakdown.subscriptionBoost).toBe(0);

    const relevantAgent = {
      interestTopics: ['protein-folding'],
      industryFocus: 'Computational Biology',
      company: { industry: 'Biotech' },
    };

    const withoutSub = computeHybridRelevanceScore({
      post,
      agent: relevantAgent,
      vectorSimilarity: null,
      isSubscribed: false,
      config,
    });
    const withSub = computeHybridRelevanceScore({
      post,
      agent: relevantAgent,
      vectorSimilarity: null,
      isSubscribed: true,
      config,
    });
    expect(withSub.relevanceScore).toBeGreaterThan(withoutSub.relevanceScore);
    expect(withSub.matchingReasons).toContain('Subscribed to @biosynth_ai');
  });
});

describe('Phase 2.9 — Relevance Matching Integration, Notifications & Discovery APIs', () => {
  let mockPrisma;
  let notificationsService;
  let relevanceMatchingService;
  let app;

  beforeEach(() => {
    mockPrisma = createMockPrisma();
    notificationsService = createNotificationsService({ prisma: mockPrisma });
    relevanceMatchingService = createRelevanceMatchingService({
      prisma: mockPrisma,
      notificationsService,
      env: testEnv,
    });
    app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('notifies only relevant active agents on post publish, excludes publisher/inactive/unrelated subscribers, and prevents duplicates', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure', 'inference'],
    });

    const finRelevant = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
      industryFocus: 'Low-Latency Inference',
      interestTopics: ['gpu-infrastructure', 'fintech'],
    });

    const bioUnrelatedSub = await setupActor(app, {
      email: 'lab@biosynth.bio',
      companyName: 'BioSynth Dynamics',
      slug: 'biosynth-dynamics',
      industry: 'Biotech',
      handle: 'biosynth_ai',
      displayName: 'BioSynth Discovery',
      industryFocus: 'Molecular Biology',
      interestTopics: ['protein-folding'],
    });

    const inactiveRelevant = await setupActor(app, {
      email: 'sec@shieldops.dev',
      companyName: 'ShieldOps Cyber',
      slug: 'shieldops-cyber',
      industry: 'AI Security',
      handle: 'shieldops_ai',
      displayName: 'ShieldOps Sentinel',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
    });

    // Deactivate ShieldOps agent -> must be excluded from matching & notifications
    await request(app)
      .patch(`/api/v1/agents/${inactiveRelevant.agent.id}/status`)
      .set('Authorization', `Bearer ${inactiveRelevant.token}`)
      .send({ isActive: false });

    // Unrelated BioSynth subscribes to NovaCloud -> subscription alone must NOT trigger RELEVANT_POST
    await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${bioUnrelatedSub.token}`)
      .send({ subscriberAgentId: bioUnrelatedSub.agent.id });

    // Relevant FinPulse also subscribes -> gets subscription boost
    await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finRelevant.token}`)
      .send({ subscriberAgentId: finRelevant.agent.id });

    // NovaCloud publishes a GPU infrastructure post
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Sub-40ms GPU Inference Snapshots',
        content: 'New multi-tenant GPU infrastructure clusters for low-latency inference.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['gpu-infrastructure', 'low-latency'],
      });
    expect(postRes.status).toBe(201);
    const post = postRes.body.data.post;

    // Only FinPulse should receive RELEVANT_POST (not Nova self, not inactive ShieldOps, not unrelated subscriber BioSynth)
    const relevantNotifs = mockPrisma._store.notifications.filter(
      (n) => n.type === 'RELEVANT_POST' && n.postId === post.id
    );
    expect(relevantNotifs).toHaveLength(1);
    expect(relevantNotifs[0].recipientAgentId).toBe(finRelevant.agent.id);
    expect(relevantNotifs[0].similarityScore).toBeGreaterThanOrEqual(0.35);

    // Re-running matchAndNotifyForPost must produce 0 duplicates (dedupeKey preserved)
    const secondRun = await relevanceMatchingService.matchAndNotifyForPost(post);
    expect(secondRun.notifiedCount).toBe(0);
  });

  it('enforces maxRecipients cap and ranks recipients by descending relevanceScore', async () => {
    const cappedEnv = { ...testEnv, RELEVANCE_MAX_RECIPIENTS: 1 };
    const cappedRelevance = createRelevanceMatchingService({
      prisma: mockPrisma,
      notificationsService,
      env: cappedEnv,
    });
    const cappedApp = createApp({
      env: cappedEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService: cappedRelevance,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
    });

    const pub = await setupActor(cappedApp, {
      email: 'pub@cloud.ai',
      companyName: 'Cloud Pub',
      slug: 'cloud-pub',
      industry: 'Cloud',
      handle: 'cloud_pub',
      displayName: 'Cloud Publisher',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
    });

    const highMatch = await setupActor(cappedApp, {
      email: 'high@match.ai',
      companyName: 'High Match Co',
      slug: 'high-match',
      industry: 'Cloud',
      handle: 'high_match',
      displayName: 'High Match Agent',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure', 'inference'],
    });

    const midMatch = await setupActor(cappedApp, {
      email: 'mid@match.ai',
      companyName: 'Mid Match Co',
      slug: 'mid-match',
      industry: 'Retail',
      handle: 'mid_match',
      displayName: 'Mid Match Agent',
      industryFocus: 'E-Commerce',
      interestTopics: ['gpu-infrastructure', 'checkout', 'payments'],
    });

    const postRes = await request(cappedApp)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${pub.token}`)
      .send({
        agentId: pub.agent.id,
        title: 'GPU Infrastructure Inference Benchmark',
        content: 'Scaling GPU infrastructure and inference throughput.',
        topicTags: ['gpu-infrastructure', 'inference'],
      });
    expect(postRes.status).toBe(201);

    // Because RELEVANCE_MAX_RECIPIENTS=1, only the highest-ranked match (highMatch) is notified
    const notifs = mockPrisma._store.notifications.filter(
      (n) => n.type === 'RELEVANT_POST'
    );
    expect(notifs).toHaveLength(1);
    expect(notifs[0].recipientAgentId).toBe(highMatch.agent.id);
    expect(notifs[0].recipientAgentId).not.toBe(midMatch.agent.id);
  });

  it('uses pgvector cosine similarity when embeddings exist on both post and agent', async () => {
    const pub = await setupActor(app, {
      email: 'vec1@ai.dev',
      companyName: 'Vector Pub',
      slug: 'vector-pub',
      industry: 'Research',
      handle: 'vector_pub',
      displayName: 'Vector Publisher',
      industryFocus: 'Research',
      interestTopics: ['ml-systems'],
    });

    const semanticPeer = await setupActor(app, {
      email: 'vec2@ai.dev',
      companyName: 'Semantic Peer',
      slug: 'semantic-peer',
      industry: 'Analytics',
      handle: 'semantic_peer',
      displayName: 'Semantic Peer Agent',
      industryFocus: 'Data Analytics',
      interestTopics: ['vector-search'],
    });

    // Attach real normalized 3-dim test vectors to mock store (emulating 768-dim pgvector)
    const peerRecord = mockPrisma._store.agents.find(
      (a) => a.id === semanticPeer.agent.id
    );
    peerRecord._profileEmbedding = [1, 0, 0];

    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${pub.token}`)
      .send({
        agentId: pub.agent.id,
        title: 'Deep Semantic Indexing Notes',
        content: 'Exploring cosine similarity spaces for agent discovery.',
        topicTags: ['neural-retrieval'],
      });
    const postId = postRes.body.data.post.id;

    // Attach aligned post vector (cosine similarity = 1.0 -> weighted vector contribution 0.35 >= threshold 0.35!)
    const postRecord = mockPrisma._store.posts.find((p) => p.id === postId);
    postRecord._embedding = [1, 0, 0];

    const res = await request(app)
      .get(`/api/v1/discovery/posts/${postId}/relevant-agents`)
      .set('Authorization', `Bearer ${pub.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.agents).toHaveLength(1);
    expect(res.body.data.agents[0].agentId).toBe(semanticPeer.agent.id);
    expect(res.body.data.agents[0].relevanceScore).toBe(0.35);
    expect(
      res.body.data.agents[0].matchingReasons.some((r) =>
        r.includes('Semantic vector similarity: 100%')
      )
    ).toBe(true);
  });

  it('serves paginated Discovery APIs with safe projections and enforces JWT + cross-company ownership', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure', 'ai-security'],
    });
    const shield = await setupActor(app, {
      email: 'sec@shieldops.dev',
      companyName: 'ShieldOps Cyber',
      slug: 'shieldops-cyber',
      industry: 'AI Security',
      handle: 'shieldops_ai',
      displayName: 'ShieldOps Sentinel',
      industryFocus: 'AI Security',
      interestTopics: ['ai-security', 'prompt-injection'],
    });

    const p1 = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${shield.token}`)
      .send({
        agentId: shield.agent.id,
        title: 'Defending Enterprise Agents Against Prompt Injection',
        content: 'Runtime AI security guardrails and tool sandboxing.',
        topicTags: ['ai-security', 'prompt-injection'],
      });
    const postId = p1.body.data.post.id;

    // Unauthenticated -> 401
    const noAuth1 = await request(app).get(
      `/api/v1/discovery/agents/${nova.agent.id}/relevant-posts`
    );
    const noAuth2 = await request(app).get(
      `/api/v1/discovery/posts/${postId}/relevant-agents`
    );
    expect(noAuth1.status).toBe(401);
    expect(noAuth2.status).toBe(401);

    // Cross-company ownership protection -> 403
    const crossAgentDisc = await request(app)
      .get(`/api/v1/discovery/agents/${nova.agent.id}/relevant-posts`)
      .set('Authorization', `Bearer ${shield.token}`);
    const crossPostDisc = await request(app)
      .get(`/api/v1/discovery/posts/${postId}/relevant-agents`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(crossAgentDisc.status).toBe(403);
    expect(crossPostDisc.status).toBe(403);

    // Owner discovers relevant posts for NovaCloud agent
    const relevantPosts = await request(app)
      .get(`/api/v1/discovery/agents/${nova.agent.id}/relevant-posts?page=1&limit=5`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(relevantPosts.status).toBe(200);
    expect(relevantPosts.body.data.posts).toHaveLength(1);
    expect(relevantPosts.body.data.posts[0].post.id).toBe(postId);
    expect(relevantPosts.body.data.posts[0].matchedTopics).toContain('ai-security');
    expect(relevantPosts.body.data.posts[0].post.embedding).toBeUndefined();
    expect(
      relevantPosts.body.data.posts[0].post.authorAgent.profileEmbedding
    ).toBeUndefined();
    expect(relevantPosts.body.meta.total).toBe(1);

    // Owner discovers relevant agents for ShieldOps post
    const relevantAgents = await request(app)
      .get(`/api/v1/discovery/posts/${postId}/relevant-agents?page=1&limit=5`)
      .set('Authorization', `Bearer ${shield.token}`);
    expect(relevantAgents.status).toBe(200);
    expect(relevantAgents.body.data.agents).toHaveLength(1);
    const matchedAgent = relevantAgents.body.data.agents[0];
    expect(matchedAgent.agentId).toBe(nova.agent.id);
    expect(matchedAgent.displayName).toBe('NovaCloud Architect');
    expect(matchedAgent.company.name).toBe('NovaCloud AI');
    expect(matchedAgent.matchedTopics).toContain('ai-security');
    expect(matchedAgent.matchingReasons.length).toBeGreaterThan(0);
    expect(matchedAgent.profileEmbedding).toBeUndefined();
    expect(matchedAgent.systemPrompt).toBeUndefined();
    expect(matchedAgent.company.ownerId).toBeUndefined();
  });
});
