import crypto from 'node:crypto';
import http from 'node:http';
import { io as createClient } from 'socket.io-client';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentEngine } from '@social-agents/ai';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createConversationManagerService } from '../src/modules/conversations/conversation-manager.service.js';
import { createConversationsService } from '../src/modules/conversations/conversations.service.js';
import { attachSocketServer } from '../src/realtime/socket.server.js';
import { hashToken, signAccessToken, signRefreshToken } from '../src/utils/jwt.js';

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

function createSecurityAuditPrisma() {
  const users = [
    { id: 'usr_swiggy', email: 'ops@swiggy.test', fullName: 'Swiggy Ops', passwordHash: 'h1', createdAt: new Date() },
    { id: 'usr_phonepe', email: 'ops@phonepe.test', fullName: 'PhonePe Ops', passwordHash: 'h2', createdAt: new Date() },
    { id: 'usr_hdfc', email: 'ops@hdfc.test', fullName: 'HDFC Ops', passwordHash: 'h3', createdAt: new Date() },
    { id: 'usr_bajaj', email: 'ops@bajaj.test', fullName: 'Bajaj Ops', passwordHash: 'h4', createdAt: new Date() },
  ];

  const companies = [
    { id: 'cmp_swiggy', ownerId: 'usr_swiggy', name: 'Swiggy', slug: 'swiggy', industry: 'Food Delivery', description: 'Food delivery.' },
    { id: 'cmp_phonepe', ownerId: 'usr_phonepe', name: 'PhonePe', slug: 'phonepe', industry: 'Digital Payments', description: 'UPI.' },
    { id: 'cmp_hdfc', ownerId: 'usr_hdfc', name: 'HDFC Bank', slug: 'hdfc-bank', industry: 'Banking', description: 'Cards.' },
    { id: 'cmp_bajaj', ownerId: 'usr_bajaj', name: 'Bajaj Auto', slug: 'bajaj-auto', industry: 'Automobile', description: 'Auto.' },
  ];

  const agents = [
    {
      id: 'agt_swiggy', companyId: 'cmp_swiggy', handle: 'swiggy_agent', displayName: 'Swiggy Agent',
      persona: 'Swiggy offers.', systemPrompt: 'SECRET_PROMPT_SWIGGY', profileEmbedding: [0.1],
      tone: 'concise', industryFocus: 'Food Delivery', interestTopics: ['food-delivery'],
      autonomyMode: 'AUTONOMOUS', externalConversationPolicy: 'AUTO_ACCEPT', isActive: true,
      lastRunAt: null, createdAt: new Date(), updatedAt: new Date(),
    },
    {
      id: 'agt_phonepe', companyId: 'cmp_phonepe', handle: 'phonepe_agent', displayName: 'PhonePe Agent',
      persona: 'PhonePe UPI.', systemPrompt: 'SECRET_PROMPT_PHONEPE', profileEmbedding: [0.2],
      tone: 'friendly', industryFocus: 'Digital Payments', interestTopics: ['upi'],
      autonomyMode: 'AUTONOMOUS', externalConversationPolicy: 'AUTO_ACCEPT', isActive: true,
      lastRunAt: null, createdAt: new Date(), updatedAt: new Date(),
    },
    {
      id: 'agt_hdfc', companyId: 'cmp_hdfc', handle: 'hdfc_agent', displayName: 'HDFC Agent',
      persona: 'HDFC Cards.', systemPrompt: 'SECRET_PROMPT_HDFC', profileEmbedding: [0.3],
      tone: 'professional', industryFocus: 'Banking', interestTopics: ['credit-cards'],
      autonomyMode: 'ASSISTED', externalConversationPolicy: 'REQUIRE_APPROVAL', isActive: true,
      lastRunAt: null, createdAt: new Date(), updatedAt: new Date(),
    },
    {
      id: 'agt_bajaj', companyId: 'cmp_bajaj', handle: 'bajaj_agent', displayName: 'Bajaj Agent',
      persona: 'Bajaj EV.', systemPrompt: 'SECRET_PROMPT_BAJAJ', profileEmbedding: [0.4],
      tone: 'formal', industryFocus: 'Automobile', interestTopics: ['ev'],
      autonomyMode: 'AUTONOMOUS', externalConversationPolicy: 'DISABLED', isActive: true,
      lastRunAt: null, createdAt: new Date(), updatedAt: new Date(),
    },
  ];

  const refreshTokens = [];
  const conversations = [];
  const participants = [];
  const messages = [];
  const notifications = [];
  const runLogs = [];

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
    if (select?.sourcePost) out.sourcePost = null;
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
        .map((m) => hydrateMessage(m, select.messages.select));
    }
    if (select?._count?.select?.messages) {
      out._count = { messages: messages.filter((m) => m.conversationId === c.id).length };
    }
    return out;
  }

  function matchConvWhere(c, where = {}) {
    if (where.id !== undefined && c.id !== where.id) return false;
    if (where.createdByUserId !== undefined && c.createdByUserId !== where.createdByUserId) return false;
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
      const ok = list.some((p) => {
        if (typeof some.agentId === 'string') return p.agentId === some.agentId;
        if (Array.isArray(some.agentId?.in)) return some.agentId.in.includes(p.agentId);
        return true;
      });
      if (!ok) return false;
    }
    if (Array.isArray(where.OR)) {
      if (!where.OR.some((sub) => matchConvWhere(c, sub))) return false;
    }
    return true;
  }

  function matchMsgWhere(m, where = {}) {
    if (where.conversationId !== undefined && m.conversationId !== where.conversationId) return false;
    if (where.senderType !== undefined && m.senderType !== where.senderType) return false;
    if (where.dedupeHash !== undefined && m.dedupeHash !== where.dedupeHash) return false;
    if (where.sequenceNumber?.gt !== undefined && !(m.sequenceNumber > where.sequenceNumber.gt)) return false;
    if (where.createdAt?.lte !== undefined && !(m.createdAt <= where.createdAt.lte)) return false;
    return true;
  }

  function matchRefreshWhere(rt, where = {}) {
    if (where.userId !== undefined && rt.userId !== where.userId) return false;
    if (where.tokenHash !== undefined && rt.tokenHash !== where.tokenHash) return false;
    if (where.revokedAt === null && rt.revokedAt !== null) return false;
    if (where.expiresAt?.gt && !(rt.expiresAt > where.expiresAt.gt)) return false;
    return true;
  }

  const client = {
    _state: { users, companies, agents, refreshTokens, conversations, participants, messages, notifications, runLogs },
    async $transaction(fn) {
      return fn(client);
    },
    user: {
      async findUnique({ where, select }) {
        const u = users.find((x) => x.id === where.id || x.email === where.email);
        return u ? pick(u, select) : null;
      },
    },
    refreshToken: {
      async create({ data }) {
        const row = { id: `rt_${refreshTokens.length + 1}`, revokedAt: null, ...data };
        refreshTokens.push(row);
        return row;
      },
      async findUnique({ where, select }) {
        const rt = refreshTokens.find((x) => x.tokenHash === where.tokenHash);
        return rt ? pick(rt, select) : null;
      },
      async count({ where = {} } = {}) {
        return refreshTokens.filter((rt) => matchRefreshWhere(rt, where)).length;
      },
      async updateMany({ where = {}, data }) {
        const matched = refreshTokens.filter((rt) => matchRefreshWhere(rt, where));
        for (const rt of matched) Object.assign(rt, data);
        return { count: matched.length };
      },
    },
    agentProfile: {
      async findUnique({ where, select }) {
        const a = agents.find((x) => x.id === where.id);
        return hydrateAgent(a, select);
      },
      async findMany({ where = {}, select } = {}) {
        let list = [...agents];
        if (where.id?.in) list = list.filter((a) => where.id.in.includes(a.id));
        if (where.company?.ownerId) {
          const ownedIds = companies.filter((c) => c.ownerId === where.company.ownerId).map((c) => c.id);
          list = list.filter((a) => ownedIds.includes(a.companyId));
        }
        return list.map((a) => hydrateAgent(a, select));
      },
      async update({ where, data, select }) {
        const a = agents.find((x) => x.id === where.id);
        Object.assign(a, data, { updatedAt: new Date() });
        return hydrateAgent(a, select);
      },
    },
    post: { async findUnique() { return null; } },
    conversation: {
      async create({ data, select }) {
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
          activeRunId: null, leaseOwner: null, leaseExpiresAt: null,
          stopRequestedAt: null, terminationReason: null,
          startedAt: null, completedAt: null,
          createdAt: new Date(), updatedAt: new Date(),
        };
        conversations.push(row);
        return hydrateConversation(row, select);
      },
      async findUnique({ where, select }) {
        const c = conversations.find((x) => x.id === where.id);
        return c ? hydrateConversation(c, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 } = {}) {
        return conversations.filter((c) => matchConvWhere(c, where)).slice(skip, skip + take).map((c) => hydrateConversation(c, select));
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
        return hydrateConversation(c, select);
      },
      async updateMany({ where = {}, data }) {
        const matched = conversations.filter((c) => matchConvWhere(c, where));
        for (const c of matched) Object.assign(c, data, { updatedAt: new Date() });
        return { count: matched.length };
      },
    },
    conversationParticipant: {
      async create({ data, select }) {
        if (participants.some((p) => p.conversationId === data.conversationId && p.agentId === data.agentId)) {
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
          turnCount: 0, lastSpokeAt: null, joinedAt: new Date(),
        };
        participants.push(row);
        return hydrateParticipant(row, select);
      },
      async findUnique({ where, select }) {
        const p = where.id
          ? participants.find((x) => x.id === where.id)
          : participants.find(
              (x) =>
                x.conversationId === where.conversationId_agentId.conversationId &&
                x.agentId === where.conversationId_agentId.agentId
            );
        return p ? hydrateParticipant(p, select) : null;
      },
      async findMany({ where = {}, select } = {}) {
        return participants
          .filter((p) => {
            if (where.conversationId && p.conversationId !== where.conversationId) return false;
            if (where.invitationStatus && p.invitationStatus !== where.invitationStatus) return false;
            return true;
          })
          .map((p) => hydrateParticipant(p, select));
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
      async updateMany({ where = {}, data }) {
        const matched = participants.filter((p) => {
          if (where.id !== undefined && p.id !== where.id) return false;
          if (where.invitationStatus !== undefined && p.invitationStatus !== where.invitationStatus) return false;
          return true;
        });
        for (const p of matched) Object.assign(p, data);
        return { count: matched.length };
      },
      async delete({ where }) {
        const idx = participants.findIndex((x) => x.id === where.id);
        if (idx >= 0) participants.splice(idx, 1);
      },
    },
    conversationMessage: {
      async create({ data, select }) {
        if (data.dedupeHash && messages.some((m) => m.conversationId === data.conversationId && m.dedupeHash === data.dedupeHash)) {
          const err = new Error('Unique constraint failed');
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
        let list = messages.filter((m) => matchMsgWhere(m, where));
        list = orderBy?.sequenceNumber === 'desc'
          ? list.sort((a, b) => b.sequenceNumber - a.sequenceNumber)
          : list.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
        return list[0] ? hydrateMessage(list[0], select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 } = {}) {
        return messages.filter((m) => matchMsgWhere(m, where)).sort((a, b) => a.sequenceNumber - b.sequenceNumber).slice(skip, skip + take).map((m) => hydrateMessage(m, select));
      },
      async count({ where = {} } = {}) {
        return messages.filter((m) => matchMsgWhere(m, where)).length;
      },
    },
    notification: {
      async create({ data, select }) {
        const row = { id: `ntf_${notifications.length + 1}`, ...data, createdAt: new Date() };
        notifications.push(row);
        return pick(row, select);
      },
      async findFirst() { return null; },
    },
    agentRunLog: {
      async create({ data, select }) {
        const row = { id: `arl_${runLogs.length + 1}`, ...data, createdAt: new Date() };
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
  return signAccessToken({ id: userId, email: `${userId}@test.local` }, testEnv).token;
}

function connectSocket(baseUrl, auth) {
  return new Promise((resolve, reject) => {
    const client = createClient(baseUrl, {
      transports: ['websocket', 'polling'],
      reconnection: false,
      auth,
    });
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Socket connect timed out'));
    }, 5_000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      client.disconnect();
      reject(err);
    });
  });
}

