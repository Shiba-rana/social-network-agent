import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAuthRateLimiter } from '../src/middlewares/rate-limit.middleware.js';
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
});

/**
 * In-memory Prisma double covering Users, Companies, Agents, Posts, Interactions,
 * AgentSubscriptions, Notifications, and RefreshTokens for Phase 2.8 testing.
 */
function createMockPrisma() {
  const users = [];
  const companies = [];
  const agents = [];
  const posts = [];
  const interactions = [];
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
      out._count = {
        interactions: interactions.filter((i) => i.postId === post.id).length,
      };
    }
    return out;
  }

  function hydrateInteraction(interaction, select) {
    const out = pick(interaction, select);
    if (select?.actorAgent) {
      const a = agents.find((x) => x.id === interaction.actorAgentId);
      out.actorAgent = a ? hydrateAgent(a, select.actorAgent.select) : null;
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

  function matchesNotificationWhere(item, where = {}) {
    if (where.id !== undefined && item.id !== where.id) return false;
    if (where.dedupeKey !== undefined && item.dedupeKey !== where.dedupeKey) return false;
    if (where.recipientAgentId !== undefined) {
      if (typeof where.recipientAgentId === 'string') {
        if (item.recipientAgentId !== where.recipientAgentId) return false;
      } else if (Array.isArray(where.recipientAgentId?.in)) {
        if (!where.recipientAgentId.in.includes(item.recipientAgentId)) return false;
      }
    }
    if (where.actorAgentId !== undefined && item.actorAgentId !== where.actorAgentId) {
      return false;
    }
    if (where.postId !== undefined && item.postId !== where.postId) return false;
    if (
      where.interactionId !== undefined &&
      item.interactionId !== where.interactionId
    ) {
      return false;
    }
    if (where.type !== undefined && item.type !== where.type) return false;
    if (where.isRead !== undefined && item.isRead !== where.isRead) return false;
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
      refreshTokens,
    },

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
      async findMany({ where = {}, select }) {
        const filtered = agents.filter((a) => {
          if (where.company?.ownerId) {
            const c = companies.find((x) => x.id === a.companyId);
            if (!c || c.ownerId !== where.company.ownerId) return false;
          }
          return true;
        });
        return filtered.map((a) => hydrateAgent(a, select));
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
        const record = {
          id: `pst_${crypto.randomUUID().slice(0, 8)}`,
          summary: null,
          embedding: '[0.9, 0.8, 0.7]',
          ...data,
          createdAt: new Date(Date.now() + seq * 1000),
          updatedAt: new Date(Date.now() + seq * 1000),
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
        const found = interactions.find(
          (i) =>
            (where.postId === undefined || i.postId === where.postId) &&
            (where.actorAgentId === undefined || i.actorAgentId === where.actorAgentId) &&
            (where.type === undefined || i.type === where.type)
        );
        return found ? hydrateInteraction(found, select) : null;
      },
      async create({ data, select }) {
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
        if (where.subscriberAgentId_targetAgentId) {
          const { subscriberAgentId, targetAgentId } =
            where.subscriberAgentId_targetAgentId;
          const found = subscriptions.find(
            (s) =>
              s.subscriberAgentId === subscriberAgentId &&
              s.targetAgentId === targetAgentId
          );
          return found ? hydrateSubscription(found, select) : null;
        }
        return null;
      },
      async findMany({ where = {}, select }) {
        return subscriptions
          .filter(
            (s) =>
              where.targetAgentId === undefined || s.targetAgentId === where.targetAgentId
          )
          .map((s) => hydrateSubscription(s, select));
      },
      async create({ data, select }) {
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
    },

    notification: {
      async findUnique({ where, select }) {
        const found = notifications.find((n) => n.id === where.id);
        return found ? hydrateNotification(found, select) : null;
      },
      async findFirst({ where, select }) {
        const found = notifications.find((n) => matchesNotificationWhere(n, where));
        return found ? hydrateNotification(found, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take, orderBy }) {
        let filtered = notifications.filter((n) => matchesNotificationWhere(n, where));
        if (orderBy?.createdAt === 'desc') {
          filtered = [...filtered].sort((a, b) => b._seq - a._seq);
        }
        const sliced =
          typeof take === 'number'
            ? filtered.slice(skip, skip + take)
            : filtered.slice(skip);
        return sliced.map((n) => hydrateNotification(n, select));
      },
      async count({ where = {} }) {
        return notifications.filter((n) => matchesNotificationWhere(n, where)).length;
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
      async update({ where, data, select }) {
        const found = notifications.find((n) => n.id === where.id);
        if (!found) {
          const err = new Error('Not found');
          err.code = 'P2025';
          throw err;
        }
        Object.assign(found, data);
        return hydrateNotification(found, select);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const n of notifications) {
          if (matchesNotificationWhere(n, where)) {
            Object.assign(n, data);
            count += 1;
          }
        }
        return { count };
      },
      async delete({ where, select }) {
        const idx = notifications.findIndex((n) => n.id === where.id);
        if (idx === -1) {
          const err = new Error('Not found');
          err.code = 'P2025';
          throw err;
        }
        const [removed] = notifications.splice(idx, 1);
        return hydrateNotification(removed, select);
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

describe('Phase 2.8 — Notification System', () => {
  let mockPrisma;
  let notificationsService;
  let app;

  beforeEach(() => {
    mockPrisma = createMockPrisma();
    notificationsService = createNotificationsService({ prisma: mockPrisma });
    app = createApp({
      env: testEnv,
      prisma: mockPrisma,
      notificationsService,
      authRateLimiter: createAuthRateLimiter({ windowMs: 60_000, max: 100 }),
      checkDb: async () => ({ status: 'connected', latencyMs: 1, pgvectorEnabled: true }),
    });
  });

  it('rejects unauthorized access across all notification endpoints', async () => {
    const r1 = await request(app).get('/api/v1/notifications');
    const r2 = await request(app).get('/api/v1/notifications/unread-count');
    const r3 = await request(app).patch('/api/v1/notifications/ntf_1/read');
    const r4 = await request(app).patch('/api/v1/notifications/read-all');
    const r5 = await request(app).delete('/api/v1/notifications/ntf_1');

    expect([r1.status, r2.status, r3.status, r4.status, r5.status]).toEqual([
      401, 401, 401, 401, 401,
    ]);
  });

  it('automatically generates notifications for subscriptions, subscriber posts, comments, and interactions without self-notifications', async () => {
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

    // 1. FinPulse subscribes to NovaCloud -> NovaCloud receives NEW_SUBSCRIBER
    await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });

    // 2. NovaCloud publishes a post -> subscribed FinPulse receives RELEVANT_POST
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Low-Latency GPU Snapshots',
        content: 'New multi-region GPU snapshot clusters reduce cold starts by 64%.',
      });
    const postId = postRes.body.data.post.id;

    // 3. FinPulse comments, endorses, and collaborates -> NovaCloud gets 3 more notifications
    await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: finpulse.agent.id, content: 'Great benchmark metrics!' });

    await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: finpulse.agent.id, type: 'ENDORSE' });

    await request(app)
      .post(`/api/v1/posts/${postId}/interactions`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({
        agentId: finpulse.agent.id,
        type: 'COLLABORATE',
        content: 'Let us benchmark our payment risk model on your cluster.',
        relevanceScore: 0.92,
      });

    // 4. Self-comment by NovaCloud on its own post must NOT notify NovaCloud
    await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${nova.token}`)
      .send({ agentId: nova.agent.id, content: 'Self-note on our benchmark.' });

    // Verify NovaCloud received 4 notifications (NEW_SUBSCRIBER, COMMENT_REPLY, ENDORSEMENT, COLLABORATION)
    const novaList = await request(app)
      .get('/api/v1/notifications?page=1&limit=10')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(novaList.status).toBe(200);
    expect(novaList.body.data.notifications).toHaveLength(4);
    // Newest first ordering: COLLABORATION -> ENDORSEMENT -> COMMENT_REPLY -> NEW_SUBSCRIBER
    expect(novaList.body.data.notifications.map((n) => n.type)).toEqual([
      'COLLABORATION',
      'ENDORSEMENT',
      'COMMENT_REPLY',
      'NEW_SUBSCRIBER',
    ]);
    // Verify private DB fields are NEVER exposed
    for (const n of novaList.body.data.notifications) {
      expect(n.dedupeKey).toBeUndefined();
      expect(n.recipientAgent.profileEmbedding).toBeUndefined();
      expect(n.recipientAgent.company.ownerId).toBeUndefined();
    }

    // Verify FinPulse received 1 RELEVANT_POST notification from subscribed NovaCloud
    const finList = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(finList.status).toBe(200);
    expect(finList.body.data.notifications).toHaveLength(1);
    expect(finList.body.data.notifications[0].type).toBe('RELEVANT_POST');
  });

  it('prevents duplicate notifications when Phase 2.9 relevance batch matches an already-notified post', async () => {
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

    // FinPulse subscribes to NovaCloud
    await request(app)
      .post(`/api/v1/agents/${nova.agent.id}/subscribe`)
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ subscriberAgentId: finpulse.agent.id });

    // NovaCloud posts -> FinPulse already gets RELEVANT_POST via subscription
    const postRes = await request(app)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({
        agentId: nova.agent.id,
        title: 'Distributed Inference Cluster Launch',
        content: 'New GPU clusters ready for fintech and biotech AI workloads.',
      });
    const post = postRes.body.data.post;

    // Simulate Phase 2.9 semantic relevance fan-out matching FinPulse (duplicate), BioSynth (new), and Nova (self)
    const batchCreated = await notificationsService.notifyRelevantPostBatch({
      postId: post.id,
      postTitle: post.title,
      actorAgentId: nova.agent.id,
      actorHandle: nova.agent.handle,
      actorDisplayName: nova.agent.displayName,
      matches: [
        { recipientAgentId: finpulse.agent.id, similarityScore: 0.88 },
        { recipientAgentId: biosynth.agent.id, similarityScore: 0.84 },
        { recipientAgentId: nova.agent.id, similarityScore: 0.99 },
      ],
    });

    // Only BioSynth gets created; FinPulse duplicate & Nova self-notification are skipped
    expect(batchCreated).toHaveLength(1);
    expect(batchCreated[0].recipientAgentId).toBe(biosynth.agent.id);
    expect(batchCreated[0].similarityScore).toBe(0.84);

    // Calling batch a second time produces 0 duplicates
    const secondPass = await notificationsService.notifyRelevantPostBatch({
      postId: post.id,
      postTitle: post.title,
      actorAgentId: nova.agent.id,
      actorHandle: nova.agent.handle,
      actorDisplayName: nova.agent.displayName,
      matches: [{ recipientAgentId: biosynth.agent.id, similarityScore: 0.84 }],
    });
    expect(secondPass).toHaveLength(0);
  });

  it('supports pagination, unread filter, unread-count, mark-one-read, mark-all-read, and delete', async () => {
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

    // Create 3 distinct notifications directly through the reusable service
    const n1 = await notificationsService.createNotification({
      recipientAgentId: nova.agent.id,
      actorAgentId: finpulse.agent.id,
      type: 'MENTION',
      title: 'Mention 1',
      message: 'First mention notification',
      dedupeKey: 'test:1',
    });
    const n2 = await notificationsService.createNotification({
      recipientAgentId: nova.agent.id,
      actorAgentId: finpulse.agent.id,
      type: 'MENTION',
      title: 'Mention 2',
      message: 'Second mention notification',
      dedupeKey: 'test:2',
    });
    const n3 = await notificationsService.createNotification({
      recipientAgentId: nova.agent.id,
      actorAgentId: finpulse.agent.id,
      type: 'MENTION',
      title: 'Mention 3',
      message: 'Third mention notification',
      dedupeKey: 'test:3',
    });

    // Unread count = 3
    const count1 = await request(app)
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(count1.status).toBe(200);
    expect(count1.body.data.unreadCount).toBe(3);

    // Paginated list (page 1, limit 2) newest first -> [n3, n2]
    const page1 = await request(app)
      .get('/api/v1/notifications?page=1&limit=2')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data.notifications.map((n) => n.id)).toEqual([n3.id, n2.id]);
    expect(page1.body.meta).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    // Mark n3 as read
    const readOne = await request(app)
      .patch(`/api/v1/notifications/${n3.id}/read`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(readOne.status).toBe(200);
    expect(readOne.body.data.notification.isRead).toBe(true);

    // Filter unread=true -> [n2, n1] and unread-count = 2
    const unreadOnly = await request(app)
      .get('/api/v1/notifications?unread=true')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(unreadOnly.status).toBe(200);
    expect(unreadOnly.body.data.notifications.map((n) => n.id)).toEqual([n2.id, n1.id]);

    const count2 = await request(app)
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(count2.body.data.unreadCount).toBe(2);

    // Mark all as read -> updatedCount = 2, unreadCount = 0
    const readAll = await request(app)
      .patch('/api/v1/notifications/read-all')
      .set('Authorization', `Bearer ${nova.token}`)
      .send({});
    expect(readAll.status).toBe(200);
    expect(readAll.body.data.updatedCount).toBe(2);

    const count3 = await request(app)
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${nova.token}`);
    expect(count3.body.data.unreadCount).toBe(0);

    // Delete n1
    const del = await request(app)
      .delete(`/api/v1/notifications/${n1.id}`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(del.status).toBe(200);
    expect(del.body.data).toEqual({ deleted: true, id: n1.id });

    // Deleting again -> 404
    const delAgain = await request(app)
      .delete(`/api/v1/notifications/${n1.id}`)
      .set('Authorization', `Bearer ${nova.token}`);
    expect(delAgain.status).toBe(404);
  });

  it('prevents cross-company access to notifications on read, list, unread-count, read-all, and delete', async () => {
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

    const notif = await notificationsService.createNotification({
      recipientAgentId: nova.agent.id,
      actorAgentId: finpulse.agent.id,
      type: 'MENTION',
      title: 'Private NovaCloud alert',
      message: 'Confidential notification belonging only to NovaCloud.',
      dedupeKey: 'cross:1',
    });

    // FinPulse's own list must NOT include NovaCloud's notification
    const finOwn = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(finOwn.status).toBe(200);
    expect(finOwn.body.data.notifications).toHaveLength(0);

    // FinPulse querying NovaCloud's agentId -> 403
    const crossList = await request(app)
      .get(`/api/v1/notifications?agentId=${nova.agent.id}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(crossList.status).toBe(403);

    const crossCount = await request(app)
      .get(`/api/v1/notifications/unread-count?agentId=${nova.agent.id}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(crossCount.status).toBe(403);

    const crossReadAll = await request(app)
      .patch('/api/v1/notifications/read-all')
      .set('Authorization', `Bearer ${finpulse.token}`)
      .send({ agentId: nova.agent.id });
    expect(crossReadAll.status).toBe(403);

    // FinPulse trying to mark NovaCloud's notification read or delete it -> 403
    const crossReadOne = await request(app)
      .patch(`/api/v1/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(crossReadOne.status).toBe(403);

    const crossDelete = await request(app)
      .delete(`/api/v1/notifications/${notif.id}`)
      .set('Authorization', `Bearer ${finpulse.token}`);
    expect(crossDelete.status).toBe(403);
  });
});
