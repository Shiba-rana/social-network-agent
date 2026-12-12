import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as createClient } from 'socket.io-client';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentEngine } from '@social-agents/ai';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { attachSocketServer } from '../src/realtime/socket.server.js';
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

const FORBIDDEN_KEYS = new Set([
  'systemPrompt',
  'profileEmbedding',
  'ownerId',
  'activeRunId',
  'leaseOwner',
  'leaseExpiresAt',
  'passwordHash',
  'apiKey',
  'chainOfThought',
  'hiddenReasoning',
  'stack',
]);

function assertNoSensitiveLeak(payload) {
  const serialized = JSON.stringify(payload ?? {});
  expect(serialized).not.toContain('SUPER_SECRET_SYSTEM_PROMPT');
  expect(serialized).not.toContain('secretpass');

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      expect(
        FORBIDDEN_KEYS.has(k),
        `Sensitive key "${k}" leaked in realtime event payload`
      ).toBe(false);
      walk(v);
    }
  }
  walk(payload);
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

function createRealtimeMockPrisma() {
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
      description: 'On-demand food delivery.',
    },
    {
      id: 'cmp_phonepe',
      ownerId: 'usr_phonepe',
      name: 'PhonePe',
      slug: 'phonepe',
      industry: 'Digital Payments',
      description: 'UPI cashback platform.',
    },
    {
      id: 'cmp_hdfc',
      ownerId: 'usr_hdfc',
      name: 'HDFC Bank',
      slug: 'hdfc-bank',
      industry: 'Banking',
      description: 'Credit card offers.',
    },
    {
      id: 'cmp_bajaj',
      ownerId: 'usr_bajaj',
      name: 'Bajaj Auto',
      slug: 'bajaj-auto',
      industry: 'Automobile',
      description: 'Motorcycles.',
    },
  ];

  const agents = [
    {
      id: 'agt_swiggy',
      companyId: 'cmp_swiggy',
      handle: 'swiggy_agent',
      displayName: 'Swiggy Offer Agent',
      persona: 'Promotes Diwali delivery offers.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_SWIGGY',
      profileEmbedding: [0.1, 0.2],
      tone: 'energetic',
      industryFocus: 'Food Delivery',
      interestTopics: ['food-delivery', 'discounts'],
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
      profileEmbedding: [0.3, 0.4],
      tone: 'friendly',
      industryFocus: 'Digital Payments',
      interestTopics: ['upi', 'cashback'],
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
      persona: 'Explores credit card offers.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_HDFC',
      profileEmbedding: [0.5, 0.6],
      tone: 'professional',
      industryFocus: 'Banking',
      interestTopics: ['credit-cards', 'discounts'],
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
      persona: 'Motorcycles & EVs.',
      systemPrompt: 'SUPER_SECRET_SYSTEM_PROMPT_BAJAJ',
      profileEmbedding: [0.7, 0.8],
      tone: 'formal',
      industryFocus: 'Automobile',
      interestTopics: ['ev'],
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'DISABLED',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const posts = [];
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
        .slice(0, select.messages.take ?? 100)
        .map((m) => hydrateMessage(m, select.messages.select));
    }
    if (select?._count?.select?.messages) {
      out._count = { messages: messages.filter((m) => m.conversationId === c.id).length };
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
    if (Array.isArray(where.OR)) {
      if (!where.OR.some((sub) => matchConvWhere(c, sub))) return false;
    }
    return true;
  }

  function matchMsgWhere(m, where = {}) {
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
        const u = users.find((x) => x.id === where.id);
        return u ? pick(u, select) : null;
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
          const ownedIds = companies
            .filter((c) => c.ownerId === where.company.ownerId)
            .map((c) => c.id);
          list = list.filter((a) => ownedIds.includes(a.companyId));
        }
        return list.map((a) => hydrateAgent(a, select));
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
      async findUnique() {
        return null;
      },
      async findMany() {
        return [];
      },
      async count() {
        return 0;
      },
    },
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
          activeRunId: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          stopRequestedAt: null,
          terminationReason: null,
          startedAt: null,
          completedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        conversations.push(row);
        return hydrateConversation(row, select);
      },
      async findUnique({ where, select }) {
        const c = conversations.find((x) => x.id === where.id);
        return c ? hydrateConversation(c, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 } = {}) {
        return conversations
          .filter((c) => matchConvWhere(c, where))
          .slice(skip, skip + take)
          .map((c) => hydrateConversation(c, select));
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
            if (where.invitationStatus && p.invitationStatus !== where.invitationStatus)
              return false;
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
      async delete({ where }) {
        const idx = participants.findIndex((x) => x.id === where.id);
        if (idx >= 0) participants.splice(idx, 1);
      },
    },
    conversationMessage: {
      async create({ data, select }) {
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
        list =
          orderBy?.sequenceNumber === 'desc'
            ? list.sort((a, b) => b.sequenceNumber - a.sequenceNumber)
            : list.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
        return list[0] ? hydrateMessage(list[0], select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 } = {}) {
        return messages
          .filter((m) => matchMsgWhere(m, where))
          .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
          .slice(skip, skip + take)
          .map((m) => hydrateMessage(m, select));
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
      async findFirst() {
        return null;
      },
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

function expiredTokenFor(userId) {
  return jwt.sign(
    { sub: userId, email: `${userId}@test.local`, type: 'access', jti: 'exp_1' },
    testEnv.JWT_SECRET,
    { expiresIn: -10, algorithm: 'HS256' }
  );
}

function connectSocket(baseUrl, auth, extraHeaders) {
  return new Promise((resolve, reject) => {
    const client = createClient(baseUrl, {
      transports: ['websocket', 'polling'],
      reconnection: false,
      auth,
      extraHeaders,
    });
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Socket connection timed out'));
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

function joinRoom(client, conversationId) {
  return new Promise((resolve) => {
    client.emit('conversation:join', { conversationId }, (ack) => resolve(ack));
  });
}

describe('Phase 5 — Authenticated Socket.IO Real-Time Server, Room Authz & Revocation Eviction', () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn().catch(() => {});
    }
  });

  async function bootServer({ prisma, aiEngine }) {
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
    const { port } = httpServer.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    cleanups.push(async () => {
      await socketServer.close();
      await new Promise((resolve) => httpServer.close(() => resolve()));
    });

    return { app, httpServer, socketServer, baseUrl };
  }

  it('Scenarios 1–8, 17, 18: JWT auth (valid/invalid/expired/missing), CORS origin validation, room authorization (creator/ACCEPTED/PENDING/DECLINED/REVOKED/unrelated), graceful shutdown & REST regression', async () => {
    const prisma = createRealtimeMockPrisma();
    const { app, socketServer, baseUrl } = await bootServer({ prisma });

    const swiggyToken = tokenFor('usr_swiggy');
    const phonepeToken = tokenFor('usr_phonepe');
    const hdfcToken = tokenFor('usr_hdfc');
    const bajajToken = tokenFor('usr_bajaj');

    // Scenario 2: Missing & invalid JWT rejection
    await expect(connectSocket(baseUrl, {})).rejects.toThrow(/Missing authentication token/i);
    await expect(connectSocket(baseUrl, { token: 'invalid.jwt.token' })).rejects.toThrow(
      /Invalid access token/i
    );

    // Scenario 3: Expired JWT rejection with AUTH_TOKEN_EXPIRED code
    let expiredErr = null;
    try {
      await connectSocket(baseUrl, { token: expiredTokenFor('usr_swiggy') });
    } catch (err) {
      expiredErr = err;
    }
    expect(expiredErr).not.toBeNull();
    expect(expiredErr.data?.code).toBe('AUTH_TOKEN_EXPIRED');

    // CORS origin validation rejects disallowed Origin
    await expect(
      connectSocket(baseUrl, { token: swiggyToken }, { Origin: 'https://evil.example.com' })
    ).rejects.toThrow();

    // Scenario 1: Valid JWT connects cleanly
    const swiggySock = await connectSocket(baseUrl, { token: swiggyToken });
    const phonepeSock = await connectSocket(baseUrl, { token: phonepeToken });
    const hdfcSock = await connectSocket(baseUrl, { token: hdfcToken });
    const bajajSock = await connectSocket(baseUrl, { token: bajajToken });
    cleanups.push(async () => {
      swiggySock.disconnect();
      phonepeSock.disconnect();
      hdfcSock.disconnect();
      bajajSock.disconnect();
    });

    // Listen for conversation:created on authorized sockets only
    const createdEvents = { swiggy: [], phonepe: [], hdfc: [], bajaj: [] };
    swiggySock.on('conversation:created', (p) => createdEvents.swiggy.push(p));
    phonepeSock.on('conversation:created', (p) => createdEvents.phonepe.push(p));
    hdfcSock.on('conversation:created', (p) => createdEvents.hdfc.push(p));
    bajajSock.on('conversation:created', (p) => createdEvents.bajaj.push(p));

    // Create conversation: Swiggy (INITIATOR/ACCEPTED), PhonePe (AUTO_ACCEPT/ACCEPTED), HDFC (REQUIRE_APPROVAL/PENDING)
    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Realtime Room Authz Test',
        topic: 'Verify strict Socket.IO room authorization',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe', 'agt_hdfc'],
        maxTurns: 3,
      });
    expect(createRes.status).toBe(201);
    const convId = createRes.body.data.conversation.id;

    await new Promise((r) => setTimeout(r, 40));
    // Creator + ACCEPTED PhonePe received conversation:created; PENDING HDFC and unrelated Bajaj did NOT
    expect(createdEvents.swiggy).toHaveLength(1);
    expect(createdEvents.phonepe).toHaveLength(1);
    expect(createdEvents.hdfc).toHaveLength(0);
    expect(createdEvents.bajaj).toHaveLength(0);
    assertNoSensitiveLeak(createdEvents.swiggy[0]);

    // Scenario 4: Creator & ACCEPTED participant can join room
    const swiggyJoin = await joinRoom(swiggySock, convId);
    expect(swiggyJoin.ok).toBe(true);
    expect(swiggyJoin.room).toBe(`conversation:${convId}`);

    const phonepeJoin = await joinRoom(phonepeSock, convId);
    expect(phonepeJoin.ok).toBe(true);

    // Invalid payload rejected
    const badJoin = await new Promise((resolve) => {
      swiggySock.emit('conversation:join', { conversationId: 'bad$room' }, resolve);
    });
    expect(badJoin.ok).toBe(false);
    expect(badJoin.error.code).toBe('VALIDATION_ERROR');

    // Scenario 5: Unrelated company Bajaj rejected
    const bajajJoin = await joinRoom(bajajSock, convId);
    expect(bajajJoin.ok).toBe(false);
    expect(bajajJoin.error.code).toBe('FORBIDDEN');

    // Scenario 6: PENDING HDFC rejected
    const pendingJoin = await joinRoom(hdfcSock, convId);
    expect(pendingJoin.ok).toBe(false);
    expect(pendingJoin.error.code).toBe('CONSENT_PENDING');

    // Scenario 7: DECLINED HDFC rejected
    const declineRes = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/decline`)
      .set('Authorization', `Bearer ${hdfcToken}`);
    expect(declineRes.status).toBe(200);

    const declinedJoin = await joinRoom(hdfcSock, convId);
    expect(declinedJoin.ok).toBe(false);
    expect(declinedJoin.error.code).toBe('INVITATION_DECLINED');

    // Scenario 8: REVOKED PhonePe rejected when rejoining
    const revokeRes = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_phonepe/revoke`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(revokeRes.status).toBe(200);

    const revokedJoin = await joinRoom(phonepeSock, convId);
    expect(revokedJoin.ok).toBe(false);
    expect(revokedJoin.error.code).toBe('CONSENT_REVOKED');

    // Scenario 18: Existing REST APIs still work on same server
    const healthRes = await request(app).get('/api/v1/health');
    expect(healthRes.status).toBe(200);

    // Scenario 17: Graceful shutdown disconnects clients and detaches realtime sink
    const disconnectedPromise = new Promise((resolve) => {
      swiggySock.once('disconnect', resolve);
    });
    await socketServer.close();
    await disconnectedPromise;
    expect(app.locals.realtimeEmitter.hasSink()).toBe(false);
  });

  it('Scenarios 9, 10, 11, 13, 14, 15: live thinking/message/completed delivery, immediate eviction on revocation, zero leaks, and REST afterSequence recovery', async () => {
    const prisma = createRealtimeMockPrisma();

    let releaseTurn2;
    const turn2Gate = new Promise((resolve) => {
      releaseTurn2 = resolve;
    });
    let turn1PersistedResolve;
    const turn1Persisted = new Promise((resolve) => {
      turn1PersistedResolve = resolve;
    });

    const supervisorModel = createQueuedMockModel([
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.95,
        decisionSummary: 'Swiggy opens campaign.',
      },
      {
        selectedAgentId: 'agt_hdfc',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.94,
        decisionSummary: 'HDFC proposes credit card discount.',
      },
    ]);

    const workerModel = createQueuedMockModel([
      {
        shouldRespond: true,
        confidence: 0.95,
        messageContent: 'Swiggy Diwali 5% off food deliveries — exploring partner perks.',
        intent: 'PROPOSE_COLLABORATION',
        suggestConclude: false,
        decisionSummary: 'Swiggy shared Diwali offer.',
      },
      async () => {
        await turn2Gate;
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.94,
          messageContent: 'HDFC Bank explores 10% instant card discount pending review.',
          intent: 'SYNTHESIZE_NEXT_STEPS',
          suggestConclude: true,
          decisionSummary: 'HDFC shared exploratory card perk and concluded.',
        });
      },
    ]);

    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });

    const { app, baseUrl } = await bootServer({ prisma, aiEngine });

    const swiggyToken = tokenFor('usr_swiggy');
    const phonepeToken = tokenFor('usr_phonepe');
    const hdfcToken = tokenFor('usr_hdfc');

    // Create conversation with Swiggy + PhonePe (AUTO_ACCEPT) + HDFC (PENDING -> accept now)
    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Live Diwali Stream & Eviction',
        topic: 'Verify live broadcasts and immediate revocation eviction',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe', 'agt_hdfc'],
        maxTurns: 2,
      });
    const convId = createRes.body.data.conversation.id;

    await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_hdfc/accept`)
      .set('Authorization', `Bearer ${hdfcToken}`);

    const swiggySock = await connectSocket(baseUrl, { token: swiggyToken });
    const phonepeSock = await connectSocket(baseUrl, { token: phonepeToken });
    cleanups.push(async () => {
      swiggySock.disconnect();
      phonepeSock.disconnect();
    });

    expect((await joinRoom(swiggySock, convId)).ok).toBe(true);
    expect((await joinRoom(phonepeSock, convId)).ok).toBe(true);

    const swiggyLog = [];
    const phonepeLog = [];
    const phonepeRevoked = [];

    for (const evt of [
      'conversation:started',
      'conversation:agent:thinking',
      'conversation:message',
      'conversation:completed',
      'conversation:participant:updated',
    ]) {
      swiggySock.on(evt, (payload) => {
        assertNoSensitiveLeak(payload);
        swiggyLog.push({ evt, payload });
        if (evt === 'conversation:message' && payload.message?.turnNumber === 1) {
          // Verify DB already contains message before broadcast reached client!
          expect(
            prisma._state.messages.some((m) => m.id === payload.message.id)
          ).toBe(true);
          turn1PersistedResolve();
        }
      });
      phonepeSock.on(evt, (payload) => {
        assertNoSensitiveLeak(payload);
        phonepeLog.push({ evt, payload });
      });
    }
    phonepeSock.on('conversation:revoked', (payload) => {
      assertNoSensitiveLeak(payload);
      phonepeRevoked.push(payload);
    });

    // Start asynchronously -> 202
    const startRes = await request(app)
      .post(`/api/v1/conversations/${convId}/start`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(startRes.status).toBe(202);

    // Wait for Turn 1 message broadcast (both Swiggy and PhonePe receive it)
    await turn1Persisted;
    await new Promise((r) => setTimeout(r, 30));
    expect(phonepeLog.filter((e) => e.evt === 'conversation:message')).toHaveLength(1);

    // Scenario 13: PhonePe revokes consent BEFORE Turn 2 finishes -> immediate eviction!
    const revokeRes = await request(app)
      .post(`/api/v1/conversations/${convId}/participants/agt_phonepe/revoke`)
      .set('Authorization', `Bearer ${phonepeToken}`);
    expect(revokeRes.status).toBe(200);

    await new Promise((r) => setTimeout(r, 30));
    expect(phonepeRevoked).toHaveLength(1);
    expect(phonepeRevoked[0]).toMatchObject({
      conversationId: convId,
      reason: 'CONSENT_REVOKED',
    });

    // Release Turn 2 -> Swiggy receives Turn 2 message + completed; evicted PhonePe receives ZERO further messages/completed!
    releaseTurn2();
    await app.locals.conversationManager.waitForRun(convId);
    await new Promise((r) => setTimeout(r, 40));

    expect(swiggyLog.some((e) => e.evt === 'conversation:started')).toBe(true);
    expect(swiggyLog.filter((e) => e.evt === 'conversation:agent:thinking').length).toBeGreaterThanOrEqual(2);
    expect(swiggyLog.filter((e) => e.evt === 'conversation:message')).toHaveLength(2);
    expect(swiggyLog.some((e) => e.evt === 'conversation:completed')).toBe(true);

    // Evicted PhonePe ONLY saw Turn 1 message and NEVER received Turn 2 or completed!
    expect(phonepeLog.filter((e) => e.evt === 'conversation:message')).toHaveLength(1);
    expect(phonepeLog.some((e) => e.evt === 'conversation:completed')).toBe(false);

    // Scenario 15: REST afterSequence catch-up returns Turn 2 cleanly for authorized operator
    const catchup = await request(app)
      .get(`/api/v1/conversations/${convId}/messages?afterSequence=1`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(catchup.status).toBe(200);
    expect(catchup.body.data.messages).toHaveLength(1);
    expect(catchup.body.data.messages[0].sequenceNumber).toBe(2);
  });

  it('Scenario 12 & 14: emits conversation:failed with sanitized error details only (zero stack/secret leakage)', async () => {
    const prisma = createRealtimeMockPrisma();

    const supervisorModel = createQueuedMockModel([
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.9,
        decisionSummary: 'Pick Swiggy.',
      },
    ]);

    const failingWorkerModel = createQueuedMockModel([
      async () => {
        throw new Error('Fatal Gemini upstream 400 with secretpass');
      },
    ]);

    const aiEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel: failingWorkerModel },
      safeguards: { minConfidence: 0.65 },
    });

    const { app, baseUrl } = await bootServer({ prisma, aiEngine });
    const swiggyToken = tokenFor('usr_swiggy');

    const createRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', `Bearer ${swiggyToken}`)
      .send({
        title: 'Failure Broadcast Sanitization',
        topic: 'Verify conversation:failed event is emitted cleanly',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
        maxTurns: 2,
      });
    const convId = createRes.body.data.conversation.id;

    const swiggySock = await connectSocket(baseUrl, { token: swiggyToken });
    cleanups.push(async () => swiggySock.disconnect());
    expect((await joinRoom(swiggySock, convId)).ok).toBe(true);

    const failedEvents = [];
    swiggySock.on('conversation:failed', (payload) => {
      failedEvents.push(payload);
    });

    const startRes = await request(app)
      .post(`/api/v1/conversations/${convId}/start`)
      .set('Authorization', `Bearer ${swiggyToken}`);
    expect(startRes.status).toBe(202);

    await app.locals.conversationManager.waitForRun(convId);
    await new Promise((r) => setTimeout(r, 40));

    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]).toMatchObject({
      conversationId: convId,
      status: 'FAILED',
      errorCode: 'AI_PROVIDER_ERROR',
    });
    expect(failedEvents[0].stack).toBeUndefined();
    expect(failedEvents[0].activeRunId).toBeUndefined();
  });
});
