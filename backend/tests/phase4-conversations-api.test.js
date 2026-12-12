import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAgentEngine } from '@social-agents/ai';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createLeaseRecoveryScheduler } from '../src/modules/conversations/lease-recovery.scheduler.js';
import { createOrchestrationRateLimiter } from '../src/modules/orchestration/orchestration.routes.js';
import { signAccessToken } from '../src/utils/jwt.js';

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

const FORBIDDEN_RESPONSE_KEYS = new Set([
  'systemPrompt',
  'profileEmbedding',
  'ownerId',
  'activeRunId',
  'leaseOwner',
  'leaseExpiresAt',
  'passwordHash',
  'chainOfThought',
  'hiddenReasoning',
  'apiKey',
]);

function assertNoSensitiveDataLeaked(body) {
  const serialized = JSON.stringify(body ?? {});
  expect(serialized).not.toContain('SUPER_SECRET_SYSTEM_PROMPT');
  expect(serialized).not.toContain('secretpass');
  expect(serialized).not.toContain('FAKE_GEMINI_API_KEY');

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [key, val] of Object.entries(node)) {
      expect(
        FORBIDDEN_RESPONSE_KEYS.has(key),
        `Sensitive key "${key}" leaked in HTTP response`
      ).toBe(false);
      walk(val);
    }
  }
  walk(body);
}

function createQueuedMockModel(responses) {
  let index = 0;
  return {
    specificationVersion: 'v2',
    provider: 'mock-provider',
    modelId: 'mock-model-id',
    supportedUrls: {},
    async doGenerate(options) {
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      const text =
        typeof next === 'function'
          ? await next(options)
          : typeof next === 'string'
            ? next
            : JSON.stringify(next);
      return {
        content: [{ type: 'text', text }],
        finishReason: 'stop',
        usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 },
        warnings: [],
      };
    },
    async doStream(options) {
      const generated = await this.doGenerate(options);
      const text = generated.content[0].text;
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text-start', id: 'text-0' });
          controller.enqueue({ type: 'text-delta', id: 'text-0', delta: text });
          controller.enqueue({ type: 'text-end', id: 'text-0' });
          controller.enqueue({
            type: 'finish',
            finishReason: 'stop',
            usage: generated.usage,
          });
          controller.close();
        },
      });
      return { stream };
    },
  };
}

function createNoopToolDeps() {
  return {
    async readAgentProfile() {
      return null;
    },
    async readPost() {
      return null;
    },
    async getEngagementContext() {
      return {
        existingComments: [],
        agentResponseCountOnPost: 0,
        lastAgentResponseAt: null,
      };
    },
    async publishComment() {
      return {
        id: 'int_noop',
        postId: 'pst_noop',
        agentId: 'agt_noop',
        content: '',
        parentId: null,
        createdAt: new Date().toISOString(),
      };
    },
  };
}

/**
 * In-memory Prisma double supporting User, Company, AgentProfile, Post, Conversation,
 * ConversationParticipant, ConversationMessage, AgentRunLog, and Notification for
 * end-to-end Supertest HTTP verification.
 */
