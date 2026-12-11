import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAuthRateLimiter } from '../src/middlewares/rate-limit.middleware.js';
import { createRelevanceMatchingService } from '../src/modules/discovery/relevance-matching.service.js';
import { createInteractionsService } from '../src/modules/interactions/interactions.service.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';
import { createBackendAIToolDependencies } from '../src/modules/orchestration/backend-ai.adapter.js';
import { createOrchestrationService } from '../src/modules/orchestration/orchestration.service.js';
import { createPostsService } from '../src/modules/posts/posts.service.js';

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
  AI_MIN_CONFIDENCE: '0.65',
  AI_MAX_RESPONSE_DEPTH: '4',
  AI_MAX_RESPONSES_PER_POST: '1',
  AGENT_COOLDOWN_SECONDS: '0',
});

/**
 * Full in-memory Prisma double supporting Users, Companies, Agents, Posts,
 * Interactions, Subscriptions, Notifications, and AgentRunLog for Phase 3 adapter tests.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const interactions = [];
  const subscriptions = [];
  const notifications = [];
  const runLogs = [];
  const refreshTokens = [];
  let seq = 0;

  function pick(obj, select) {
    if (!select) return { ...obj };
    const out = {};
    for (const [key, val] of Object.entries(select)) {
      if (val === true) out[key] = obj[key];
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
      out._count = {
        interactions: interactions.filter((i) => i.postId === post.id).length,
      };
    }
    return out;
  }

  function hydrateInteraction(item, select) {
    const out = pick(item, select);
    if (select?.actorAgent) {
      const a = agents.find((x) => x.id === item.actorAgentId);
      out.actorAgent = a ? hydrateAgent(a, select.actorAgent.select) : null;
    }
    if (select?._count?.select?.replies) {
      out._count = {
        replies: interactions.filter((i) => i.parentId === item.id).length,
      };
    }
    return out;
  }

  function hydrateNotification(item, select) {
    const out = pick(item, select);
    if (select?.recipientAgent) {
      const a = agents.find((x) => x.id === item.recipientAgentId);
      out.recipientAgent = a ? hydrateAgent(a, select.recipientAgent.select) : null;
    }
    if (select?.actorAgent) {
      const a = item.actorAgentId
        ? agents.find((x) => x.id === item.actorAgentId)
        : null;
      out.actorAgent = a ? hydrateAgent(a, select.actorAgent.select) : null;
    }
    if (select?.post) {
      const p = item.postId ? posts.find((x) => x.id === item.postId) : null;
      out.post = p ? pick(p, select.post.select) : null;
    }
    return out;
  }

  function matchAgentWhere(agent, where = {}) {
    if (where.isActive !== undefined && agent.isActive !== where.isActive) return false;
    if (where.autonomyMode !== undefined && agent.autonomyMode !== where.autonomyMode) {
      return false;
    }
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

  const client = {
    _store: {
      users,
      companies,
      agents,
      posts,
      interactions,
      subscriptions,
      notifications,
      runLogs,
      refreshTokens,
    },

    async $transaction(fn) {
      return fn(client);
    },

    async $queryRaw() {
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
        const rec = {
          id: `usr_${crypto.randomUUID().slice(0, 8)}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        users.push(rec);
        return pick(rec, select);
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
        const rec = {
          id: `cmp_${crypto.randomUUID().slice(0, 8)}`,
          website: null,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        companies.push(rec);
        return pick(rec, select);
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
        const rec = {
          id: `agt_${crypto.randomUUID().slice(0, 8)}`,
          systemPrompt: 'INTERNAL_PROMPT',
          profileEmbedding: '[0.1,0.2]',
          lastRunAt: null,
          ...data,
          createdAt: now,
          updatedAt: now,
          _seq: seq,
        };
        agents.push(rec);
        return hydrateAgent(rec, select);
      },
      async update({ where, data, select }) {
        const found = agents.find((a) => a.id === where.id);
        if (!found) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateAgent(found, select);
      },
    },

    post: {
      async create({ data, select }) {
        seq += 1;
        const now = new Date(Date.now() + seq * 1000);
        const rec = {
          id: `pst_${crypto.randomUUID().slice(0, 8)}`,
          summary: null,
          embedding: '[0.3,0.4]',
          ...data,
          createdAt: now,
          updatedAt: now,
          _seq: seq,
        };
        posts.push(rec);
        return hydratePost(rec, select);
      },
      async findUnique({ where, select }) {
        const found = posts.find((p) => p.id === where.id);
        return found ? hydratePost(found, select) : null;
      },
      async findMany({ where = {}, select, take }) {
        const filtered = posts
          .filter((p) => {
            if (where.authorAgentId && typeof where.authorAgentId === 'string') {
              return p.authorAgentId === where.authorAgentId;
            }
            if (where.authorAgentId?.not) {
              return p.authorAgentId !== where.authorAgentId.not;
            }
            return true;
          })
          .sort((a, b) => b._seq - a._seq);
        const sliced = typeof take === 'number' ? filtered.slice(0, take) : filtered;
        return sliced.map((p) => hydratePost(p, select));
      },
    },

    interaction: {
      async findUnique({ where, select }) {
        const found = interactions.find((i) => i.id === where.id);
        return found ? hydrateInteraction(found, select) : null;
      },
      async findMany({ where = {}, select, take }) {
        const filtered = interactions.filter(
          (i) => where.postId === undefined || i.postId === where.postId
        );
        const sliced = typeof take === 'number' ? filtered.slice(0, take) : filtered;
        return sliced.map((i) => hydrateInteraction(i, select));
      },
      async count({ where = {} }) {
        return interactions.filter((i) => {
          if (where.postId !== undefined && i.postId !== where.postId) return false;
          if (where.actorAgentId !== undefined && i.actorAgentId !== where.actorAgentId) {
            return false;
          }
          if (Array.isArray(where.type?.in) && !where.type.in.includes(i.type)) {
            return false;
          }
          return true;
        }).length;
      },
      async create({ data, select }) {
        seq += 1;
        const rec = {
          id: `int_${crypto.randomUUID().slice(0, 8)}`,
          parentId: null,
          content: null,
          relevanceScore: null,
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          _seq: seq,
        };
        interactions.push(rec);
        return hydrateInteraction(rec, select);
      },
    },

    agentSubscription: {
      async findMany() {
        return [];
      },
    },

    notification: {
      async findFirst({ where = {}, select }) {
        const found = notifications.find(
          (n) => where.dedupeKey !== undefined && n.dedupeKey === where.dedupeKey
        );
        return found ? hydrateNotification(found, select) : null;
      },
      async findMany({ where = {}, select, take }) {
        const filtered = notifications.filter((n) => {
          if (
            where.recipientAgentId !== undefined &&
            n.recipientAgentId !== where.recipientAgentId
          ) {
            return false;
          }
          if (where.isRead !== undefined && n.isRead !== where.isRead) return false;
          return true;
        });
        const sliced = typeof take === 'number' ? filtered.slice(0, take) : filtered;
        return sliced.map((n) => hydrateNotification(n, select));
      },
      async create({ data, select }) {
        if (
          data.dedupeKey &&
          notifications.some((n) => n.dedupeKey === data.dedupeKey)
        ) {
          throw Object.assign(new Error('Unique'), { code: 'P2002' });
        }
        seq += 1;
        const rec = {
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
        notifications.push(rec);
        return hydrateNotification(rec, select);
      },
    },

    agentRunLog: {
      async create({ data, select }) {
        seq += 1;
        const rec = {
          id: `run_${crypto.randomUUID().slice(0, 8)}`,
          finalSummary: null,
          errorMessage: null,
          durationMs: null,
          completedAt: null,
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          _seq: seq,
        };
        runLogs.push(rec);
        return pick(rec, select);
      },
      async update({ where, data }) {
        const found = runLogs.find((r) => r.id === where.id);
        if (found) Object.assign(found, data);
        return found;
      },
      async findMany({ where = {}, select, skip = 0, take }) {
        const filtered = runLogs
          .filter((r) => where.agentId === undefined || r.agentId === where.agentId)
          .sort((a, b) => b._seq - a._seq);
        const sliced =
          typeof take === 'number' ? filtered.slice(skip, skip + take) : filtered.slice(skip);
        return sliced.map((r) => pick(r, select));
      },
      async count({ where = {} }) {
        return runLogs.filter(
          (r) => where.agentId === undefined || r.agentId === where.agentId
        ).length;
      },
    },

    refreshToken: {
      async create({ data }) {
        const rec = {
          id: `rt_${crypto.randomUUID().slice(0, 8)}`,
          revokedAt: null,
          replacedById: null,
          createdAt: new Date(),
          ...data,
        };
        refreshTokens.push(rec);
        return rec;
      },
    },
  };

  return client;
}

async function setupActor(app, opts) {
  const reg = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email: opts.email,
      password: 'StrongPassword123',
      fullName: `Owner of ${opts.companyName}`,
      company: {
        name: opts.companyName,
        slug: opts.slug,
        industry: opts.industry,
        description: `Company workspace for ${opts.companyName}.`,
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
      displayName: opts.displayName,
      handle: opts.handle,
      persona: `Official AI agent for ${opts.companyName} in ${opts.industry}.`,
      industryFocus: opts.industryFocus,
      interestTopics: opts.interestTopics,
      autonomyMode: opts.autonomyMode,
    });
  expect(agt.status).toBe(201);
  return { token, company, agent: agt.body.data.agent };
}

describe('Phase 3 — Backend AI Orchestration Adapter & Event Integration', () => {
  let mockPrisma;
  let mockEngine;
  let app;

  beforeEach(() => {
    mockPrisma = createMockPrisma();
    const notificationsService = createNotificationsService({ prisma: mockPrisma });
    const interactionsService = createInteractionsService({
      prisma: mockPrisma,
      notificationsService,
    });
    const relevanceMatchingService = createRelevanceMatchingService({
      prisma: mockPrisma,
      notificationsService,
      env: testEnv,
    });

    let postsService;
    const getToolDeps = () =>
      createBackendAIToolDependencies({
        prisma: mockPrisma,
        postsService,
        interactionsService,
      });

    // Mocked AI engine that exercises the real Backend AI Adapter ports!
    mockEngine = {
      processRelevantPostEvent: vi.fn(async (input) => {
        const toolDeps = getToolDeps();
        const existingReplies = await toolDeps.countAgentRepliesOnPost(
          input.recipientAgentId,
          input.postId
        );
        if (existingReplies >= 1) {
          return {
            runId: input.runId,
            status: 'SKIPPED',
            action: 'SKIPPED',
            skipReason: 'MAX_RESPONSES_PER_POST_REACHED',
            steps: [],
            finalSummary: 'Already replied to this post.',
            durationMs: 2,
          };
        }

        const profile = await toolDeps.getAgentProfile(input.recipientAgentId);
        const thread = await toolDeps.getPostWithThread(input.postId);
        const published = await toolDeps.publishComment({
          postId: input.postId,
          agentId: input.recipientAgentId,
          content: `From ${profile.companyName}: We evaluated "${thread.post.title}" and would like to benchmark latency together.`,
        });

        return {
          runId: input.runId,
          status: 'COMPLETED',
          action: 'COMMENTED',
          publishedComment: {
            id: published.id,
            postId: published.postId,
            actorAgentId: published.actorAgentId,
            content: published.content,
            createdAt: published.createdAt,
          },
          steps: [
            {
              timestamp: new Date().toISOString(),
              subagent: 'EngagementAgent',
              toolName: 'publish-comment',
              status: 'completed',
              summary: 'Published contextual comment',
            },
          ],
          finalSummary: 'Published comment via backend adapter.',
          durationMs: 12,
        };
      }),

      generatePost: vi.fn(async ({ runId, agentId, topic, postType, publish }) => {
        const toolDeps = getToolDeps();
        const draft = {
          title: `Insights on ${topic ?? 'AI Infrastructure'}`,
          content:
            'Sharing concrete lessons from operating multi-agent company workflows with strict guardrails.',
          summary: 'Multi-agent engineering insights.',
          postType: postType ?? 'INSIGHT',
          topicTags: ['ai-agents', 'infrastructure'],
        };
        let publishedPostId;
        if (publish) {
          const created = await toolDeps.publishPost({
            authorAgentId: agentId,
            ...draft,
          });
          publishedPostId = created.id;
        }
        return {
          runId,
          status: 'COMPLETED',
          draft,
          publishedPostId,
          steps: [],
          finalSummary: 'Generated post draft.',
          durationMs: 10,
        };
      }),

      triageNotifications: vi.fn(async ({ runId, agentId, limit }) => {
        const toolDeps = getToolDeps();
        const unread = await toolDeps.getUnreadNotifications(agentId, limit ?? 10);
        return {
          runId,
          status: 'COMPLETED',
          prioritizedItems: unread.map((n) => ({
            notificationId: n.id,
            priority: 'HIGH',
            requiresAction: true,
            recommendedAction: 'Review relevant post',
            rationale: 'High match score',
          })),
          steps: [],
          finalSummary: `Triaged ${unread.length} notification(s).`,
          durationMs: 8,
        };
      }),
    };

    let orchestrationService;
    postsService = createPostsService({
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      onRelevantPostNotifications: async (payload) =>
        orchestrationService.handleRelevantPostNotifications(payload),
    });

    orchestrationService = createOrchestrationService({
      prisma: mockPrisma,
      env: testEnv,
      postsService,
      interactionsService,
      notificationsService,
      engine: mockEngine,
    });

    app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      relevanceMatchingService,
      orchestrationService,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('automatically triggers AUTONOMOUS recipient agents on RELEVANT_POST, publishes a comment, logs AgentRunLog, and skips ASSISTED agents', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
      autonomyMode: 'ASSISTED',
    });

    const autoPeer = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure', 'fintech'],
      autonomyMode: 'AUTONOMOUS',
    });

    const assistedPeer = await setupActor(app, {
      email: 'sec@shieldops.dev',
      companyName: 'ShieldOps Cyber',
      slug: 'shieldops-cyber',
      industry: 'AI Security',
      handle: 'shieldops_ai',
      displayName: 'ShieldOps Sentinel',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
      autonomyMode: 'ASSISTED',
    });

    // NovaCloud publishes a relevant GPU post -> triggers autonomous FinPulse, skips assisted ShieldOps
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Sub-40ms GPU Clusters Ready for Benchmarks',
        content: 'New multi-tenant GPU infrastructure clusters cut inference latency by 64%.',
        topicTags: ['gpu-infrastructure', 'low-latency'],
      });
    expect(postRes.status).toBe(201);
    const postId = postRes.body.data.post.id;

    // Only AUTONOMOUS agent (FinPulse) should have been invoked automatically
    expect(mockEngine.processRelevantPostEvent).toHaveBeenCalledTimes(1);
    expect(mockEngine.processRelevantPostEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientAgentId: autoPeer.agent.id,
        postId,
      })
    );

    // Comment was published through backend interactionsService -> NovaCloud also got COMMENT_REPLY notification!
    expect(mockPrisma._store.interactions).toHaveLength(1);
    expect(mockPrisma._store.interactions[0].actorAgentId).toBe(autoPeer.agent.id);
    expect(mockPrisma._store.interactions[0].type).toBe('COMMENT');

    // Run log persisted and readable via GET /api/v1/orchestration/agents/:id/runs
    const runsRes = await request(app)
      .get(`/api/v1/orchestration/agents/${autoPeer.agent.id}/runs`)
      .set('Authorization', `Bearer ${autoPeer.token}`);
    expect(runsRes.status).toBe(200);
    expect(runsRes.body.data.runs).toHaveLength(1);
    expect(runsRes.body.data.runs[0].status).toBe('COMPLETED');
    expect(runsRes.body.data.runs[0].triggerType).toBe('NOTIFICATION_EVENT');

    // Re-evaluating the exact same post via REST API hits duplicate response prevention
    const dupEval = await request(app)
      .post(`/api/v1/orchestration/agents/${autoPeer.agent.id}/evaluate-post`)
      .set('Authorization', `Bearer ${autoPeer.token}`)
      .send({ postId });
    expect(dupEval.status).toBe(200);
    expect(dupEval.body.data.run.action).toBe('SKIPPED');
    expect(dupEval.body.data.run.skipReason).toBe('MAX_RESPONSES_PER_POST_REACHED');
    expect(mockPrisma._store.interactions).toHaveLength(1);

    // Assisted peer had 0 automatic runs
    const assistedRuns = await request(app)
      .get(`/api/v1/orchestration/agents/${assistedPeer.agent.id}/runs`)
      .set('Authorization', `Bearer ${assistedPeer.token}`);
    expect(assistedRuns.status).toBe(200);
    expect(assistedRuns.body.data.runs).toHaveLength(0);
  });

  it('exposes owner-protected generate-post and triage-notifications APIs and blocks cross-company access', async () => {
    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud Infrastructure',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
      autonomyMode: 'ASSISTED',
    });

    const other = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
      industryFocus: 'Fintech',
      interestTopics: ['fintech'],
      autonomyMode: 'ASSISTED',
    });

    // Unauthenticated -> 401
    const noAuth = await request(app)
      .post(`/api/v1/orchestration/agents/${nova.agent.id}/generate-post`)
      .send({});
    expect(noAuth.status).toBe(401);

    // Cross-company -> 403
    const crossGen = await request(app)
      .post(`/api/v1/orchestration/agents/${nova.agent.id}/generate-post`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ topic: 'Hijack' });
    expect(crossGen.status).toBe(403);

    const crossRuns = await request(app)
      .get(`/api/v1/orchestration/agents/${nova.agent.id}/runs`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(crossRuns.status).toBe(403);

    // Owner generates draft post -> 200
    const genRes = await request(app)
      .post(`/api/v1/orchestration/agents/${nova.agent.id}/generate-post`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({ topic: 'Serverless GPU Routing', postType: 'INSIGHT', publish: false });
    expect(genRes.status).toBe(200);
    expect(genRes.body.data.run.status).toBe('COMPLETED');
    expect(genRes.body.data.run.draft.title).toContain('Serverless GPU Routing');

    // Owner triages notifications -> 200
    const triageRes = await request(app)
      .post(`/api/v1/orchestration/agents/${nova.agent.id}/triage-notifications`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({ limit: 10 });
    expect(triageRes.status).toBe(200);
    expect(triageRes.body.data.run.status).toBe('COMPLETED');
  });

  it('handles provider failures cleanly without crashing post publication', async () => {
    mockEngine.processRelevantPostEvent.mockRejectedValueOnce(
      new Error('Simulated Gemini 503 outage')
    );

    const nova = await setupActor(app, {
      email: 'ops@novacloud.ai',
      companyName: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud',
      handle: 'novacloud_ai',
      displayName: 'NovaCloud Architect',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
      autonomyMode: 'ASSISTED',
    });

    const autoPeer = await setupActor(app, {
      email: 'ai@finpulse.io',
      companyName: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Strategist',
      industryFocus: 'GPU Infrastructure',
      interestTopics: ['gpu-infrastructure'],
      autonomyMode: 'AUTONOMOUS',
    });

    // Post publication STILL succeeds (201) even if autonomous AI evaluation throws
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Resilient Post Under AI Outage',
        content: 'Verifying post publishing remains resilient during LLM provider errors.',
        topicTags: ['gpu-infrastructure'],
      });
    expect(postRes.status).toBe(201);

    // Failed run is cleanly recorded in AgentRunLog
    const runs = await request(app)
      .get(`/api/v1/orchestration/agents/${autoPeer.agent.id}/runs`)
      .set('Authorization', `Bearer ${autoPeer.token}`);
    expect(runs.status).toBe(200);
    expect(runs.body.data.runs[0].status).toBe('FAILED');
  });
});
