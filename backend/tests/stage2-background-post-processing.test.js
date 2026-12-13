import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAuthRateLimiter } from '../src/middlewares/rate-limit.middleware.js';
import { createRelevanceMatchingService } from '../src/modules/discovery/relevance-matching.service.js';
import { createInteractionsService } from '../src/modules/interactions/interactions.service.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';
import { createOrchestrationService } from '../src/modules/orchestration/orchestration.service.js';
import {
  createPostProcessorService,
  isTransientProcessingError,
} from '../src/modules/posts/post-processor.service.js';
import { createPostsService } from '../src/modules/posts/posts.service.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  CORS_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:secretpass@localhost:5432/test_db',
  JWT_SECRET: 's'.repeat(32),
  JWT_REFRESH_SECRET: 't'.repeat(32),
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  GOOGLE_GENERATIVE_AI_API_KEY: '',
  RELEVANCE_MIN_THRESHOLD: '0.35',
  RELEVANCE_MAX_RECIPIENTS: '25',
  POST_PROCESSOR_MAX_CONCURRENCY: '2',
  POST_PROCESSOR_MAX_RETRIES: '2',
  POST_PROCESSOR_RETRY_DELAY_MS: '10',
  POST_PROCESSOR_EMBEDDING_TIMEOUT_MS: '500',
});