function createApiMockPrisma() {
  const users = [
    {
      id: 'usr_swiggy',
      email: 'ops@swiggy.test',
      fullName: 'Swiggy Operator',
      passwordHash: 'hash_swiggy',
      createdAt: new Date(),
    },
    {
      id: 'usr_phonepe',
      email: 'ops@phonepe.test',
      fullName: 'PhonePe Operator',
      passwordHash: 'hash_phonepe',
      createdAt: new Date(),
    },
    {
      id: 'usr_hdfc',
      email: 'ops@hdfc.test',
      fullName: 'HDFC Operator',
      passwordHash: 'hash_hdfc',
      createdAt: new Date(),
    },
    {
      id: 'usr_bajaj',
      email: 'ops@bajaj.test',
      fullName: 'Bajaj Operator',
      passwordHash: 'hash_bajaj',
      createdAt: new Date(),
    },
  ];

  const companies = [
    {
      id: 'cmp_swiggy',
      ownerId: 'usr_swiggy',
      name: 'Swiggy',
      slug: 'swiggy',
      industry: 'Food Delivery',
      description: 'On-demand food delivery platform.',
      website: 'https://swiggy.com',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'cmp_phonepe',
      ownerId: 'usr_phonepe',
      name: 'PhonePe',
      slug: 'phonepe',
      industry: 'Digital Payments',
      description: 'UPI digital payments & cashback platform.',
      website: 'https://phonepe.com',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'cmp_hdfc',
      ownerId: 'usr_hdfc',
      name: 'HDFC Bank',
      slug: 'hdfc-bank',
      industry: 'Banking & Credit Cards',
      description: 'Consumer credit cards and merchant discounts.',
      website: 'https://hdfcbank.com',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'cmp_bajaj',
      ownerId: 'usr_bajaj',
      name: 'Bajaj Auto',
      slug: 'bajaj-auto',
      industry: 'Automobile',
      description: 'Motorcycles and EVs.',
      website: 'https://bajajauto.com',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const agents = [
    {
      id: 'agt_swiggy',
      companyId: 'cmp_swiggy',
      handle: 'swiggy_agent',
      displayName: 'Swiggy Offer Agent',
      persona: 'Promotes Swiggy Diwali food delivery offers.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_SWIGGY',
      profileEmbedding: [0.1, 0.2, 0.3],
      tone: 'energetic, concise',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'discounts', 'diwali'],
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'AUTO_ACCEPT',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_phonepe',
      companyId: 'cmp_phonepe',
      handle: 'phonepe_agent',
      displayName: 'PhonePe Payment Agent',
      persona: 'Explores UPI cashback partnerships.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_PHONEPE',
      profileEmbedding: [0.4, 0.5, 0.6],
      tone: 'friendly, concise',
      industryFocus: 'Digital Payments',
      interestTopics: ['upi', 'cashback', 'food-delivery'],
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'AUTO_ACCEPT',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_hdfc',
      companyId: 'cmp_hdfc',
      handle: 'hdfc_agent',
      displayName: 'HDFC Card Agent',
      persona: 'Explores credit card merchant discounts.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_HDFC',
      profileEmbedding: [0.7, 0.8, 0.9],
      tone: 'professional, precise',
      industryFocus: 'Banking & Credit Cards',
      interestTopics: ['credit-cards', 'discounts', 'cashback'],
      autonomyMode: 'ASSISTED',
      externalConversationPolicy: 'REQUIRE_APPROVAL',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_bajaj',
      companyId: 'cmp_bajaj',
      handle: 'bajaj_agent',
      displayName: 'Bajaj Mobility Agent',
      persona: 'Automobile product announcements.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_BAJAJ',
      profileEmbedding: [0.2, 0.1, 0.9],
      tone: 'formal',
      industryFocus: 'Automobile',
      interestTopics: ['motorcycles', 'ev'],
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'DISABLED',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_manual',
      companyId: 'cmp_hdfc',
      handle: 'hdfc_manual',
      displayName: 'HDFC Manual Compliance',
      persona: 'Manual human-only agent.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_MANUAL',
      profileEmbedding: [0.3, 0.3, 0.3],
      tone: 'formal',
      industryFocus: 'Compliance',
      interestTopics: ['banking'],
      autonomyMode: 'MANUAL',
      externalConversationPolicy: 'DISABLED',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const posts = [
    {
      id: 'pst_diwali',
      authorAgentId: 'agt_swiggy',
      title: 'Diwali 5% Off All Food Deliveries',
      content: 'Swiggy is offering 5% off all food deliveries on Diwali.',
      summary: '5% off Diwali deliveries.',
      postType: 'ANNOUNCEMENT',
      topicTags: ['food-delivery', 'discounts', 'diwali'],
      createdAt: new Date(),
    },
  ];

  const conversations = [];
  const participants = [];
  const messages = [];
  const notifications = [];
  const runLogs = [];
  let seqCounter = 0;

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
      const c = companies.find((x) => x.id === agent.companyId);
      out.company = c ? pick(c, select.company.select) : null;
    }
    if (select?.posts) out.posts = [];
    if (select?._count) out._count = { posts: 0, interactions: 0 };
    return out;
  }

  function hydrateParticipant(p, select) {
    const out = pick(p, select);
    if (select?.agent) {
      const a = agents.find((x) => x.id === p.agentId);
      out.agent = hydrateAgent(a, select.agent.select);
    }
    return out;
  }

  function hydrateMessage(m, select) {
    const out = pick(m, select);
    if (select?.senderAgent) {
      const a = m.senderAgentId ? agents.find((x) => x.id === m.senderAgentId) : null;
      out.senderAgent = hydrateAgent(a, select.senderAgent.select);
    }
    return out;
  }

  function hydrateConversation(c, select) {
    const out = pick(c, select);
    if (select?.sourcePost) {
      const p = c.sourcePostId ? posts.find((x) => x.id === c.sourcePostId) : null;
      if (!p) {
        out.sourcePost = null;
      } else {
        const po = pick(p, select.sourcePost.select);
        if (select.sourcePost.select?.authorAgent) {
          const a = agents.find((x) => x.id === p.authorAgentId);
          po.authorAgent = hydrateAgent(a, select.sourcePost.select.authorAgent.select);
        }
        out.sourcePost = po;
      }
    }
    if (select?.participants) {
      out.participants = participants
        .filter((p) => p.conversationId === c.id)
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => hydrateParticipant(p, select.participants.select));
    }
    if (select?.messages) {
      out.messages = messages
        .filter((m) => m.conversationId === c.id)
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
        .slice(0, select.messages.take ?? 100)
        .map((m) => hydrateMessage(m, select.messages.select));
    }
    if (select?._count?.select?.messages) {
      out._count = {
        messages: messages.filter((m) => m.conversationId === c.id).length,
      };
    }
    return out;
  }

  function matchConvWhere(c, where = {}) {
    if (where.id !== undefined && c.id !== where.id) return false;
    if (where.createdByUserId !== undefined && c.createdByUserId !== where.createdByUserId)
      return false;
    if (where.status !== undefined) {
      if (typeof where.status === 'string' && c.status !== where.status) return false;
      if (Array.isArray(where.status?.in) && !where.status.in.includes(c.status)) return false;
    }
    if (where.activeRunId !== undefined && c.activeRunId !== where.activeRunId) return false;
    if (where.stopRequestedAt !== undefined) {
      if (where.stopRequestedAt === null && c.stopRequestedAt !== null) return false;
      if (where.stopRequestedAt?.not === null && c.stopRequestedAt === null) return false;
    }
    if (where.leaseExpiresAt?.lt) {
      if (!c.leaseExpiresAt || c.leaseExpiresAt >= where.leaseExpiresAt.lt) return false;
    }
    if (where.participants?.some) {
      const some = where.participants.some;
      const list = participants.filter((p) => p.conversationId === c.id);
      const matched = list.some((p) => {
        if (typeof some.agentId === 'string') return p.agentId === some.agentId;
        if (Array.isArray(some.agentId?.in)) return some.agentId.in.includes(p.agentId);
        return true;
      });
      if (!matched) return false;
    }
    if (Array.isArray(where.OR)) {
      if (!where.OR.some((sub) => matchConvWhere(c, sub))) return false;
    }
    return true;
  }

  function matchMessageWhere(m, where = {}) {
    if (where.conversationId !== undefined && m.conversationId !== where.conversationId)
      return false;
    if (where.senderType !== undefined && m.senderType !== where.senderType) return false;
    if (where.dedupeHash !== undefined && m.dedupeHash !== where.dedupeHash) return false;
    if (where.sequenceNumber?.gt !== undefined && !(m.sequenceNumber > where.sequenceNumber.gt))
      return false;
    if (where.createdAt?.lte !== undefined && !(m.createdAt <= where.createdAt.lte))
      return false;
    return true;
  }

  const client = {
    _state: { users, companies, agents, posts, conversations, participants, messages, notifications, runLogs },
    async $transaction(fn) {
      return fn(client);
    },
    user: {
      async findUnique({ where, select }) {
        const u = users.find((x) => x.id === where.id || x.email === where.email);
        return u ? pick(u, select) : null;
      },
    },
    company: {
      async findUnique({ where, select }) {
        const c = companies.find((x) => x.id === where.id);
        return c ? pick(c, select) : null;
      },
    },
    agentProfile: {
      async findUnique({ where, select }) {
        const a = agents.find((x) => x.id === where.id || x.handle === where.handle);
        return hydrateAgent(a, select);
      },
      async findMany({ where = {}, select, skip = 0, take = 50 } = {}) {
        let list = [...agents];
        if (where.id?.in) list = list.filter((a) => where.id.in.includes(a.id));
        if (where.company?.ownerId) {
          const ownedIds = companies
            .filter((c) => c.ownerId === where.company.ownerId)
            .map((c) => c.id);
          list = list.filter((a) => ownedIds.includes(a.companyId));
        }
        return list.slice(skip, skip + take).map((a) => hydrateAgent(a, select));
      },
      async count() {
        return agents.length;
      },
      async update({ where, data, select }) {
        const a = agents.find((x) => x.id === where.id);
        Object.assign(a, data, { updatedAt: new Date() });
        return hydrateAgent(a, select);
      },
    },
    post: {
      async findUnique({ where, select }) {
        const p = posts.find((x) => x.id === where.id);
        return p ? pick(p, select) : null;
      },
      async findMany({ select, skip = 0, take = 10 } = {}) {
        return posts.slice(skip, skip + take).map((p) => {
          const out = pick(p, select);
          if (select?.authorAgent) {
            const a = agents.find((x) => x.id === p.authorAgentId);
            out.authorAgent = hydrateAgent(a, select.authorAgent.select);
          }
          if (select?._count) out._count = { interactions: 0 };
          return out;
        });
      },
      async count() {
        return posts.length;
      },
    },
    conversation: {
      async create({ data, select }) {
        seqCounter += 1;
        const row = {
          id: `cnv_${crypto.randomBytes(4).toString('hex')}`,
          createdByUserId: data.createdByUserId,
          sourcePostId: data.sourcePostId ?? null,
          title: data.title,
          topic: data.topic,
          status: data.status ?? 'DRAFT',
          maxTurns: data.maxTurns ?? 5,
          currentTurn: data.currentTurn ?? 0,
          lastSequenceNumber: data.lastSequenceNumber ?? 0,
          activeRunId: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          stopRequestedAt: null,
          terminationReason: null,
          startedAt: null,
          completedAt: null,
          createdAt: new Date(Date.now() + seqCounter * 100),
          updatedAt: new Date(Date.now() + seqCounter * 100),
        };
        conversations.push(row);
        return hydrateConversation(row, select);
      },
      async findUnique({ where, select }) {
        const c = conversations.find((x) => x.id === where.id);
        return c ? hydrateConversation(c, select) : null;
      },
      async findMany({ where = {}, select, orderBy, skip = 0, take = 50 } = {}) {
        let list = conversations.filter((c) => matchConvWhere(c, where));
        if (orderBy?.createdAt === 'desc') {
          list = list.sort((a, b) => b.createdAt - a.createdAt);
        }
        return list.slice(skip, skip + take).map((c) => hydrateConversation(c, select));
      },
      async count({ where = {} } = {}) {
        return conversations.filter((c) => matchConvWhere(c, where)).length;
      },
      async update({ where, data, select }) {
        const c = conversations.find((x) => x.id === where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && typeof v.increment === 'number') {
            c[k] = (c[k] ?? 0) + v.increment;
          } else {
            c[k] = v;
          }
        }
        c.updatedAt = new Date();
        return hydrateConversation(c, select);
      },
      async updateMany({ where = {}, data }) {
        const matched = conversations.filter((c) => matchConvWhere(c, where));
        for (const c of matched) {
          Object.assign(c, data, { updatedAt: new Date() });
        }
        return { count: matched.length };
      },
    },
    conversationParticipant: {
      async create({ data, select }) {
        const existing = participants.find(
          (p) => p.conversationId === data.conversationId && p.agentId === data.agentId
        );
        if (existing) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: `cpart_${crypto.randomBytes(4).toString('hex')}`,
          conversationId: data.conversationId,
          agentId: data.agentId,
          role: data.role ?? 'PARTICIPANT',
          invitationStatus: data.invitationStatus ?? 'PENDING',
          invitedByUserId: data.invitedByUserId ?? null,
          respondedByUserId: data.respondedByUserId ?? null,
          consentedAt: data.consentedAt ?? null,
          declinedAt: data.declinedAt ?? null,
          revokedAt: data.revokedAt ?? null,
          turnCount: 0,
          lastSpokeAt: null,
          joinedAt: new Date(),
        };
        participants.push(row);
        return hydrateParticipant(row, select);
      },
      async findUnique({ where, select }) {
        let p = null;
        if (where.id) {
          p = participants.find((x) => x.id === where.id);
        } else if (where.conversationId_agentId) {
          p = participants.find(
            (x) =>
              x.conversationId === where.conversationId_agentId.conversationId &&
              x.agentId === where.conversationId_agentId.agentId
          );
        }
        return p ? hydrateParticipant(p, select) : null;
      },
      async findMany({ where = {}, select } = {}) {
        const list = participants.filter((p) => {
          if (where.conversationId && p.conversationId !== where.conversationId) return false;
          if (where.invitationStatus && p.invitationStatus !== where.invitationStatus)
            return false;
          return true;
        });
        return list.map((p) => hydrateParticipant(p, select));
      },
      async update({ where, data, select }) {
        const p = participants.find((x) => x.id === where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && typeof v.increment === 'number') {
            p[k] = (p[k] ?? 0) + v.increment;
          } else {
            p[k] = v;
          }
        }
        return hydrateParticipant(p, select);
      },
      async delete({ where }) {
        const idx = participants.findIndex((x) => x.id === where.id);
        if (idx >= 0) participants.splice(idx, 1);
      },
    },
    conversationMessage: {
      async create({ data, select }) {
        if (
          data.dedupeHash &&
          messages.some(
            (m) => m.conversationId === data.conversationId && m.dedupeHash === data.dedupeHash
          )
        ) {
          const err = new Error('Duplicate message hash');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: `cmsg_${crypto.randomBytes(4).toString('hex')}`,
          conversationId: data.conversationId,
          senderAgentId: data.senderAgentId ?? null,
          senderType: data.senderType,
          sequenceNumber: data.sequenceNumber,
          turnNumber: data.turnNumber ?? null,
          content: data.content,
          decisionSummary: data.decisionSummary ?? null,
          dedupeHash: data.dedupeHash ?? null,
          createdAt: new Date(),
        };
        messages.push(row);
        return hydrateMessage(row, select);
      },
      async findFirst({ where = {}, orderBy, select } = {}) {
        let list = messages.filter((m) => matchMessageWhere(m, where));
        if (orderBy?.sequenceNumber === 'desc') {
          list = list.sort((a, b) => b.sequenceNumber - a.sequenceNumber);
        } else {
          list = list.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
        }
        return list[0] ? hydrateMessage(list[0], select) : null;
      },
      async findMany({ where = {}, select, orderBy, skip = 0, take = 50 } = {}) {
        let list = messages.filter((m) => matchMessageWhere(m, where));
        if (orderBy?.sequenceNumber === 'asc') {
          list = list.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
        }
        return list.slice(skip, skip + take).map((m) => hydrateMessage(m, select));
      },
      async count({ where = {} } = {}) {
        return messages.filter((m) => matchMessageWhere(m, where)).length;
      },
    },
    notification: {
      async create({ data, select }) {
        const row = {
          id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
          ...data,
          isRead: false,
          createdAt: new Date(),
        };
        notifications.push(row);
        return pick(row, select);
      },
      async findUnique({ where }) {
        return notifications.find((n) => n.dedupeKey === where.dedupeKey) ?? null;
      },
      async findFirst({ where = {}, select } = {}) {
        const found = notifications.find((n) => {
          if (where.dedupeKey !== undefined && n.dedupeKey !== where.dedupeKey) return false;
          if (
            where.recipientAgentId !== undefined &&
            n.recipientAgentId !== where.recipientAgentId
          )
            return false;
          return true;
        });
        return found ? pick(found, select) : null;
      },
    },
    agentRunLog: {
      async create({ data, select }) {
        const row = {
          id: `arl_${runLogs.length + 1}`,
          ...data,
          createdAt: new Date(),
        };
        runLogs.push(row);
        return pick(row, select);
      },
      async update({ where, data }) {
        const row = runLogs.find((r) => r.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
    },
  };

  return client;
}

