import crypto from 'node:crypto';
import { createAgentEngine } from '@social-agents/ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import {
  createAgentsService,
  resolveExternalConversationPolicy,
} from '../src/modules/agents/agents.service.js';
import { createConversationManagerService } from '../src/modules/conversations/conversation-manager.service.js';
import { createConversationsService } from '../src/modules/conversations/conversations.service.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';

function createQueuedMockModel(responses) {
  let idx = 0;
  return new MockLanguageModelV3({
    doGenerate: async (options) => {
      const next = responses[Math.min(idx, responses.length - 1)];
      idx += 1;
      if (next instanceof Error) throw next;
      const text =
        typeof next === 'function'
          ? await next(options.abortSignal)
          : typeof next === 'string'
            ? next
            : JSON.stringify(next);
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 45, text: 45, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}

function createNoopToolDeps() {
  return {
    getAgentProfile: async () => null,
    getPostWithThread: async () => null,
    getRecentFeed: async () => [],
    publishComment: async () => {
      throw new Error('unused');
    },
    publishPost: async () => {
      throw new Error('unused');
    },
    getUnreadNotifications: async () => [],
    countAgentRepliesOnPost: async () => 0,
  };
}

/**
 * Full in-memory transactional Prisma test double supporting Conversation,
 * ConversationParticipant, ConversationMessage, AgentProfile, Company, Post,
 * Notification, and AgentRunLog with realistic unique constraints & atomic updateMany.
 */
function createConversationMockPrisma() {
  const companies = [
    {
      id: 'cmp_swiggy',
      ownerId: 'usr_swiggy',
      name: 'Swiggy',
      slug: 'swiggy',
      industry: 'Food Delivery',
      description: 'On-demand food delivery platform.',
    },
    {
      id: 'cmp_phonepe',
      ownerId: 'usr_phonepe',
      name: 'PhonePe',
      slug: 'phonepe',
      industry: 'Digital Payments',
      description: 'UPI digital payments & cashback platform.',
    },
    {
      id: 'cmp_hdfc',
      ownerId: 'usr_hdfc',
      name: 'HDFC Bank',
      slug: 'hdfc-bank',
      industry: 'Banking & Credit Cards',
      description: 'Consumer credit cards and merchant discounts.',
    },
    {
      id: 'cmp_bajaj',
      ownerId: 'usr_bajaj',
      name: 'Bajaj Auto',
      slug: 'bajaj-auto',
      industry: 'Automobile',
      description: 'Motorcycles and EVs.',
    },
  ];

  const agents = [
    {
      id: 'agt_swiggy',
      companyId: 'cmp_swiggy',
      handle: 'swiggy_agent',
      displayName: 'Swiggy Offer Agent',
      persona: 'Promotes Swiggy Diwali food delivery offers.',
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
      persona: 'Explores credit card instant discounts.',
      tone: 'professional, concise',
      industryFocus: 'Credit Cards',
      interestTopics: ['credit-cards', 'discounts', 'banking'],
      autonomyMode: 'ASSISTED',
      externalConversationPolicy: 'REQUIRE_APPROVAL',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_bajaj_disabled',
      companyId: 'cmp_bajaj',
      handle: 'bajaj_agent',
      displayName: 'Bajaj Mobility Agent',
      persona: 'Automobile updates.',
      tone: 'technical',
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
      companyId: 'cmp_phonepe',
      handle: 'phonepe_manual',
      displayName: 'PhonePe Manual Agent',
      persona: 'Human-only operator agent.',
      tone: 'formal',
      industryFocus: 'Payments',
      interestTopics: ['upi'],
      autonomyMode: 'MANUAL',
      externalConversationPolicy: 'DISABLED',
      isActive: true,
      lastRunAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'agt_inactive',
      companyId: 'cmp_phonepe',
      handle: 'phonepe_paused',
      displayName: 'PhonePe Paused Agent',
      persona: 'Paused agent.',
      tone: 'formal',
      industryFocus: 'Payments',
      interestTopics: ['upi'],
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'REQUIRE_APPROVAL',
      isActive: false,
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

  function matchMsgWhere(m, where = {}) {
    if (where.conversationId !== undefined && m.conversationId !== where.conversationId)
      return false;
    if (where.senderType !== undefined && m.senderType !== where.senderType) return false;
    if (where.dedupeHash !== undefined && m.dedupeHash !== where.dedupeHash) return false;
    if (where.sequenceNumber?.gt !== undefined && !(m.sequenceNumber > where.sequenceNumber.gt))
      return false;
    if (where.createdAt?.lte !== undefined && !(m.createdAt <= where.createdAt.lte)) return false;
    return true;
  }

  const db = {
    _state: { companies, agents, posts, conversations, participants, messages, notifications, runLogs },
    async $transaction(fn) {
      return fn(db);
    },
    agentProfile: {
      async findUnique({ where, select }) {
        const a = agents.find(
          (x) => (where.id && x.id === where.id) || (where.handle && x.handle === where.handle)
        );
        return a ? hydrateAgent(a, select) : null;
      },
      async findMany({ where = {}, select }) {
        return agents
          .filter((a) => {
            if (Array.isArray(where.id?.in) && !where.id.in.includes(a.id)) return false;
            if (where.company?.ownerId) {
              const c = companies.find((x) => x.id === a.companyId);
              if (!c || c.ownerId !== where.company.ownerId) return false;
            }
            return true;
          })
          .map((a) => hydrateAgent(a, select));
      },
      async create({ data, select }) {
        const created = {
          id: `agt_${crypto.randomBytes(4).toString('hex')}`,
          ...data,
          lastRunAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        agents.push(created);
        return hydrateAgent(created, select);
      },
      async update({ where, data, select }) {
        const a = agents.find((x) => x.id === where.id);
        if (!a) {
          const err = new Error('Not found');
          err.code = 'P2025';
          throw err;
        }
        Object.assign(a, data, { updatedAt: new Date() });
        return hydrateAgent(a, select);
      },
    },
    post: {
      async findUnique({ where, select }) {
        const p = posts.find((x) => x.id === where.id);
        return p ? pick(p, select) : null;
      },
    },
    conversation: {
      async create({ data, select }) {
        const created = {
          id: `cnv_${crypto.randomBytes(4).toString('hex')}`,
          sourcePostId: null,
          status: 'DRAFT',
          maxTurns: 5,
          currentTurn: 0,
          lastSequenceNumber: 0,
          activeRunId: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          stopRequestedAt: null,
          startedAt: null,
          completedAt: null,
          terminationReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        conversations.push(created);
        return hydrateConversation(created, select);
      },
      async findUnique({ where, select }) {
        const c = conversations.find((x) => x.id === where.id);
        return c ? hydrateConversation(c, select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 }) {
        return conversations
          .filter((c) => matchConvWhere(c, where))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(skip, skip + take)
          .map((c) => hydrateConversation(c, select));
      },
      async count({ where = {} }) {
        return conversations.filter((c) => matchConvWhere(c, where)).length;
      },
      async update({ where, data, select }) {
        const c = conversations.find((x) => x.id === where.id);
        if (!c) throw new Error('Not found');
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
      async updateMany({ where, data }) {
        let count = 0;
        for (const c of conversations) {
          if (matchConvWhere(c, where)) {
            Object.assign(c, data, { updatedAt: new Date() });
            count += 1;
          }
        }
        return { count };
      },
    },
    conversationParticipant: {
      async create({ data, select }) {
        if (
          participants.some(
            (p) => p.conversationId === data.conversationId && p.agentId === data.agentId
          )
        ) {
          const err = new Error('Unique constraint');
          err.code = 'P2002';
          throw err;
        }
        const created = {
          id: `cpr_${crypto.randomBytes(4).toString('hex')}`,
          role: 'PARTICIPANT',
          invitationStatus: 'PENDING',
          respondedByUserId: null,
          consentedAt: null,
          declinedAt: null,
          revokedAt: null,
          turnCount: 0,
          lastSpokeAt: null,
          joinedAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        participants.push(created);
        return hydrateParticipant(created, select);
      },
      async findUnique({ where, select }) {
        const p = where.conversationId_agentId
          ? participants.find(
              (x) =>
                x.conversationId === where.conversationId_agentId.conversationId &&
                x.agentId === where.conversationId_agentId.agentId
            )
          : participants.find((x) => x.id === where.id);
        return p ? hydrateParticipant(p, select) : null;
      },
      async findMany({ where = {}, select }) {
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
        if (!p) throw new Error('Not found');
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && typeof v.increment === 'number') {
            p[k] = (p[k] ?? 0) + v.increment;
          } else {
            p[k] = v;
          }
        }
        p.updatedAt = new Date();
        return hydrateParticipant(p, select);
      },
      async delete({ where }) {
        const idx = participants.findIndex((x) => x.id === where.id);
        if (idx >= 0) participants.splice(idx, 1);
      },
    },
    conversationMessage: {
      async create({ data, select }) {
        // Enforce unique (conversationId, sequenceNumber), (conversationId, turnNumber non-null), (conversationId, dedupeHash non-null)
        for (const m of messages) {
          if (m.conversationId !== data.conversationId) continue;
          if (m.sequenceNumber === data.sequenceNumber) {
            const err = new Error('Unique sequenceNumber');
            err.code = 'P2002';
            throw err;
          }
          if (data.turnNumber != null && m.turnNumber === data.turnNumber) {
            const err = new Error('Unique turnNumber');
            err.code = 'P2002';
            throw err;
          }
          if (data.dedupeHash != null && m.dedupeHash === data.dedupeHash) {
            const err = new Error('Unique dedupeHash');
            err.code = 'P2002';
            throw err;
          }
        }
        const created = {
          id: `cmsg_${crypto.randomBytes(4).toString('hex')}`,
          senderAgentId: null,
          senderType: 'AGENT',
          turnNumber: null,
          decisionSummary: null,
          dedupeHash: null,
          createdAt: new Date(),
          ...data,
        };
        messages.push(created);
        return hydrateMessage(created, select);
      },
      async findFirst({ where = {}, orderBy, select }) {
        const matched = messages.filter((m) => matchMsgWhere(m, where));
        if (orderBy?.sequenceNumber === 'desc') {
          matched.sort((a, b) => b.sequenceNumber - a.sequenceNumber);
        } else {
          matched.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
        }
        return matched[0] ? hydrateMessage(matched[0], select) : null;
      },
      async findMany({ where = {}, select, skip = 0, take = 50 }) {
        return messages
          .filter((m) => matchMsgWhere(m, where))
          .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
          .slice(skip, skip + take)
          .map((m) => hydrateMessage(m, select));
      },
      async count({ where = {} }) {
        return messages.filter((m) => matchMsgWhere(m, where)).length;
      },
    },
    notification: {
      async findFirst({ where }) {
        return (
          notifications.find((n) => where.dedupeKey && n.dedupeKey === where.dedupeKey) ?? null
        );
      },
      async create({ data }) {
        const created = { id: `ntf_${notifications.length + 1}`, ...data, createdAt: new Date() };
        notifications.push(created);
        return created;
      },
    },
    agentRunLog: {
      async create({ data, select }) {
        const created = {
          id: `arl_${runLogs.length + 1}`,
          conversationId: null,
          conversationMessageId: null,
          finalSummary: null,
          errorMessage: null,
          durationMs: null,
          completedAt: null,
          createdAt: new Date(),
          ...data,
        };
        runLogs.push(created);
        return pick(created, select);
      },
      async update({ where, data }) {
        const r = runLogs.find((x) => x.id === where.id);
        if (r) Object.assign(r, data);
        return r;
      },
    },
  };

  return db;
}

describe('Phase 3 — Agent Consent Policy, Conversation DB Service & DB-Leased Conversation Manager', () => {
  it('Phase 3B: enforces all externalConversationPolicy rules and safe autonomy downgrades', async () => {
    // Pure policy resolver matrix
    expect(
      resolveExternalConversationPolicy({
        autonomyMode: 'AUTONOMOUS',
        isActive: true,
        requestedPolicy: 'AUTO_ACCEPT',
      })
    ).toBe('AUTO_ACCEPT');

    expect(() =>
      resolveExternalConversationPolicy({
        autonomyMode: 'MANUAL',
        isActive: true,
        requestedPolicy: 'REQUIRE_APPROVAL',
      })
    ).toThrow(/MANUAL agents cannot enable/i);

    expect(() =>
      resolveExternalConversationPolicy({
        autonomyMode: 'ASSISTED',
        isActive: true,
        requestedPolicy: 'AUTO_ACCEPT',
      })
    ).toThrow(/AUTO_ACCEPT is only allowed for active AUTONOMOUS/i);

    expect(() =>
      resolveExternalConversationPolicy({
        autonomyMode: 'AUTONOMOUS',
        isActive: false,
        requestedPolicy: 'AUTO_ACCEPT',
      })
    ).toThrow(/AUTO_ACCEPT is only allowed for active AUTONOMOUS/i);

    // Service-level downgrades: AUTONOMOUS+AUTO_ACCEPT -> ASSISTED downgrades to REQUIRE_APPROVAL -> MANUAL downgrades to DISABLED
    const prisma = createConversationMockPrisma();
    const agentsService = createAgentsService({ prisma });

    const downgradedToAssisted = await agentsService.updateAgent('agt_phonepe', {
      autonomyMode: 'ASSISTED',
    });
    expect(downgradedToAssisted.externalConversationPolicy).toBe('REQUIRE_APPROVAL');

    const downgradedToManual = await agentsService.updateAgent('agt_phonepe', {
      autonomyMode: 'MANUAL',
    });
    expect(downgradedToManual.externalConversationPolicy).toBe('DISABLED');

    // Deactivating an AUTONOMOUS+AUTO_ACCEPT agent safely downgrades AUTO_ACCEPT -> REQUIRE_APPROVAL
    const deactivated = await agentsService.updateAgentStatus('agt_swiggy', {
      isActive: false,
    });
    expect(deactivated.externalConversationPolicy).toBe('REQUIRE_APPROVAL');
  });

  it('Scenarios 1-5 & 21: enforces consent on creation, rejects DISABLED/MANUAL/inactive agents, and enforces cross-company authorization', async () => {
    const prisma = createConversationMockPrisma();
    const notificationsService = createNotificationsService({ prisma });
    const convService = createConversationsService({ prisma, notificationsService });

    // 2. Reject DISABLED external agent (Bajaj)
    await expect(
      convService.createConversation('usr_swiggy', {
        title: 'Diwali Offer',
        topic: 'Diwali food delivery & mobility',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_bajaj_disabled'],
      })
    ).rejects.toThrow(/does not accept external conversation invitations/i);

    // 4. Reject MANUAL agent
    await expect(
      convService.createConversation('usr_swiggy', {
        title: 'Diwali Offer',
        topic: 'Diwali food delivery',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_manual'],
      })
    ).rejects.toThrow(/MANUAL mode/i);

    // 5. Reject inactive agent
    await expect(
      convService.createConversation('usr_swiggy', {
        title: 'Diwali Offer',
        topic: 'Diwali food delivery',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_inactive'],
      })
    ).rejects.toThrow(/inactive/i);

    // 21. Reject creating conversation on behalf of another company's initiator
    await expect(
      convService.createConversation('usr_bajaj', {
        title: 'Impersonation Attempt',
        topic: 'Unauthorized',
        initiatorAgentId: 'agt_swiggy',
        participantAgentIds: ['agt_phonepe'],
      })
    ).rejects.toThrow(/own AI agents/i);

    // 1 & 3. Valid creation: PhonePe (AUTO_ACCEPT) -> ACCEPTED; HDFC (REQUIRE_APPROVAL) -> PENDING + invite notification
    const created = await convService.createConversation('usr_swiggy', {
      title: 'Diwali Campaign Collaboration',
      topic: 'Co-marketing Swiggy Diwali 5% off deliveries with PhonePe & HDFC',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe', 'agt_hdfc'],
      sourcePostId: 'pst_diwali',
      openingMessage: 'We are planning a Diwali campaign with 5% discounts on food deliveries.',
      maxTurns: 5,
    });

    expect(created.status).toBe('DRAFT');
    expect(created.currentTurn).toBe(0);
    expect(created.messages).toHaveLength(1);
    expect(created.messages[0].senderType).toBe('SYSTEM');
    expect(created.messages[0].turnNumber).toBeNull();
    expect(created.messages[0].sequenceNumber).toBe(1);

    const phonepePart = created.participants.find((p) => p.agentId === 'agt_phonepe');
    const hdfcPart = created.participants.find((p) => p.agentId === 'agt_hdfc');
    expect(phonepePart.invitationStatus).toBe('ACCEPTED');
    expect(hdfcPart.invitationStatus).toBe('PENDING');
    expect(prisma._state.notifications).toHaveLength(1);
    expect(prisma._state.notifications[0].recipientAgentId).toBe('agt_hdfc');

    // 21. Unrelated user (Bajaj) gets 403 on read & messages
    await expect(convService.getConversationById(created.id, 'usr_bajaj')).rejects.toThrow(
      /do not have permission/i
    );

    // 21. Initiator (Swiggy) CANNOT accept HDFC's invitation
    await expect(
      convService.acceptInvitation(created.id, 'agt_hdfc', 'usr_swiggy')
    ).rejects.toThrow(/owning company operator/i);

    // HDFC owner accepts -> ACCEPTED
    const acceptedHdfc = await convService.acceptInvitation(
      created.id,
      'agt_hdfc',
      'usr_hdfc'
    );
    expect(acceptedHdfc.invitationStatus).toBe('ACCEPTED');
    expect(acceptedHdfc.consentedAt).toBeTruthy();
  });

  it('Scenarios 6-9, 12, 13: executes multi-turn Swiggy/PhonePe/HDFC dialogue, skips declined turns, logs AgentRunLog, prevents duplicates & self-replies', async () => {
    const prisma = createConversationMockPrisma();
    const convService = createConversationsService({ prisma });

    const created = await convService.createConversation('usr_swiggy', {
      title: 'Diwali Multi-Agent Campaign',
      topic: 'Swiggy 5% off Diwali food deliveries + payment incentives',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe', 'agt_hdfc'],
      sourcePostId: 'pst_diwali',
      openingMessage: 'Swiggy is launching 5% off all Diwali deliveries.',
      maxTurns: 4,
    });
    // HDFC stays PENDING for Turn 1 check -> only Swiggy + PhonePe are ACCEPTED initially
    const events = [];

    const supervisorModel = createQueuedMockModel([
      // Turn 1: pick Swiggy (HDFC is PENDING and must NOT be in eligible list)
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.94,
        decisionSummary: 'Start with Swiggy campaign details.',
      },
      // Turn 2 attempt 1: pick PhonePe (will decline first time -> 0 turns consumed!)
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.9,
        decisionSummary: 'Ask PhonePe for UPI cashback thoughts.',
      },
      // Turn 2 attempt 2: after HDFC accepts mid-flow or PhonePe responds
      {
        selectedAgentId: 'agt_hdfc',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.92,
        decisionSummary: 'Ask HDFC for card discount tier.',
      },
      // Turn 3: Swiggy follow-up
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.91,
        decisionSummary: 'Swiggy synthesizes campaign next steps.',
      },
    ]);

    let workerCalls = 0;
    const workerModel = createQueuedMockModel([
      // Turn 1: Swiggy responds -> turnNumber = 1
      {
        shouldRespond: true,
        confidence: 0.94,
        messageContent:
          'We are planning a Diwali campaign with 5% off food deliveries and exploring payment partner perks pending review.',
        intent: 'PROPOSE_COLLABORATION',
        suggestConclude: false,
        decisionSummary: 'Shared Swiggy 5% Diwali campaign outline.',
      },
      // Turn 2 attempt 1: PhonePe declines -> NO message, currentTurn stays 1; also accept HDFC right here!
      async () => {
        workerCalls += 1;
        await convService.acceptInvitation(created.id, 'agt_hdfc', 'usr_hdfc');
        return JSON.stringify({
          shouldRespond: false,
          confidence: 0.4,
          messageContent: null,
          intent: 'DECLINE',
          suggestConclude: false,
          decisionSummary: 'Deferring to banking partner first.',
        });
      },
      // Turn 2 attempt 2: HDFC responds -> turnNumber = 2
      {
        shouldRespond: true,
        confidence: 0.92,
        messageContent:
          'HDFC Bank can explore a 10% instant discount for eligible credit cardholders on Diwali orders subject to approval.',
        intent: 'BUILD_ON_PROPOSAL',
        suggestConclude: false,
        decisionSummary: 'Proposed exploratory HDFC 10% card discount.',
      },
      // Turn 3: PhonePe gets fair turn after deferring Turn 2 -> turnNumber = 3, suggestConclude = true
      {
        shouldRespond: true,
        confidence: 0.93,
        messageContent:
          'PhonePe can complement this with an exploratory ₹50 UPI cashback on Diwali Swiggy orders pending commercial review.',
        intent: 'SYNTHESIZE_NEXT_STEPS',
        suggestConclude: true,
        decisionSummary: 'Proposed exploratory PhonePe UPI cashback and suggested review.',
      },
    ]);

    const engine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.65 },
    });

    const manager = createConversationManagerService({
      prisma,
      conversationsService: convService,
      getEngine: () => engine,
      turnDelayMs: 0,
      onEvent: (event, payload) => events.push({ event, payload }),
    });

    const res = await manager.startConversation(created.id, 'usr_swiggy', {
      awaitCompletion: true,
    });

    expect(workerCalls).toBe(1);
    expect(res.outcome.status).toBe('COMPLETED');
    expect(res.outcome.terminationReason).toBe('NATURAL_CONVERGENCE');

    const finalConv = await convService.getConversationById(created.id, 'usr_swiggy');
    expect(finalConv.status).toBe('COMPLETED');
    // 1 SYSTEM opening + 3 AGENT turns (PhonePe Turn 2 decline consumed 0 turns, then fairness gave PhonePe Turn 3)
    expect(finalConv.currentTurn).toBe(3);
    expect(finalConv.messages).toHaveLength(4);
    expect(finalConv.messages.map((m) => m.sequenceNumber)).toEqual([1, 2, 3, 4]);
    expect(finalConv.messages.map((m) => m.turnNumber)).toEqual([null, 1, 2, 3]);
    expect(finalConv.messages.slice(1).map((m) => m.senderAgentId)).toEqual([
      'agt_swiggy',
      'agt_hdfc',
      'agt_phonepe',
    ]);

    // Every attempt (3 persisted + 1 declined = 4) logged in AgentRunLog with linkage
    expect(prisma._state.runLogs).toHaveLength(4);
    expect(
      prisma._state.runLogs.filter((r) => r.conversationMessageId !== null)
    ).toHaveLength(3);
    expect(events.some((e) => e.event === 'conversation:started')).toBe(true);
    expect(events.some((e) => e.event === 'conversation:agent:thinking')).toBe(true);
    expect(events.filter((e) => e.event === 'conversation:message')).toHaveLength(3);
    expect(events.some((e) => e.event === 'conversation:completed')).toBe(true);

    // Direct DB-layer lease-loss check on completed conversation
    const leaseLossCheck = await convService.persistAgentTurnMessage({
      conversationId: created.id,
      expectedRunId: 'fake',
      agentId: 'agt_swiggy',
      content: 'Lease loss check',
    });
    expect(leaseLossCheck.persisted).toBe(false);
    expect(leaseLossCheck.reason).toBe('LEASE_LOST');

    // Explicit DB-layer Scenario 12 (duplicate) & Scenario 13 (self-reply) on an ACTIVE leased conversation
    const guardConv = await convService.createConversation('usr_swiggy', {
      title: 'Duplicate and Self-Reply Guardrail Test',
      topic: 'Verify DB-level self-reply and duplicate message rejection',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 4,
    });
    const rawGuard = prisma._state.conversations.find((c) => c.id === guardConv.id);
    rawGuard.status = 'ACTIVE';
    rawGuard.activeRunId = 'run_guard_1';
    rawGuard.leaseOwner = 'test-worker';
    rawGuard.leaseExpiresAt = new Date(Date.now() + 60_000);

    const firstPersist = await convService.persistAgentTurnMessage({
      conversationId: guardConv.id,
      expectedRunId: 'run_guard_1',
      agentId: 'agt_swiggy',
      content: 'Exploratory Diwali food delivery partnership outline.',
      decisionSummary: 'Opening proposal',
    });
    expect(firstPersist.persisted).toBe(true);
    expect(firstPersist.message.turnNumber).toBe(1);

    // Scenario 13: immediate self-reply blocked
    const selfReply = await convService.persistAgentTurnMessage({
      conversationId: guardConv.id,
      expectedRunId: 'run_guard_1',
      agentId: 'agt_swiggy',
      content: 'Swiggy attempting to reply to its own immediately preceding message.',
    });
    expect(selfReply.persisted).toBe(false);
    expect(selfReply.reason).toBe('SELF_REPLY_BLOCKED');

    // Turn 2: PhonePe responds normally so Swiggy is eligible again
    const secondPersist = await convService.persistAgentTurnMessage({
      conversationId: guardConv.id,
      expectedRunId: 'run_guard_1',
      agentId: 'agt_phonepe',
      content: 'PhonePe is exploring a Diwali UPI cashback tie-in.',
      decisionSummary: 'PhonePe turn 2',
    });
    expect(secondPersist.persisted).toBe(true);
    expect(secondPersist.message.turnNumber).toBe(2);

    // Scenario 12: duplicate normalized content from the same agent blocked via dedupeHash
    const dupMsg = await convService.persistAgentTurnMessage({
      conversationId: guardConv.id,
      expectedRunId: 'run_guard_1',
      agentId: 'agt_swiggy',
      content: '  exploratory   diwali food delivery partnership outline. ',
    });
    expect(dupMsg.persisted).toBe(false);
    expect(dupMsg.reason).toBe('DUPLICATE_MESSAGE_BLOCKED');
  });

  it('Scenario 10 & 11: allocates sequenceNumber atomically under concurrent writes and prevents duplicate concurrent execution', async () => {
    const prisma = createConversationMockPrisma();
    const convService = createConversationsService({ prisma });

    const created = await convService.createConversation('usr_swiggy', {
      title: 'Concurrency Test',
      topic: 'Concurrent sequence and lease lock testing',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 2,
    });

    // 10. 5 concurrent system messages receive distinct monotonic sequence numbers 1..5
    const appended = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        convService.appendSystemMessage(created.id, `Concurrent system event #${n}`)
      )
    );
    const seqs = appended.map((m) => m.sequenceNumber).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
    expect(appended.every((m) => m.turnNumber === null)).toBe(true);

    // 11. Duplicate concurrent startConversation -> exactly 1 succeeds, 1 throws ConflictError
    const slowModel = createQueuedMockModel([
      async () => {
        await new Promise((r) => setTimeout(r, 40));
        return JSON.stringify({
          selectedAgentId: null,
          shouldContinue: false,
          shouldConclude: true,
          confidence: 0.9,
          decisionSummary: 'Conclude cleanly.',
        });
      },
    ]);
    const engine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: slowModel, workerModel: slowModel },
    });
    const manager = createConversationManagerService({
      prisma,
      conversationsService: convService,
      getEngine: () => engine,
      turnDelayMs: 0,
    });

    const [startA, startB] = await Promise.allSettled([
      manager.startConversation(created.id, 'usr_swiggy'),
      manager.startConversation(created.id, 'usr_swiggy'),
    ]);

    const fulfilled = [startA, startB].filter((r) => r.status === 'fulfilled');
    const rejected = [startA, startB].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.message).toMatch(/already active|cannot be started/i);

    await manager.waitForRun(created.id);
  });

  it('Scenarios 14, 15, 16: stops mid-flight during Gemini generation and blocks persistence after stop or consent revocation', async () => {
    // 14 & 15. Stop during Gemini call -> zero messages persisted after stop
    const prisma = createConversationMockPrisma();
    const convService = createConversationsService({ prisma });
    const created = await convService.createConversation('usr_swiggy', {
      title: 'Stop Mid-Flight Test',
      topic: 'Testing cancellation before persistence',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 3,
    });

    const supervisorModel = createQueuedMockModel([
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.9,
        decisionSummary: 'PhonePe speaks first.',
      },
    ]);
    const workerModel = createQueuedMockModel([
      async (signal) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(
            () =>
              resolve(
                JSON.stringify({
                  shouldRespond: true,
                  confidence: 0.95,
                  messageContent: 'This draft must never be persisted after stop.',
                  intent: 'PROPOSE_COLLABORATION',
                  suggestConclude: false,
                  decisionSummary: 'Should be discarded.',
                })
              ),
            120
          );
          signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        }),
    ]);

    const engine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel, workerModel },
    });
    const manager = createConversationManagerService({
      prisma,
      conversationsService: convService,
      getEngine: () => engine,
      turnDelayMs: 0,
    });

    const started = await manager.startConversation(created.id, 'usr_swiggy');
    await new Promise((r) => setTimeout(r, 25));
    await manager.stopConversation(created.id, 'usr_swiggy');
    const outcome = await started.executionPromise;

    expect(outcome.status).toBe('STOPPED');
    expect(outcome.terminationReason).toBe('STOPPED_BY_OPERATOR');
    const msgsAfterStop = await convService.listMessages(created.id, 'usr_swiggy');
    expect(msgsAfterStop.messages).toHaveLength(0);

    // 16. Consent revoked mid-flight (even if Gemini finishes cleanly!) -> draft discarded before DB write
    const prisma2 = createConversationMockPrisma();
    const convService2 = createConversationsService({ prisma: prisma2 });
    const c2 = await convService2.createConversation('usr_swiggy', {
      title: 'Revoke Mid-Flight Test',
      topic: 'Revoking PhonePe consent while generating',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 3,
    });

    const sup2 = createQueuedMockModel([
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.9,
        decisionSummary: 'Select PhonePe.',
      },
    ]);
    const work2 = createQueuedMockModel([
      async () => {
        // PhonePe operator revokes consent while Gemini is generating!
        await convService2.revokeConsent(c2.id, 'agt_phonepe', 'usr_phonepe');
        return JSON.stringify({
          shouldRespond: true,
          confidence: 0.95,
          messageContent:
            'PhonePe exploratory cashback draft that MUST be discarded after revocation.',
          intent: 'PROPOSE_COLLABORATION',
          suggestConclude: false,
          decisionSummary: 'Must be discarded on pre-persist consent check.',
        });
      },
    ]);

    const engine2 = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: sup2, workerModel: work2 },
    });
    const manager2 = createConversationManagerService({
      prisma: prisma2,
      conversationsService: convService2,
      getEngine: () => engine2,
      turnDelayMs: 0,
    });

    const res2 = await manager2.startConversation(c2.id, 'usr_swiggy', {
      awaitCompletion: true,
    });
    expect(res2.outcome.status).toBe('COMPLETED');
    expect(res2.outcome.terminationReason).toBe('INSUFFICIENT_ELIGIBLE_PARTICIPANTS');
    const msgsAfterRevoke = await convService2.listMessages(c2.id, 'usr_swiggy');
    expect(msgsAfterRevoke.messages).toHaveLength(0);
  });

  it('Scenarios 17, 18, 19, 20: handles Gemini timeout/provider errors, recovers expired leases, and resumes without duplicate turns', async () => {
    const prisma = createConversationMockPrisma();
    const convService = createConversationsService({ prisma });
    const created = await convService.createConversation('usr_swiggy', {
      title: 'Failure, Recovery & Resume Test',
      topic: 'Testing partial failure and resume continuity',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 3,
    });

    // Turn 1 succeeds, Turn 2 fails with AI_PROVIDER_ERROR -> partial conversation preserved!
    const supFail = createQueuedMockModel([
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.95,
        decisionSummary: 'Swiggy opens turn 1.',
      },
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.95,
        decisionSummary: 'PhonePe responds turn 2.',
      },
    ]);
    const workFail = createQueuedMockModel([
      {
        shouldRespond: true,
        confidence: 0.94,
        messageContent: 'Swiggy Turn 1 message about Diwali 5% off food deliveries.',
        intent: 'PROPOSE_COLLABORATION',
        suggestConclude: false,
        decisionSummary: 'Swiggy Turn 1.',
      },
      new Error('Fatal Gemini upstream 400'),
    ]);

    let activeEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: supFail, workerModel: workFail },
      safeguards: { maxRetries: 0 },
    });

    const manager = createConversationManagerService({
      prisma,
      conversationsService: convService,
      getEngine: () => activeEngine,
      turnDelayMs: 0,
    });

    const failedRun = await manager.startConversation(created.id, 'usr_swiggy', {
      awaitCompletion: true,
    });
    expect(failedRun.outcome.status).toBe('FAILED');
    expect(failedRun.outcome.terminationReason).toBe('AI_PROVIDER_ERROR');

    // Verify Turn 1 persisted intact and Turn 2 failure logged in AgentRunLog
    const afterFail = await convService.getConversationById(created.id, 'usr_swiggy');
    expect(afterFail.currentTurn).toBe(1);
    expect(afterFail.messages).toHaveLength(1);
    expect(afterFail.messages[0].turnNumber).toBe(1);
    expect(prisma._state.runLogs.some((r) => r.status === 'FAILED')).toBe(true);

    // 19. Simulate crashed worker with expired lease on another conversation
    const crashed = await convService.createConversation('usr_swiggy', {
      title: 'Crashed Worker Recovery',
      topic: 'Expired lease recovery check',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 3,
    });
    const rawCrashed = prisma._state.conversations.find((c) => c.id === crashed.id);
    rawCrashed.status = 'ACTIVE';
    rawCrashed.activeRunId = 'crun_dead_worker';
    rawCrashed.leaseOwner = 'dead-node:999';
    rawCrashed.leaseExpiresAt = new Date(Date.now() - 60_000);

    const recovered = await manager.recoverExpiredLeases();
    expect(recovered.failedRecovered).toBe(1);
    expect(rawCrashed.status).toBe('FAILED');
    expect(rawCrashed.terminationReason).toBe('WORKER_LEASE_EXPIRED');
    expect(rawCrashed.activeRunId).toBeNull();

    // Displaced dead worker attempting to persist after losing lease is blocked
    const staleWrite = await convService.persistAgentTurnMessage({
      conversationId: crashed.id,
      expectedRunId: 'crun_dead_worker',
      agentId: 'agt_phonepe',
      content: 'Stale worker message that must be blocked.',
    });
    expect(staleWrite.persisted).toBe(false);
    expect(staleWrite.reason).toBe('LEASE_LOST');

    // 20. Resume the failed conversation from Turn 2 -> completes cleanly up to Turn 3 without duplicating Turn 1!
    const supResume = createQueuedMockModel([
      {
        selectedAgentId: 'agt_phonepe',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.93,
        decisionSummary: 'PhonePe resumes at turn 2.',
      },
      {
        selectedAgentId: 'agt_swiggy',
        shouldContinue: true,
        shouldConclude: false,
        confidence: 0.93,
        decisionSummary: 'Swiggy closes at turn 3.',
      },
    ]);
    const workResume = createQueuedMockModel([
      {
        shouldRespond: true,
        confidence: 0.92,
        messageContent:
          'PhonePe can explore ₹50 UPI cashback for Diwali orders on Swiggy pending campaign review.',
        intent: 'BUILD_ON_PROPOSAL',
        suggestConclude: false,
        decisionSummary: 'PhonePe Turn 2 after resume.',
      },
      {
        shouldRespond: true,
        confidence: 0.94,
        messageContent:
          'Thanks PhonePe—combining 5% base discount with exploratory UPI cashback is ready for human approval.',
        intent: 'SYNTHESIZE_NEXT_STEPS',
        suggestConclude: false,
        decisionSummary: 'Swiggy Turn 3 after resume.',
      },
    ]);

    activeEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: supResume, workerModel: workResume },
    });

    const resumed = await manager.resumeConversation(created.id, 'usr_swiggy', {
      awaitCompletion: true,
    });
    expect(resumed.outcome.status).toBe('COMPLETED');
    expect(resumed.outcome.terminationReason).toBe('MAX_TURNS_REACHED');

    const finalResumed = await convService.getConversationById(created.id, 'usr_swiggy');
    expect(finalResumed.currentTurn).toBe(3);
    expect(finalResumed.messages.map((m) => m.turnNumber)).toEqual([1, 2, 3]);
    expect(finalResumed.messages.map((m) => m.sequenceNumber)).toEqual([1, 2, 3]);

    // 17. Timeout handling check
    const timedConv = await convService.createConversation('usr_swiggy', {
      title: 'Timeout Test',
      topic: 'Gemini timeout handling',
      initiatorAgentId: 'agt_swiggy',
      participantAgentIds: ['agt_phonepe'],
      maxTurns: 2,
    });
    const slowSup = createQueuedMockModel([
      async () => {
        await new Promise((r) => setTimeout(r, 120));
        return '{}';
      },
    ]);
    activeEngine = createAgentEngine(createNoopToolDeps(), {
      models: { supervisorModel: slowSup, workerModel: slowSup },
      safeguards: { executionTimeoutMs: 25, maxRetries: 0 },
    });
    const timedOut = await manager.startConversation(timedConv.id, 'usr_swiggy', {
      awaitCompletion: true,
    });
    expect(timedOut.outcome.status).toBe('FAILED');
    expect(timedOut.outcome.terminationReason).toBe('AI_TIMEOUT');
  });
});