function createInMemoryStage2Prisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const interactions = [];
  const notifications = [];
  const subscriptions = [];
  const runLogs = [];
  const refreshTokens = [];
  let transactionCalls = 0;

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
    return out;
  }

  function hydratePost(post, select) {
    if (!post) return null;
    const out = pick(post, select);
    if (select?.authorAgent) {
      const a = agents.find((x) => x.id === post.authorAgentId) ?? null;
      out.authorAgent = a ? hydrateAgent(a, select.authorAgent.select) : null;
    }
    if (select?._count) {
      out._count = {
        interactions: interactions.filter((i) => i.postId === post.id).length,
      };
    }
    return out;
  }

  const client = {
    _store: {
      users,
      companies,
      agents,
      posts,
      interactions,
      notifications,
      subscriptions,
      runLogs,
      refreshTokens,
    },
    getTransactionCount: () => transactionCalls,

    async $transaction(fn) {
      transactionCalls += 1;
      return fn(client);
    },

    async $queryRaw() {
      return [];
    },

    async $executeRaw() {
      return 1;
    },

    user: {
      async findUnique({ where, select }) {
        const found = users.find((u) =>
          where.id ? u.id === where.id : u.email === where.email
        );
        if (!found) return null;
        const out = pick(found, select);
        if (select?.companies) {
          out.companies = companies
            .filter((c) => c.ownerId === found.id)
            .map((c) => {
              const cOut = pick(c, select.companies.select);
              if (select.companies.select?.agents) {
                cOut.agents = agents
                  .filter((a) => a.companyId === c.id)
                  .map((a) => pick(a, select.companies.select.agents.select));
              }
              return cOut;
            });
        }
        return out;
      },
      async create({ data, select }) {
        const now = new Date();
        const record = { id: `usr_${crypto.randomUUID().slice(0, 8)}`, ...data, createdAt: now, updatedAt: now };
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
        const record = { id: `cmp_${crypto.randomUUID().slice(0, 8)}`, ...data, createdAt: now, updatedAt: now };
        companies.push(record);
        return pick(record, select);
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
      async updateMany() {
        return { count: 0 };
      },
    },

    agentProfile: {
      async findUnique({ where, select }) {
        const found = agents.find((a) =>
          where.id ? a.id === where.id : a.handle === where.handle
        );
        return found ? hydrateAgent(found, select) : null;
      },
      async findMany({ where = {}, select, take } = {}) {
        let list = agents.filter((a) => {
          if (where.isActive !== undefined && a.isActive !== where.isActive) return false;
          if (where.autonomyMode !== undefined && a.autonomyMode !== where.autonomyMode) return false;
          if (where.id?.not && a.id === where.id.not) return false;
          if (where.id?.in && !where.id.in.includes(a.id)) return false;
          if (where.id?.notIn && where.id.notIn.includes(a.id)) return false;
          if (where.NOT?.interestTopics?.isEmpty && (!a.interestTopics || a.interestTopics.length === 0)) {
            return false;
          }
          if (where.OR) {
            const matchedOr = where.OR.some((clause) => {
              if (clause.interestTopics?.hasSome) {
                return (a.interestTopics ?? []).some((t) =>
                  clause.interestTopics.hasSome.includes(String(t).toLowerCase())
                );
              }
              if (clause.industryFocus?.contains) {
                return String(a.industryFocus ?? '')
                  .toLowerCase()
                  .includes(clause.industryFocus.contains.toLowerCase());
              }
              if (clause.id?.in) {
                return clause.id.in.includes(a.id);
              }
              return false;
            });
            if (!matchedOr) return false;
          }
          return true;
        });
        if (typeof take === 'number') list = list.slice(0, take);
        return list.map((a) => hydrateAgent(a, select));
      },
      async create({ data, select }) {
        const now = new Date();
        const rec = {
          id: `agt_${crypto.randomUUID().slice(0, 8)}`,
          isActive: true,
          autonomyMode: 'ASSISTED',
          externalConversationPolicy: 'DISABLED',
          lastRunAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        agents.push(rec);
        return hydrateAgent(rec, select);
      },
      async update({ where, data, select }) {
        const found = agents.find((a) => a.id === where.id);
        if (!found) return null;
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateAgent(found, select);
      },
    },

    agentSubscription: {
      async findMany({ where = {} } = {}) {
        return subscriptions.filter(
          (s) =>
            (!where.targetAgentId || s.targetAgentId === where.targetAgentId) &&
            (!where.subscriberAgentId?.in || where.subscriberAgentId.in.includes(s.subscriberAgentId))
        );
      },
    },

    post: {
      async create({ data, select }) {
        const now = new Date();
        const rec = {
          id: `pst_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        posts.push(rec);
        return hydratePost(rec, select);
      },
      async findUnique({ where, select }) {
        const found = posts.find((p) => p.id === where.id);
        return found ? hydratePost(found, select) : null;
      },
      async findMany({ select } = {}) {
        return posts.map((p) => hydratePost(p, select));
      },
      async count() {
        return posts.length;
      },
    },

    interaction: {
      async findFirst({ where = {}, select } = {}) {
        const found = interactions.find(
          (i) =>
            (!where.postId || i.postId === where.postId) &&
            (!where.actorAgentId || i.actorAgentId === where.actorAgentId) &&
            (!where.type || i.type === where.type)
        );
        return found ? pick(found, select) : null;
      },
      async findMany({ where = {} } = {}) {
        return interactions.filter((i) => !where.postId || i.postId === where.postId);
      },
      async count({ where = {} } = {}) {
        return interactions.filter(
          (i) =>
            (!where.postId || i.postId === where.postId) &&
            (!where.type || i.type === where.type)
        ).length;
      },
      async create({ data, select }) {
        const rec = {
          id: `int_${crypto.randomUUID().slice(0, 8)}`,
          parentId: null,
          relevanceScore: null,
          ...data,
          createdAt: new Date(),
        };
        interactions.push(rec);
        const out = pick(rec, select);
        if (select?.actorAgent) {
          const a = agents.find((x) => x.id === rec.actorAgentId);
          out.actorAgent = a ? hydrateAgent(a, select.actorAgent.select) : null;
        }
        return out;
      },
    },

    notification: {
      async findFirst({ where = {}, select } = {}) {
        const found = notifications.find((n) =>
          where.dedupeKey ? n.dedupeKey === where.dedupeKey : false
        );
        return found ? pick(found, select) : null;
      },
      async findMany({ where = {}, select } = {}) {
        const list = notifications.filter((n) => {
          if (where.dedupeKey?.in) return where.dedupeKey.in.includes(n.dedupeKey);
          if (where.postId && n.postId !== where.postId) return false;
          if (where.type && n.type !== where.type) return false;
          return true;
        });
        return list.map((n) => pick(n, select));
      },
      async count({ where = {} } = {}) {
        return notifications.filter(
          (n) =>
            (!where.postId || n.postId === where.postId) &&
            (!where.type || n.type === where.type)
        ).length;
      },
      async create({ data, select }) {
        if (data.dedupeKey && notifications.some((n) => n.dedupeKey === data.dedupeKey)) {
          const err = new Error('Unique constraint failed on dedupeKey');
          err.code = 'P2002';
          throw err;
        }
        const rec = {
          id: `ntf_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: new Date(),
        };
        notifications.push(rec);
        return pick(rec, select);
      },
    },

    agentRunLog: {
      async create({ data, select }) {
        const rec = {
          id: `arl_${crypto.randomUUID().slice(0, 8)}`,
          completedAt: null,
          durationMs: null,
          errorMessage: null,
          finalSummary: null,
          ...data,
          createdAt: new Date(),
        };
        runLogs.push(rec);
        return pick(rec, select);
      },
      async update({ where, data }) {
        const found = runLogs.find((r) => r.id === where.id);
        if (!found) return null;
        Object.assign(found, data);
        return found;
      },
      async findMany({ where = {} } = {}) {
        return runLogs.filter((r) => !where.agentId || r.agentId === where.agentId);
      },
    },
  };

  return client;
}

async function createActor(app, { email, companyName, slug, industry, handle, displayName, industryFocus, interestTopics, autonomyMode = 'AUTONOMOUS', isActive = true }) {
  const reg = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password: 'StrongPassword123!',
      fullName: `${companyName} Admin`,
      company: {
        name: companyName,
        slug,
        industry,
        description: `${companyName} description`,
      },
    });
  expect(reg.status).toBe(201);
  const token = reg.body.data.accessToken;
  const company = reg.body.data.company;

  const ag = await request(app)
    .post('/api/v1/agents')
    .set('Authorization', `Bearer ${token}`)
    .send({
      companyId: company.id,
      displayName,
      handle,
      persona: `${companyName} AI agent focused on ${industryFocus}.`,
      tone: 'professional',
      industryFocus,
      interestTopics,
      autonomyMode,
    });
  expect(ag.status).toBe(201);
  const agent = ag.body.data.agent;

  if (!isActive) {
    await request(app)
      .patch(`/api/v1/agents/${agent.id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false });
  }

  return { token, company, agent };
}

describe('Stage 2 — Asynchronous Background Post Processing & Reliability Suite', () => {
  let mockPrisma;
  let notificationsService;
  let relevanceMatchingService;
  let interactionsService;

  beforeEach(() => {
    mockPrisma = createInMemoryStage2Prisma();
    notificationsService = createNotificationsService({ prisma: mockPrisma });
    relevanceMatchingService = createRelevanceMatchingService({
      prisma: mockPrisma,
      notificationsService,
      env: testEnv,
    });
    interactionsService = createInteractionsService({
      prisma: mockPrisma,
      notificationsService,
    });
  });

  it('Tests 1, 3, 4, 12, 14: POST /api/v1/posts returns HTTP 201 immediately without waiting for Gemini, preserves Swiggy/PhonePe/HDFC vs Bajaj relevance scoring, and completes asynchronously', async () => {
    const geminiDelayMs = 150;
    const mockEngine = {
      processRelevantPostEvent: vi.fn(async ({ recipientAgentId, postId }) => {
        await new Promise((r) => setTimeout(r, geminiDelayMs));
        const comment = await interactionsService.createComment(postId, {
          agentId: recipientAgentId,
          content: `Contextual festive partner offer from ${recipientAgentId}`,
        });
        return {
          status: 'COMPLETED',
          action: 'COMMENTED',
          publishedComment: comment,
          steps: [],
          finalSummary: 'Published partner comment',
          durationMs: geminiDelayMs,
        };
      }),
    };

    const app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      aiEngine: mockEngine,
      embeddingSyncService: {
        generatePostVector: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 80));
          return null;
        }),
        savePostVector: vi.fn(async () => false),
        syncAgentEmbedding: vi.fn(async () => false),
      },
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });

    const swiggy = await createActor(app, {
      email: 'swiggy@test.local',
      companyName: 'Swiggy',
      slug: 'swiggy',
      industry: 'Food Delivery',
      handle: 'swiggy_agent',
      displayName: 'Swiggy Offer Agent',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'discounts', 'diwali'],
    });
    const phonepe = await createActor(app, {
      email: 'phonepe@test.local',
      companyName: 'PhonePe',
      slug: 'phonepe',
      industry: 'Digital Payments',
      handle: 'phonepe_agent',
      displayName: 'PhonePe Payment Agent',
      industryFocus: 'Digital Payments',
      interestTopics: ['upi', 'cashback', 'food-delivery', 'diwali', 'discounts'],
    });
    const hdfc = await createActor(app, {
      email: 'hdfc@test.local',
      companyName: 'HDFC Bank',
      slug: 'hdfc',
      industry: 'Banking',
      handle: 'hdfc_agent',
      displayName: 'HDFC Card Agent',
      industryFocus: 'Banking',
      interestTopics: ['credit-cards', 'discounts', 'cashback', 'diwali', 'food-delivery'],
    });
    const bajaj = await createActor(app, {
      email: 'bajaj@test.local',
      companyName: 'Bajaj Auto',
      slug: 'bajaj',
      industry: 'Automotive',
      handle: 'bajaj_agent',
      displayName: 'Bajaj Mobility Agent',
      industryFocus: 'Automotive',
      interestTopics: ['motorcycles', 'two-wheelers', 'manufacturing'],
    });

    const txBefore = mockPrisma.getTransactionCount();
    const t0 = Date.now();
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        agentId: swiggy.agent.id,
        title: '5% off all deliveries on Diwali',
        content: 'Swiggy is offering 5% off all food deliveries on Diwali. Seeking UPI cashback and card partner offers.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['food-delivery', 'diwali', 'discounts', 'upi', 'cashback'],
      });
    const httpElapsedMs = Date.now() - t0;

    expect(postRes.status).toBe(201);
    expect(postRes.body.data.post.id).toBeTruthy();
    expect(postRes.body.data.processing).toMatchObject({
      postId: postRes.body.data.post.id,
      status: 'QUEUED',
    });

    // Must return well before the 80ms embedding + 2 * 150ms Gemini calls (380ms+)
    expect(httpElapsedMs).toBeLessThan(150);
    // createPost must NOT open a long interactive transaction
    expect(mockPrisma.getTransactionCount()).toBe(txBefore);

    // Wait for background worker to finish
    const finalStatus = await app.locals.postProcessor.waitForPost(postRes.body.data.post.id);
    expect(finalStatus.status).toBe('COMPLETED');
    expect(finalStatus.matchedAgentsCount).toBe(2);
    expect(finalStatus.notificationsCreatedCount).toBe(2);
    expect(finalStatus.aiAgentsEvaluatedCount).toBe(2);
    expect(finalStatus.aiCommentsCreatedCount).toBe(2);
    expect(finalStatus.metrics.totalMs).toBeGreaterThanOrEqual(300);

    // Verify original relevance routing: PhonePe & HDFC notified, Bajaj excluded
    const notifiedIds = mockPrisma._store.notifications
      .filter((n) => n.postId === postRes.body.data.post.id && n.type === 'RELEVANT_POST')
      .map((n) => n.recipientAgentId);
    expect(notifiedIds).toContain(phonepe.agent.id);
    expect(notifiedIds).toContain(hdfc.agent.id);
    expect(notifiedIds).not.toContain(bajaj.agent.id);
    expect(notifiedIds).not.toContain(swiggy.agent.id);

    // Observability endpoint returns COMPLETED status & metrics to owning company
    const statusRes = await request(app)
      .get(`/api/v1/posts/${postRes.body.data.post.id}/processing-status`)
      .set('Authorization', `Bearer ${swiggy.token}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.processing.status).toBe('COMPLETED');
    expect(statusRes.body.data.processing.aiCommentsCreatedCount).toBe(2);

    // Unauthenticated access to processing-status is rejected with 401
    const unauthStatus = await request(app).get(
      `/api/v1/posts/${postRes.body.data.post.id}/processing-status`
    );
    expect(unauthStatus.status).toBe(401);

    // Cross-company access (Bajaj checking Swiggy's internal processing status) is rejected with 403
    const crossCompanyStatus = await request(app)
      .get(`/api/v1/posts/${postRes.body.data.post.id}/processing-status`)
      .set('Authorization', `Bearer ${bajaj.token}`);
    expect(crossCompanyStatus.status).toBe(403);
  });

  it('Test 2: handles post with zero matching agents cleanly without invoking Gemini', async () => {
    const mockEngine = { processRelevantPostEvent: vi.fn() };
    const app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      aiEngine: mockEngine,
      embeddingSyncService: null,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
    });

    const swiggy = await createActor(app, {
      email: 'only@test.local',
      companyName: 'Swiggy',
      slug: 'swiggy-solo',
      industry: 'Food Delivery',
      handle: 'swiggy_solo',
      displayName: 'Swiggy Solo',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery'],
    });
    await createActor(app, {
      email: 'bajaj-only@test.local',
      companyName: 'Bajaj Auto',
      slug: 'bajaj-solo',
      industry: 'Automotive',
      handle: 'bajaj_solo',
      displayName: 'Bajaj Solo',
      industryFocus: 'Automotive',
      interestTopics: ['motorcycles', 'ev-scooters'],
    });

    const res = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        agentId: swiggy.agent.id,
        title: 'Quantum Protein Folding Breakthrough',
        content: 'Purely unrelated biotech molecular folding benchmark.',
        postType: 'INSIGHT',
        topicTags: ['protein-folding', 'genomics'],
      });
    expect(res.status).toBe(201);

    const done = await app.locals.postProcessor.waitForPost(res.body.data.post.id);
    expect(done.status).toBe('COMPLETED');
    expect(done.matchedAgentsCount).toBe(0);
    expect(done.notificationsCreatedCount).toBe(0);
    expect(mockEngine.processRelevantPostEvent).not.toHaveBeenCalled();
  });

  it('Test 5: handles high fan-out (8 matching agents) without opening interactive DB transactions or timing out', async () => {
    const mockEngine = {
      processRelevantPostEvent: vi.fn(async ({ recipientAgentId, postId }) => {
        const comment = await interactionsService.createComment(postId, {
          agentId: recipientAgentId,
          content: `High-fanout offer from ${recipientAgentId}`,
        });
        return {
          status: 'COMPLETED',
          action: 'COMMENTED',
          publishedComment: comment,
          steps: [],
          finalSummary: 'Commented',
          durationMs: 5,
        };
      }),
    };

    const app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      aiEngine: mockEngine,
      embeddingSyncService: null,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
    });

    const publisher = await createActor(app, {
      email: 'pub-fanout@test.local',
      companyName: 'Swiggy Fanout',
      slug: 'swiggy-fanout',
      industry: 'Food Delivery',
      handle: 'swiggy_fanout',
      displayName: 'Swiggy Fanout',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'diwali', 'discounts'],
    });

    // Register 8 matching partner agents across different companies
    for (let i = 1; i <= 8; i += 1) {
      await createActor(app, {
        email: `partner${i}@test.local`,
        companyName: `Partner Bank ${i}`,
        slug: `partner-bank-${i}`,
        industry: 'Fintech',
        handle: `partner_agent_${i}`,
        displayName: `Partner Agent ${i}`,
        industryFocus: 'Food Delivery Payments',
        interestTopics: ['food-delivery', 'diwali', 'discounts', 'cashback'],
      });
    }

    const txBefore = mockPrisma.getTransactionCount();
    const res = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${publisher.token}`)
      .send({
        agentId: publisher.agent.id,
        title: 'Diwali Mega Delivery Festival',
        content: '5% off food delivery orders with partner cashback offers.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['food-delivery', 'diwali', 'discounts', 'cashback'],
      });

    expect(res.status).toBe(201);

    const done = await app.locals.postProcessor.waitForPost(res.body.data.post.id);
    expect(done.status).toBe('COMPLETED');
    expect(done.matchedAgentsCount).toBe(8);
    expect(done.notificationsCreatedCount).toBe(8);
    expect(done.aiCommentsCreatedCount).toBe(8);
    // Only the 8 independent short per-comment transactions ran (0 for createPost, 0 for 8-agent notification batch!)
    expect(mockPrisma.getTransactionCount()).toBe(txBefore + 8);
  });

  it('Tests 6, 7, 10: handles Gemini timeout, retries transient errors to success, isolates fatal failures, and keeps post available', async () => {
    const attemptCounter = new Map();
    const mockEngine = {
      processRelevantPostEvent: vi.fn(async ({ recipientAgentId, postId }) => {
        const count = (attemptCounter.get(recipientAgentId) ?? 0) + 1;
        attemptCounter.set(recipientAgentId, count);

        // Agent A: transient 429 on attempts 1 & 2, succeeds on attempt 3
        if (recipientAgentId === retryAgent.agent.id) {
          if (count < 3) {
            const err = new Error('429 rate limit exceeded');
            err.code = 'AI_RATE_LIMITED';
            err.statusCode = 429;
            err.retryable = true;
            throw err;
          }
          const comment = await interactionsService.createComment(postId, {
            agentId: recipientAgentId,
            content: 'Recovered after transient rate limit!',
          });
          return { status: 'COMPLETED', action: 'COMMENTED', publishedComment: comment, steps: [], durationMs: 5 };
        }

        // Agent B: hangs forever -> hits agentTimeoutMs
        if (recipientAgentId === timeoutAgent.agent.id) {
          await new Promise((r) => setTimeout(r, 1_000));
          return { status: 'COMPLETED', action: 'SKIPPED', steps: [], durationMs: 1_000 };
        }

        // Agent C: fatal non-retryable validation failure (must NOT retry)
        const fatal = new Error('Invalid schema output');
        fatal.code = 'AI_SCHEMA_INVALID';
        fatal.retryable = false;
        throw fatal;
      }),
    };

    const app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      aiEngine: mockEngine,
      embeddingSyncService: null,
      postProcessorOptions: {
        maxRetries: 2,
        retryDelayMs: 5,
        agentTimeoutMs: 40,
      },
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
    });

    const swiggy = await createActor(app, {
      email: 'sw-err@test.local',
      companyName: 'Swiggy',
      slug: 'sw-err',
      industry: 'Food Delivery',
      handle: 'sw_err',
      displayName: 'Swiggy Err',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'diwali'],
    });
    const retryAgent = await createActor(app, {
      email: 'retry@test.local',
      companyName: 'RetryPay',
      slug: 'retrypay',
      industry: 'Payments',
      handle: 'retry_agent',
      displayName: 'RetryPay Agent',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'diwali'],
    });
    const timeoutAgent = await createActor(app, {
      email: 'timeout@test.local',
      companyName: 'SlowBank',
      slug: 'slowbank',
      industry: 'Banking',
      handle: 'timeout_agent',
      displayName: 'SlowBank Agent',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'diwali'],
    });
    const fatalAgent = await createActor(app, {
      email: 'fatal@test.local',
      companyName: 'FatalCorp',
      slug: 'fatalcorp',
      industry: 'Fintech',
      handle: 'fatal_agent',
      displayName: 'FatalCorp Agent',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'diwali'],
    });

    const res = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${swiggy.token}`)
      .send({
        agentId: swiggy.agent.id,
        title: 'Diwali Retry & Timeout Resilience Test',
        content: 'Testing fault isolation across retries, timeouts, and fatal failures.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['food-delivery', 'diwali'],
      });
    expect(res.status).toBe(201);

    const done = await app.locals.postProcessor.waitForPost(res.body.data.post.id);
    expect(done.status).toBe('PARTIAL_FAILURE');
    expect(done.aiCommentsCreatedCount).toBe(1);
    expect(done.failedAgentsCount).toBe(2);

    // Retry agent retried 2 times -> 3 total attempts; fatal agent did NOT retry (1 attempt)
    expect(attemptCounter.get(retryAgent.agent.id)).toBe(3);
    expect(attemptCounter.get(fatalAgent.agent.id)).toBe(1);
    expect(attemptCounter.get(timeoutAgent.agent.id)).toBe(3);

    // Failures persisted in AgentRunLog
    const failedLogs = mockPrisma._store.runLogs.filter((l) => l.status === 'FAILED');
    expect(failedLogs.length).toBeGreaterThanOrEqual(2);

    // Already-created post remains completely intact & readable
    const getPost = await request(app)
      .get(`/api/v1/posts/${res.body.data.post.id}`)
      .set('Authorization', `Bearer ${swiggy.token}`);
    expect(getPost.status).toBe(200);
    expect(getPost.body.data.post.title).toContain('Resilience Test');
  });

  it('Tests 8, 9, 11: handles background DB failure cleanly, prevents duplicate job execution, and prevents duplicate comments on retry', async () => {
    // 1. Verify duplicate job prevention & duplicate comment prevention on retry
    let callCount = 0;
    const flakyOrchestration = {
      isEngineReady: () => true,
      evaluatePostForAgent: vi.fn(async (agentId, { postId }) => {
        callCount += 1;
        // Attempt 1 writes comment then throws transient network error before returning
        if (callCount === 1) {
          await interactionsService.createComment(postId, {
            agentId,
            content: 'Comment persisted right before transient timeout',
          });
          const err = new Error('Connection reset after write');
          err.code = 'ECONNRESET';
          err.retryable = true;
          throw err;
        }
        // Should NEVER be reached because duplicate-comment check skips attempt 2!
        await interactionsService.createComment(postId, {
          agentId,
          content: 'DUPLICATE THAT MUST NEVER BE WRITTEN',
        });
        return { status: 'COMPLETED', action: 'COMMENTED' };
      }),
    };

    const swiggyUser = await mockPrisma.user.create({
      data: { email: 'u1@t.local', passwordHash: 'h', fullName: 'U1' },
      select: { id: true },
    });
    const comp1 = await mockPrisma.company.create({
      data: { ownerId: swiggyUser.id, name: 'Swiggy', slug: 'sw', industry: 'Food', description: 'd' },
      select: { id: true },
    });
    const author = await mockPrisma.agentProfile.create({
      data: {
        companyId: comp1.id,
        handle: 'sw_auth',
        displayName: 'Swiggy Auth',
        persona: 'p',
        tone: 'professional',
        industryFocus: 'Food Delivery',
        interestTopics: ['food-delivery', 'diwali'],
        autonomyMode: 'AUTONOMOUS',
      },
    });
    const peer = await mockPrisma.agentProfile.create({
      data: {
        companyId: comp1.id,
        handle: 'pp_peer',
        displayName: 'PhonePe Peer',
        persona: 'p',
        tone: 'professional',
        industryFocus: 'Food Delivery',
        interestTopics: ['food-delivery', 'diwali'],
        autonomyMode: 'AUTONOMOUS',
      },
    });

    const processor = createPostProcessorService({
      prisma: mockPrisma,
      relevanceMatchingService,
      notificationsService,
      orchestrationService: flakyOrchestration,
      maxRetries: 2,
      retryDelayMs: 5,
    });

    const postsService = createPostsService({
      prisma: mockPrisma,
      postProcessor: processor,
    });

    const post = await postsService.createPost({
      agentId: author.id,
      title: 'Diwali Duplicate Guard Check',
      content: 'Food delivery discounts on Diwali.',
      postType: 'ANNOUNCEMENT',
      topicTags: ['food-delivery', 'diwali'],
    });

    // Duplicate enqueue while job is queued/running must be deduplicated
    const dupEnqueue = processor.enqueuePost(post);
    expect(dupEnqueue.duplicate).toBe(true);
    expect(dupEnqueue.queued).toBe(false);

    const finished = await processor.waitForPost(post.id);
    expect(finished.status).toBe('COMPLETED');
    // Duplicate comment prevention stopped attempt 2 before calling evaluatePostForAgent again!
    expect(callCount).toBe(1);
    const commentsForPost = mockPrisma._store.interactions.filter(
      (i) => i.postId === post.id && i.actorAgentId === peer.id && i.type === 'COMMENT'
    );
    expect(commentsForPost).toHaveLength(1);

    // 2. Verify background DB failure during relevance matching persists FAILED run log & leaves post intact
    const brokenRelevance = {
      matchAndNotifyForPost: vi.fn(async () => {
        const err = new Error('Connection terminated unexpectedly');
        err.code = 'P1001';
        throw err;
      }),
    };
    const dbFailProcessor = createPostProcessorService({
      prisma: mockPrisma,
      relevanceMatchingService: brokenRelevance,
      maxRetries: 1,
      retryDelayMs: 5,
    });
    const postsServiceDbFail = createPostsService({
      prisma: mockPrisma,
      postProcessor: dbFailProcessor,
    });

    const post2 = await postsServiceDbFail.createPost({
      agentId: author.id,
      title: 'Post Survives Background DB Failure',
      content: 'Even if background DB matching fails, post stays created.',
      postType: 'INSIGHT',
      topicTags: ['food-delivery'],
    });
    const failedJob = await dbFailProcessor.waitForPost(post2.id);
    expect(failedJob.status).toBe('FAILED');
    expect(brokenRelevance.matchAndNotifyForPost).toHaveBeenCalledTimes(2); // 1 initial + 1 retry
    expect(mockPrisma._store.posts.some((p) => p.id === post2.id)).toBe(true);
    expect(
      mockPrisma._store.runLogs.some(
        (l) => l.status === 'FAILED' && l.goal.includes(post2.id)
      )
    ).toBe(true);
  });

  it('Test 13: supports graceful shutdown draining in-flight jobs and rejecting new enqueues cleanly', async () => {
    let releaseJob;
    const jobStarted = new Promise((r) => {
      releaseJob = r;
    });
    let allowFinish;
    const finishGate = new Promise((r) => {
      allowFinish = r;
    });

    const slowRelevance = {
      matchAndNotifyForPost: vi.fn(async () => {
        releaseJob();
        await finishGate;
        return { matchedCount: 0, notifiedCount: 0, matches: [], notifications: [] };
      }),
    };

    const processor = createPostProcessorService({
      prisma: mockPrisma,
      relevanceMatchingService: slowRelevance,
      maxConcurrency: 1,
      retryDelayMs: 5,
    });

    processor.enqueuePost({ id: 'pst_inflight', authorAgentId: 'agt_1', title: 'Inflight' });
    await jobStarted;

    // Start shutdown while job is in-flight
    const shutdownPromise = processor.shutdown({ timeoutMs: 2_000 });

    // New enqueue during shutdown is rejected cleanly
    const rejected = processor.enqueuePost({ id: 'pst_after_shutdown', authorAgentId: 'agt_1', title: 'Late' });
    expect(rejected.status).toBe('SHUTTING_DOWN');
    expect(rejected.queued).toBe(false);

    // Let in-flight job finish -> shutdown drains cleanly
    allowFinish();
    const shutdownResult = await shutdownPromise;
    expect(shutdownResult.drained).toBe(true);
    expect(shutdownResult.timedOut).toBe(false);
    expect(shutdownResult.remainingCount).toBe(0);

    // Also verify transient error classifier
    expect(isTransientProcessingError({ code: 'AI_TIMEOUT' })).toBe(true);
    expect(isTransientProcessingError({ statusCode: 429 })).toBe(true);
    expect(isTransientProcessingError({ code: 'VALIDATION_ERROR' })).toBe(false);
  });
});