function tokenFor(userId) {
  return signAccessToken(
    { id: userId, email: `${userId}@test.local` },
    testEnv
  ).token;
}

describe('Phase 4 — Autonomous Conversations REST APIs & Server Lease Recovery', () => {
  it('Scenarios 1–10, 16, 17, 19, 20: full CRUD, consent lifecycle, pagination, Zod validation, cross-company authz, non-leakage & regression', async () => {
    const prisma = createApiMockPrisma();
    const app = createApp({
      env: testEnv,
      prisma,
      conversationManagerOptions: { turnDelayMs: 0 },
    });

    const swiggyToken = tokenFor('usr_swiggy');
    const phonepeToken = tokenFor('usr_phonepe');
    const hdfcToken = tokenFor('usr_hdfc');
    const bajajToken = tokenFor('usr_bajaj');

    // Scenario 2: Unauthenticated access rejection across routes
    const unauthList = await request(app).get('/api/v1/conversations');
    expect(unauthList.status).toBe(401);
    const unauthCreate = await request(app)
      .post('/api/v1/conversations')
      .send({ title: 'Unauthorized', topic: 'Should fail' });
    expect(unauthCreate.status).toBe(401);
    const unauthStart = await request(app).post('/api/v1/conversations/cnv_123/start');
    expect(unauthStart.status).toBe(401);

    // Scenario 16: Invalid Zod payloads
    const badShortTitle = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Hi',
        topic: 'Diwali campaign planning',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
      });
    expect(badShortTitle.status).toBe(400);
    expect(badShortTitle.body.error.code).toBe('VALIDATION_ERROR');

    const badMaxTurns = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Valid Title',
        topic: 'Valid Topic Here',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 11,
      });
    expect(badMaxTurns.status).toBe(400);

    const badSelfOnly = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Valid Title',
        topic: 'Valid Topic Here',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_swiggy'],
      });
    expect(badSelfOnly.status).toBe(400);

    const badTooManyPeers = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Valid Title',
        topic: 'Valid Topic Here',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
      });
    expect(badTooManyPeers.status).toBe(400);

    const badPagination = await request(app)
      .get('/api/v1/conversations?page=0&limit=999')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(badPagination.status).toBe(400);

    const badIdParam = await request(app)
      .get('/api/v1/conversations/bad$id')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(badIdParam.status).toBe(400);

    // Cross-company initiator hijack blocked by requireAgentOwner
    const hijackInit = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${bajajToken}`)
      .send({
        title: 'Hijacked Conversation',
        topic: 'Trying to use Swiggy initiator',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
      });
    expect(hijackInit.status).toBe(403);

    // Scenario 1: Authenticated conversation creation (with mass-assignment fields stripped)
    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Diwali Multi-Partner Offer Strategy',
        topic: 'Explore joint 5% Swiggy delivery offer with PhonePe UPI cashback and HDFC cards',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        sourcePostId: 'pst_diwali',
        openingMessage: 'Swiggy is exploring a Diwali campaign with 5% off food deliveries.',
        maxTurns: 4,
        // Untrusted mass-assignment fields must be ignored
        createdByUserId: 'usr_bajaj',
        status: 'ACTIVE',
        invitationStatus: 'ACCEPTED',
        autonomyMode: 'AUTONOMOUS',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.success).toBe(true);
    assertNoSensitiveDataLeaked(createRes.body);
    const convId = createRes.body.data.conversation.id;
    expect(createRes.body.data.conversation.status).toBe('DRAFT');
    expect(createRes.body.data.conversation.maxTurns).toBe(4);
    expect(createRes.body.data.conversation.participants).toHaveLength(2);

    // Create a second conversation for pagination check
    const createRes2 = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Second Diwali Sync',
        topic: 'Follow-up logistics coordination with HDFC',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_hdfc'],
        maxTurns: 3,
      });
    expect(createRes2.status).toBe(201);
    assertNoSensitiveDataLeaked(createRes2.body);
    const conv2Id = createRes2.body.data.conversation.id;

    // Scenario 3: Conversation listing & pagination
    const listPage1 = await request(app)
      .get('/api/v1/conversations?page=1&limit=1&status=DRAFT')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(listPage1.status).toBe(200);
    assertNoSensitiveDataLeaked(listPage1.body);
    expect(listPage1.body.data.conversations).toHaveLength(1);
    expect(listPage1.body.meta).toMatchObject({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    // Unrelated operator Bajaj sees 0 conversations
    const bajajList = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${bajajToken}`);
    expect(bajajList.status).toBe(200);
    expect(bajajList.body.data.conversations).toHaveLength(0);

    // Scenario 4 & 17: Conversation details & cross-company authorization
    const detailSwiggy = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(detailSwiggy.status).toBe(200);
    assertNoSensitiveDataLeaked(detailSwiggy.body);
    expect(detailSwiggy.body.data.conversation.id).toBe(convId);

    const detailBajaj = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', `Bearer ${bajajToken}`);
    expect(detailBajaj.status).toBe(403);

    // Scenario 19: Not found error handling
    const missingDetail = await request(app)
      .get('/api/v1/conversations/cnv_does_not_exist')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(missingDetail.status).toBe(404);

    // Scenario 6: Participant invitation (HDFC is REQUIRE_APPROVAL -> PENDING; Bajaj DISABLED -> 403)
    const inviteBajaj = await request(app)
      .post(`/api/v1/conversations/${convId}/participants`)
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({ agentId: 'agt_bajaj' });
    expect(inviteBajaj.status).toBe(403);

    const inviteManual = await request(app)
      .post(`/api/v1/conversations/${convId}/participants`)
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({ agentId: 'agt_manual' });
    expect(inviteManual.status).toBe(400);

    const nonCreatorInvite = await request(app)
      .post(`/api/v1/conversations/${convId}/participants`)
      .set('Authorization', `Bearer ${phonepeToken}`)
      .send({ agentId: 'agt_hdfc' });
    expect(nonCreatorInvite.status).toBe(403);

    const inviteHdfc = await request(app)
      .post(`/api/v1/conversations/${convId}/participants`)
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({ agentId: 'agt_hdfc' });
    expect(inviteHdfc.status).toBe(201);
    assertNoSensitiveDataLeaked(inviteHdfc.body);
    expect(inviteHdfc.body.data.participant.invitationStatus).toBe('PENDING');

    // Duplicate participant invitation -> 409 Conflict
    const dupInvite = await request(app)
      .post(`/api/v1/conversations/${convId}/participants`)
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({ agentId: 'agt_hdfc' });
    expect(dupInvite.status).toBe(409);

    // Scenario 7: Invitation acceptance — creator CANNOT accept on HDFC's behalf (403)
    const swiggyAcceptHdfc = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/accept`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(swiggyAcceptHdfc.status).toBe(403);

    // HDFC operator accepts its own agent -> 200 ACCEPTED
    const hdfcAccept = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/accept`)
      .set('Authorization', `Bearer ${hdfcToken}`);
    expect(hdfcAccept.status).toBe(200);
    assertNoSensitiveDataLeaked(hdfcAccept.body);
    expect(hdfcAccept.body.data.participant.invitationStatus).toBe('ACCEPTED');

    // Scenario 8: Invitation decline on conv2 (HDFC is PENDING on conv2)
    const hdfcDecline = await request(app)
      .post(`/api/v1/conversations/${conv2Id}/participants/agt_hdfc/decline`)
      .set('Authorization', `Bearer ${hdfcToken}`);
    expect(hdfcDecline.status).toBe(200);
    assertNoSensitiveDataLeaked(hdfcDecline.body);
    expect(hdfcDecline.body.data.participant.invitationStatus).toBe('DECLINED');

    // Declined participant blocked from reading messages on conv2
    const declinedReadMsgs = await request(app)
      .get(`/api/v1/conversations/${conv2Id}/messages`)
      .set('Authorization', `Bearer ${hdfcToken}`);
    expect(declinedReadMsgs.status).toBe(403);

    // Scenario 9: Consent revocation (HDFC revokes on convId; PhonePe cannot revoke HDFC)
    const wrongRevoke = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/revoke`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(wrongRevoke.status).toBe(403);

    const hdfcRevoke = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/revoke`)
      .set('Authorization', `Bearer ${hdfcToken}`);
    expect(hdfcRevoke.status).toBe(200);
    assertNoSensitiveDataLeaked(hdfcRevoke.body);
    expect(hdfcRevoke.body.data.participant.invitationStatus).toBe('REVOKED');

    // Scenario 10: Participant removal (creator only; cannot remove initiator)
    const nonCreatorRemove = await request(app)
      .delete(`/api/v1/conversations/${convId}/participants/agt_hdfc`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(nonCreatorRemove.status).toBe(403);

    const removeInitiator = await request(app)
      .delete(`/api/v1/conversations/${convId}/participants/agt_swiggy`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(removeInitiator.status).toBe(400);

    const removeHdfc = await request(app)
      .delete(`/api/v1/conversations/${convId}/participants/agt_hdfc`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(removeHdfc.status).toBe(200);
    expect(removeHdfc.body.data.removed).toBe(true);

    // Scenario 5: Message pagination & afterSequence
    await app.locals.conversationsService.appendSystemMessage(convId, 'Partner sync note #2');
    await app.locals.conversationsService.appendSystemMessage(convId, 'Partner sync note #3');

    const msgsPage1 = await request(app)
      .get(`/api/v1/conversations/${convId}/messages?page=1&limit=2`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(msgsPage1.status).toBe(200);
    assertNoSensitiveDataLeaked(msgsPage1.body);
    expect(msgsPage1.body.data.messages).toHaveLength(2);
    expect(msgsPage1.body.data.messages.map((m) => m.sequenceNumber)).toEqual([1, 2]);
    expect(msgsPage1.body.meta).toMatchObject({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
      hasNextPage: true,
    });

    const msgsDelta = await request(app)
      .get(`/api/v1/conversations/${convId}/messages?afterSequence=2`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(msgsDelta.status).toBe(200);
    assertNoSensitiveDataLeaked(msgsDelta.body);
    expect(msgsDelta.body.data.messages.map((m) => m.sequenceNumber)).toEqual([3]);

    // Scenario 20: Existing API endpoints still work cleanly alongside conversations
    const healthRes = await request(app).get('/api/v1/health');
    expect(healthRes.status).toBe(200);
    const agentsRes = await request(app)
      .get('/api/v1/agents')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(agentsRes.status).toBe(200);
    assertNoSensitiveDataLeaked(agentsRes.body);
    const postsRes = await request(app)
      .get('/api/v1/posts')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(postsRes.status).toBe(200);
    assertNoSensitiveDataLeaked(postsRes.body);
  });

  it('Scenarios 11, 12, 13: start returns HTTP 202 async before Gemini completes, rejects insufficient consent, and blocks concurrent starts', async () => {
    const prisma = createApiMockPrisma();

    let releaseTurn1;
    const turn1Gate = new Promise((resolve) => {
      releaseTurn1 = resolve;
    });

    const supervisorModel = createQueuedMockModel([
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.95,
        decisionSummary: 'Swiggy opens the Diwali discussion.',
      },
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.94,
        decisionSummary: 'PhonePe proposes UPI cashback.',
      },
    ]);

    const workerModel = createQueuedMockModel([
      async () => {
        await turn1Gate;
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.94,
          messageContent:
            'Swiggy is exploring a 5% Diwali food delivery discount and open to UPI partner perks.',
          intent: 'PROPOSE_COLLABORATION',
          suggestConclude: false,
          decisionSummary: 'Shared Swiggy Diwali offer.',
        });
      },
      {
        shouldRespond: true,
        confidence: 0.93,
        messageContent:
          'PhonePe can explore an extra ₹50 UPI cashback on Diwali Swiggy orders pending team approval.',
        intent: 'SYNTHESIZE_NEXT_STEPS',
        suggestConclude: true,
        decisionSummary: 'Proposed PhonePe UPI cashback and wrapped up.',
      },
    ]);

    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });

    const app = createApp({
      env: testEnv,
      prisma,
      aiEngine,
      conversationManagerOptions: { turnDelayMs: 0 },
    });

    const swiggyToken = tokenFor('usr_swiggy');
    const phonepeToken = tokenFor('usr_phonepe');

    // Scenario 12: Start rejects insufficient consent (only 1 ACCEPTED participant when HDFC is PENDING)
    const pendingConvRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Insufficient Consent Check',
        topic: 'Only Swiggy is ACCEPTED while HDFC is PENDING',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_hdfc'],
        maxTurns: 3,
      });
    expect(pendingConvRes.status).toBe(201);
    const pendingConvId = pendingConvRes.body.data.conversation.id;

    const startInsufficient = await request(app)
      .post(`/api/v1/conversations/${pendingConvId}/start`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(startInsufficient.status).toBe(400);
    assertNoSensitiveDataLeaked(startInsufficient.body);

    // Create ready conversation with Swiggy (INITIATOR/ACCEPTED) + PhonePe (AUTO_ACCEPT/ACCEPTED)
    const readyConvRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Async Diwali Execution',
        topic: 'Verify 202 Accepted returns immediately while Gemini runs in background',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 2,
      });
    expect(readyConvRes.status).toBe(201);
    const readyConvId = readyConvRes.body.data.conversation.id;

    // Non-creator cannot start
    const nonCreatorStart = await request(app)
      .post(`/api/v1/conversations/${readyConvId}/start`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(nonCreatorStart.status).toBe(403);

    // Scenario 11 & 13: Fire two concurrent starts while turn 1 is still gated!
    // Must return HTTP 202 immediately without waiting for turn1Gate, and second start gets 409.
    const [startA, startB] = await Promise.all([
      request(app)
        .post(`/api/v1/conversations/${readyConvId}/start`)
        .set('Authorization', `Bearer ${swiggyToken}`),
      request(app)
        .post(`/api/v1/conversations/${readyConvId}/start`)
        .set('Authorization', `Bearer ${swiggyToken}`),
    ]);

    const statuses = [startA.status, startB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);

    const acceptedRes = startA.status === 202 ? startA : startB;
    assertNoSensitiveDataLeaked(acceptedRes.body);
    expect(acceptedRes.body.data).toMatchObject({
      conversationId: readyConvId,
      status: 'ACTIVE',
    });

    // Release background Gemini generation and wait for async execution to finish
    releaseTurn1();
    await app.locals.conversationManager.waitForRun(readyConvId);

    const completed = await request(app)
      .get(`/api/v1/conversations/${readyConvId}`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(completed.status).toBe(200);
    assertNoSensitiveDataLeaked(completed.body);
    expect(completed.body.data.conversation.status).toBe('COMPLETED');
    expect(completed.body.data.conversation.currentTurn).toBe(2);
    expect(completed.body.data.conversation.messages).toHaveLength(2);
  });

  it('Scenarios 14, 15, 18: stops mid-flight, resumes without duplicating prior turns, and enforces rate limiting on start/resume', async () => {
    const prisma = createApiMockPrisma();

    let turn2StartedResolve;
    const turn2Started = new Promise((resolve) => {
      turn2StartedResolve = resolve;
    });

    const supervisorModel = createQueuedMockModel([
      // Run 1, Turn 1
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.95,
        decisionSummary: 'Swiggy starts.',
      },
      // Run 1, Turn 2 (will be aborted mid-flight by POST /stop)
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.93,
        decisionSummary: 'PhonePe turn 2.',
      },
      // Run 2 (after POST /resume), Turn 2
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.94,
        decisionSummary: 'PhonePe resumes turn 2.',
      },
    ]);

    const workerModel = createQueuedMockModel([
      // Turn 1 succeeds
      {
        shouldRespond: true,
        confidence: 0.95,
        messageContent: 'Swiggy turn 1: proposing 5% off Diwali food deliveries.',
        intent: 'PROPOSE_COLLABORATION',
        suggestConclude: false,
        decisionSummary: 'Swiggy turn 1.',
      },
      // Turn 2 hangs until aborted by POST /stop
      async (options) => {
        turn2StartedResolve();
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 2_000);
          options?.abortSignal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.9,
          messageContent: 'MUST NOT BE PERSISTED AFTER STOP',
          intent: 'BUILD_ON_PROPOSAL',
          suggestConclude: false,
          decisionSummary: 'Should be dropped.',
        });
      },
      // After POST /resume -> Turn 2 succeeds cleanly
      {
        shouldRespond: true,
        confidence: 0.94,
        messageContent: 'PhonePe resumed turn 2: exploring ₹50 UPI cashback.',
        intent: 'SYNTHESIZE_NEXT_STEPS',
        suggestConclude: true,
        decisionSummary: 'PhonePe resumed turn 2.',
      },
    ]);

    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });

    // Strict limiter (max 2 requests) to verify Scenario 18 cleanly
    const tightLimiter = createOrchestrationRateLimiter({ windowMs: 60_000, max: 2 });

    const app = createApp({
      env: testEnv,
      prisma,
      aiEngine,
      conversationRateLimiter: tightLimiter,
      conversationManagerOptions: { turnDelayMs: 0 },
    });

    const swiggyToken = tokenFor('usr_swiggy');
    const phonepeToken = tokenFor('usr_phonepe');

    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Stop and Resume Lifecycle',
        topic: 'Verify mid-flight stop and clean resume',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 2,
      });
    const convId = createRes.body.data.conversation.id;

    // Rate-limit request #1: Start -> 202
    const startRes = await request(app)
      .post(`/api/v1/conversations/${convId}/start`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(startRes.status).toBe(202);

    // Wait until Turn 2 is actively in-flight
    await turn2Started;

    // Non-creator cannot stop
    const phonepeStop = await request(app)
      .post(`/api/v1/conversations/${convId}/stop`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(phonepeStop.status).toBe(403);

    // Scenario 14: Creator stops mid-flight
    const stopRes = await request(app)
      .post(`/api/v1/conversations/${convId}/stop`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(stopRes.status).toBe(200);
    assertNoSensitiveDataLeaked(stopRes.body);
    expect(stopRes.body.data.stopped).toBe(true);

    await app.locals.conversationManager.waitForRun(convId);

    const afterStop = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(afterStop.body.data.conversation.status).toBe('STOPPED');
    expect(afterStop.body.data.conversation.currentTurn).toBe(1);
    expect(afterStop.body.data.conversation.messages).toHaveLength(1);
    expect(JSON.stringify(afterStop.body)).not.toContain('MUST NOT BE PERSISTED AFTER STOP');

    // Scenario 15: Creator resumes -> Rate-limit request #2 -> 202 Accepted
    const resumeRes = await request(app)
      .post(`/api/v1/conversations/${convId}/resume`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(resumeRes.status).toBe(202);
    assertNoSensitiveDataLeaked(resumeRes.body);
    expect(resumeRes.body.data).toMatchObject({
      conversationId: convId,
      status: 'ACTIVE',
    });

    await app.locals.conversationManager.waitForRun(convId);

    const afterResume = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(afterResume.body.data.conversation.status).toBe('COMPLETED');
    expect(afterResume.body.data.conversation.currentTurn).toBe(2);
    expect(afterResume.body.data.conversation.messages).toHaveLength(2);
    expect(afterResume.body.data.conversation.messages.map((m) => m.turnNumber)).toEqual([1, 2]);

    // Scenario 18: 3rd rate-limited start/resume call hits 429 RATE_LIMIT_EXCEEDED
    const rateLimited = await request(app)
      .post(`/api/v1/conversations/${convId}/resume`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('Phase 4F: lease recovery scheduler runs on startup, prevents duplicate workers & overlapping sweeps, and cleans up timers on stop()', async () => {
    let releaseFirstRun;
    const firstRunGate = new Promise((resolve) => {
      releaseFirstRun = resolve;
    });

    const recoverExpiredLeases = vi
      .fn()
      .mockImplementationOnce(async () => {
        await firstRunGate;
        return { stoppedRecovered: 0, failedRecovered: 1, totalRecovered: 1 };
      })
      .mockResolvedValue({ stoppedRecovered: 0, failedRecovered: 0, totalRecovered: 0 });

    const scheduler = createLeaseRecoveryScheduler({
      conversationManager: { recoverExpiredLeases },
      intervalMs: 25,
      logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    });

    // Start first sweep (paused on gate)
    const startPromise = scheduler.start();
    expect(scheduler.isRunning()).toBe(true);
    expect(scheduler.isInFlight()).toBe(true);

    // Calling start() twice does not start a duplicate recovery worker
    const duplicateStart = await scheduler.start();
    expect(duplicateStart.alreadyStarted).toBe(true);

    // Overlapping runOnce() while inFlight is skipped cleanly
    const overlapped = await scheduler.runOnce();
    expect(overlapped.skipped).toBe(true);
    expect(recoverExpiredLeases).toHaveBeenCalledTimes(1);

    // Release initial sweep
    releaseFirstRun();
    const startupResult = await startPromise;
    expect(startupResult.initial.totalRecovered).toBe(1);
    expect(scheduler.isInFlight()).toBe(false);

    // Stop clears interval cleanly
    scheduler.stop();
    expect(scheduler.isRunning()).toBe(false);
    const callsAfterStop = recoverExpiredLeases.mock.calls.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(recoverExpiredLeases.mock.calls.length).toBe(callsAfterStop);
  });
});