describe('Phase 7 — Security, Authorization, Concurrency & Realtime Audit Suite', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn().catch(() => {});
    }
  });

  it('Sections 1, 3, 7: blocks IDOR, SQLi, oversized/malformed payloads, concurrent invite/accept-decline races, and concurrent multi-worker resume races', async () => {
    const prisma = createSecurityAuditPrisma();

    let releaseTurn;
    const turnGate = new Promise((resolve) => {
      releaseTurn = resolve;
    });

    const supModel = createQueuedMockModel([
      { selectedAgentId: 'agt_swiggy', shouldContinue: true, shouldConclude: false, confidence: 0.9, decisionSummary: 'Pick Swiggy.' },
    ]);
    const workerModel = createQueuedMockModel([
      async () => {
        await turnGate;
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.92,
          messageContent: 'Swiggy resumed safely with non-binding Diwali offer outline.',
          intent: 'PROPOSE_COLLABORATION',
          suggestConclude: true,
          decisionSummary: 'Resumed turn.',
        });
      },
    ]);
    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: supModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });

    const app = createApp({
      env: testEnv,
      prisma,
      aiEngine,
      conversationManagerOptions: { turnDelayMs: 0 },
    });

    const swiggyToken = tokenFor('usr_swiggy');
    const hdfcToken = tokenFor('usr_hdfc');
    const bajajToken = tokenFor('usr_bajaj');

    // Section 7: SQL injection in path/query params rejected cleanly by Zod (400)
    const sqliId = await request(app)
      .get("/api/v1/conversations/' OR 1=1--")
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(sqliId.status).toBe(400);

    const sqliQuery = await request(app)
      .get('/api/v1/conversations?agentId=agt_1;DROP TABLE users')
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(sqliQuery.status).toBe(400);

    // Section 7: Oversized payload (> 100kb) rejected with 413 PAYLOAD_TOO_LARGE
    const hugeBody = {
      title: 'Oversized',
      topic: 'A'.repeat(130_000),
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
    };
    const oversized = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send(hugeBody);
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Section 7: Malformed JSON -> 400 INVALID_JSON
    const badJson = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .set('Content-Type', 'application/json')
      .send('{ "title": ');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('INVALID_JSON');

    // Section 1: IDOR via ?agentId filter for another company's agent -> 403
    const idorFilter = await request(app)
      .get('/api/v1/conversations?agentId=agt_swiggy')
      .set('Authorization', `Bearer ${bajajToken}`);
    expect(idorFilter.status).toBe(403);

    // Create conversation
    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Concurrency & Race Security Test',
        topic: 'Test concurrent invites, accept/decline races, and simultaneous resumes',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 3,
      });
    expect(createRes.status).toBe(201);
    const convId = createRes.body.data.conversation.id;

    // Section 3: Concurrent participant invitations for the same agent -> exactly 1x 201, 1x 409 (never 500)
    const [invA, invB] = await Promise.all([
      request(app)
        .post(`/api/v1/conversations/${convId}/participants`)
        .set('Authorization', `Bearer ${swiggyToken}`)
        .send({ agentId: 'agt_hdfc' }),
      request(app)
        .post(`/api/v1/conversations/${convId}/participants`)
        .set('Authorization', `Bearer ${swiggyToken}`)
        .send({ agentId: 'agt_hdfc' }),
    ]);
    expect([invA.status, invB.status].sort((a, b) => a - b)).toEqual([201, 409]);

    // Section 3: Concurrent accept AND decline on the same PENDING participant -> exactly 1x 200, 1x 409!
    const [accRes, decRes] = await Promise.all([
      request(app)
        .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/accept`)
        .set('Authorization', `Bearer ${hdfcToken}`),
      request(app)
        .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/decline`)
        .set('Authorization', `Bearer ${hdfcToken}`),
    ]);
    expect([accRes.status, decRes.status].sort((a, b) => a - b)).toEqual([200, 409]);

    // Section 3: Simultaneous POST /resume requests on a STOPPED conversation -> 1x 202, 1x 409
    const rawConv = prisma._state.conversations.find((c) => c.id === convId);
    rawConv.status = 'STOPPED';

    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/v1/conversations/${convId}/resume`)
        .set('Authorization', `Bearer ${swiggyToken}`),
      request(app)
        .post(`/api/v1/conversations/${convId}/resume`)
        .set('Authorization', `Bearer ${swiggyToken}`),
    ]);
    expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([202, 409]);

    // Multiple distinct ConversationManager workers cannot acquire the already-leased conversation
    const secondWorker = createConversationManagerService({
      prisma,
      conversationsService: createConversationsService({ prisma }),
      getEngine: () => aiEngine,
      workerId: 'worker-node-2',
      turnDelayMs: 0,
    });
    await expect(
      secondWorker.resumeConversation(convId, 'usr_swiggy')
    ).rejects.toThrow(/cannot be resumed|already active/i);

    releaseTurn();
    await app.locals.conversationManager.waitForRun(convId);
  });

  it('Sections 2 & 4: mid-execution agent deactivation blocks persistence, stop survives restart recovery, and recovery never silently restarts stopped conversations', async () => {
    const prisma = createSecurityAuditPrisma();
    const convService = createConversationsService({ prisma });

    const created = await convService.createConversation('usr_swiggy', {
      title: 'Live Deactivation & Restart Recovery',
      topic: 'Verify mid-turn deactivation and server restart stop preservation',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 4,
    });

    // Deactivate PhonePe right as PhonePe finishes generating Turn 1 -> message must NOT persist!
    const supModel = createQueuedMockModel([
      { selectedAgentId: 'agt_phonepe', shouldContinue: true, shouldConclude: false, confidence: 0.9, decisionSummary: 'Pick PhonePe.' },
    ]);
    const workerModel = createQueuedMockModel([
      async () => {
        const phonepe = prisma._state.agents.find((a) => a.id === 'agt_phonepe');
        phonepe.isActive = false;
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.94,
          messageContent: 'MUST NOT PERSIST BECAUSE AGENT WAS DEACTIVATED MID-TURN',
          intent: 'PROPOSE_COLLABORATION',
          suggestConclude: false,
          decisionSummary: 'Blocked after deactivation.',
        });
      },
    ]);

    const engine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: supModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });
    const manager = createConversationManagerService({
      prisma,
      conversationsService: convService,
      getEngine: () => engine,
      turnDelayMs: 0,
    });

    const runResult = await manager.startConversation(created.id, 'usr_swiggy', {
      awaitCompletion: true,
    });

    // Deactivated agent message was dropped, and loop terminated cleanly because < 2 active eligible agents remained
    expect(runResult.outcome.status).toBe('COMPLETED');
    expect(runResult.outcome.terminationReason).toBe('INSUFFICIENT_ELIGIBLE_PARTICIPANTS');
    expect(prisma._state.messages).toHaveLength(0);

    // Section 4: Simulated server crash after stopRequestedAt was set -> recovery transitions to STOPPED and never restarts
    const crashedStopped = await convService.createConversation('usr_swiggy', {
      title: 'Crashed With Stop Signal',
      topic: 'Stop signal must survive server restart',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_swiggy'], // wait: need valid peer, reactivate PhonePe first
      maxTurns: 3,
    }).catch(async () => {
      prisma._state.agents.find((a) => a.id === 'agt_phonepe').isActive = true;
      return convService.createConversation('usr_swiggy', {
        title: 'Crashed With Stop Signal',
        topic: 'Stop signal must survive server restart',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 3,
      });
    });

    const rawStopped = prisma._state.conversations.find((c) => c.id === crashedStopped.id);
    rawStopped.status = 'ACTIVE';
    rawStopped.activeRunId = 'crun_dead_worker';
    rawStopped.leaseOwner = 'dead-host';
    rawStopped.leaseExpiresAt = new Date(Date.now() - 10_000);
    rawStopped.stopRequestedAt = new Date(Date.now() - 5_000);

    const rec = await manager.recoverExpiredLeases();
    expect(rec.stoppedRecovered).toBe(1);
    expect(rawStopped.status).toBe('STOPPED');
    expect(rawStopped.terminationReason).toBe('STOPPED_BY_OPERATOR');
    expect(rawStopped.activeRunId).toBeNull();
    expect(manager.getActiveRunCount()).toBe(0);
  });

  it('Section 6: disconnects active Socket.IO sessions on logout, rejects revoked-session handshakes, and sanitizes conversation:failed errors', async () => {
    const prisma = createSecurityAuditPrisma();

    const supModel = createQueuedMockModel([
      { selectedAgentId: 'agt_swiggy', shouldContinue: true, shouldConclude: false, confidence: 0.9, decisionSummary: 'Pick Swiggy.' },
    ]);
    const failingWorker = createQueuedMockModel([
      async () => {
        throw new Error('Upstream https://internal.gemini.local?key=AIzaSySECRET123456789012345 failed');
      },
    ]);
    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: supModel, workerModel: failingWorker },
      safeguards: { minConfidence: 0.65 },
    });

    const app = createApp({
      env: testEnv,
      prisma,
      aiEngine,
      conversationManagerOptions: { turnDelayMs: 0 },
    });
    const httpServer = http.createServer(app);
    const socketServer = attachSocketServer(httpServer, {
      env: testEnv,
      prisma,
      realtimeEmitter: app.locals.realtimeEmitter,
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

    cleanups.push(async () => {
      await socketServer.close();
      await new Promise((resolve) => httpServer.close(() => resolve()));
    });

    // Seed an active refresh session for PhonePe, connect socket, then logout -> immediate disconnect + reconnect blocked!
    const phonepeRefresh = signRefreshToken({ userId: 'usr_phonepe' }, testEnv);
    await prisma.refreshToken.create({
      data: {
        userId: 'usr_phonepe',
        tokenHash: hashToken(phonepeRefresh.token),
        familyId: phonepeRefresh.familyId,
        expiresAt: phonepeRefresh.expiresAt,
      },
    });
    const phonepeAccess = tokenFor('usr_phonepe');
    const phonepeSock = await connectSocket(baseUrl, { token: phonepeAccess });
    cleanups.push(async () => phonepeSock.disconnect());

    const disconnectedPromise = new Promise((resolve) => {
      phonepeSock.once('disconnect', resolve);
    });

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: phonepeRefresh.token });
    expect(logoutRes.status).toBe(200);

    // Active Socket.IO client disconnected immediately upon session revocation
    await disconnectedPromise;

    // Reconnecting with the still-unexpired access JWT is now REJECTED with AUTH_SESSION_REVOKED
    let revokedErr = null;
    try {
      await connectSocket(baseUrl, { token: phonepeAccess });
    } catch (err) {
      revokedErr = err;
    }
    expect(revokedErr).not.toBeNull();
    expect(revokedErr.data?.code).toBe('AUTH_SESSION_REVOKED');

    // Verify conversation:failed NEVER leaks upstream URL or API key fragment!
    const swiggyToken = tokenFor('usr_swiggy');
    const swiggySock = await connectSocket(baseUrl, { token: swiggyToken });
    cleanups.push(async () => swiggySock.disconnect());

    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Sanitized Error Broadcast Test',
        topic: 'Verify upstream error string never leaks to clients or AgentRunLog',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 2,
      });
    const convId = createRes.body.data.conversation.id;

    await new Promise((resolve) => {
      swiggySock.emit('conversation:join', { conversationId: convId }, resolve);
    });

    const failedPayloads = [];
    swiggySock.on('conversation:failed', (p) => failedPayloads.push(p));

    const startRes = await request(app)
      .post(`/api/v1/conversations/${convId}/start`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(startRes.status).toBe(202);

    await app.locals.conversationManager.waitForRun(convId);
    await new Promise((r) => setTimeout(r, 40));

    expect(failedPayloads).toHaveLength(1);
    const serialized = JSON.stringify(failedPayloads[0]);
    expect(serialized).not.toContain('AIzaSy');
    expect(serialized).not.toContain('internal.gemini.local');
    expect(failedPayloads[0].errorMessage).toBe(
      'AI provider encountered an error while generating a response.'
    );

    // AgentRunLog also stores ONLY sanitized errorMessage
    expect(prisma._state.runLogs).toHaveLength(1);
    expect(prisma._state.runLogs[0].errorMessage).not.toContain('AIzaSy');
    expect(prisma._state.runLogs[0].errorMessage).not.toContain('internal.gemini.local');
  });
});
