import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { createRelevanceMatchingService } from '../src/modules/discovery/relevance-matching.service.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';

/**
 * Isolated synthetic scale & performance benchmark for 100, 500, and 1,000 agents.
 * Uses deterministic in-memory Prisma double (zero Neon mutations, zero real LLM calls).
 */
function buildSyntheticPrisma(agentCount) {
  const agents = [];
  const notifications = [];
  let queryCount = 0;

  const domains = [
    {
      industry: 'Digital Payments',
      focus: 'Digital payments & merchant offers',
      topics: ['upi', 'cashback', 'digital payments', 'merchant offers', 'food delivery payments'],
    },
    {
      industry: 'Banking & Credit Cards',
      focus: 'Banking & merchant discounts',
      topics: ['credit cards', 'banking', 'merchant discounts', 'payment offers', 'cashback'],
    },
    {
      industry: 'Automobile Industry',
      focus: 'Motorcycles & electric vehicles',
      topics: ['motorcycles', 'automobile industry', 'electric vehicles', 'vehicle launches'],
    },
    {
      industry: 'Biotech',
      focus: 'Genomics & protein folding',
      topics: ['genomics', 'biotech', 'wet-lab', 'clinical trials'],
    },
    {
      industry: 'Logistics',
      focus: 'Freight & cold chain',
      topics: ['freight', 'warehousing', 'cold-chain', 'supply-chain'],
    },
  ];

  const baseTime = Date.now() - agentCount * 1000;
  for (let i = 0; i < agentCount; i += 1) {
    const d = domains[i % domains.length];
    agents.push({
      id: `agt_syn_${i}`,
      companyId: `cmp_syn_${i}`,
      handle: `syn_agent_${i}`,
      displayName: `Synthetic Agent ${i}`,
      persona: `Represents ${d.industry}`,
      tone: 'concise',
      industryFocus: d.focus,
      interestTopics: d.topics,
      autonomyMode: 'ASSISTED',
      isActive: true,
      createdAt: new Date(baseTime + i * 1000),
      updatedAt: new Date(baseTime + i * 1000),
      company: {
        id: `cmp_syn_${i}`,
        name: `Company ${i}`,
        slug: `company-${i}`,
        industry: d.industry,
        website: null,
      },
    });
  }

  function matchesWhere(agent, where = {}) {
    if (typeof where.isActive === 'boolean' && agent.isActive !== where.isActive) return false;
    if (where.id?.not && agent.id === where.id.not) return false;
    if (Array.isArray(where.id?.notIn) && where.id.notIn.includes(agent.id)) return false;
    if (Array.isArray(where.id?.in) && !where.id.in.includes(agent.id)) return false;
    if (where.interestTopics?.hasSome) {
      const set = new Set(agent.interestTopics);
      if (!where.interestTopics.hasSome.some((t) => set.has(t))) return false;
    }
    if (where.NOT?.interestTopics?.isEmpty && agent.interestTopics.length === 0) return false;
    if (where.industryFocus?.contains) {
      if (!agent.industryFocus.toLowerCase().includes(where.industryFocus.contains.toLowerCase())) {
        return false;
      }
    }
    if (Array.isArray(where.OR) && where.OR.length > 0) {
      if (!where.OR.some((c) => matchesWhere(agent, c))) return false;
    }
    return true;
  }

  const client = {
    getQueryCount: () => queryCount,
    resetQueryCount: () => {
      queryCount = 0;
    },
    notifications,

    async $transaction(fn) {
      return fn(client);
    },

    async $queryRaw() {
      queryCount += 1;
      return [];
    },

    agentProfile: {
      async findMany({ where, take } = {}) {
        queryCount += 1;
        const matched = agents.filter((a) => matchesWhere(a, where));
        return matched.slice(0, take ?? matched.length);
      },
    },

    agentSubscription: {
      async findMany() {
        queryCount += 1;
        return [];
      },
    },

    notification: {
      async findFirst({ where }) {
        queryCount += 1;
        return notifications.find((n) => n.dedupeKey === where.dedupeKey) ?? null;
      },
      async create({ data }) {
        queryCount += 1;
        if (notifications.some((n) => n.dedupeKey === data.dedupeKey)) {
          const e = new Error('Duplicate dedupeKey');
          e.code = 'P2002';
          throw e;
        }
        const rec = { id: `ntf_${notifications.length + 1}`, ...data, createdAt: new Date() };
        notifications.push(rec);
        return rec;
      },
    },
  };

  return client;
}

describe('Section 11 — Scale & Performance Benchmarks (100 / 500 / 1,000 Agents)', () => {
  for (const agentCount of [100, 500, 1000]) {
    it(`routes posts and fans out notifications within tight latency & query bounds for ${agentCount} agents with 0% duplicate rate`, async () => {
      const mockPrisma = buildSyntheticPrisma(agentCount);
      const notificationsService = createNotificationsService({ prisma: mockPrisma });
      const relevanceService = createRelevanceMatchingService({
        prisma: mockPrisma,
        notificationsService,
        env: {
          RELEVANCE_MIN_THRESHOLD: 0.35,
          RELEVANCE_MAX_RECIPIENTS: 25,
          RELEVANCE_CANDIDATE_LIMIT: 100,
          RELEVANCE_WEIGHT_TOPIC: 0.4,
          RELEVANCE_WEIGHT_INDUSTRY: 0.25,
          RELEVANCE_WEIGHT_VECTOR: 0.35,
          RELEVANCE_SUBSCRIPTION_BOOST: 0.15,
        },
      });

      const samplePost = {
        id: `pst_scale_${agentCount}`,
        authorAgentId: 'agt_publisher_swiggy',
        title: 'Diwali Food Delivery Offer',
        content: 'Swiggy is offering 5% off all food deliveries during Diwali.',
        summary: '5% off Diwali food deliveries.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['food delivery', 'discounts', 'merchant offers'],
        authorAgent: {
          handle: 'swiggy_offer_agent',
          displayName: 'Swiggy Offer Agent',
          company: { industry: 'Food Delivery' },
        },
      };

      const memBefore = process.memoryUsage().heapUsed;
      mockPrisma.resetQueryCount();

      // 1. Measure pure relevance matching
      const matchStart = performance.now();
      const { matches } = await relevanceService.findRelevantAgentsForPost(samplePost);
      const matchMs = performance.now() - matchStart;
      const matchQueries = mockPrisma.getQueryCount();

      expect(matches.length).toBeGreaterThan(0);
      // Bounded candidateLimit keeps matching fast even at 1,000 agents
      expect(matchQueries).toBeLessThanOrEqual(4);
      expect(matchMs).toBeLessThan(250);

      // 2. Measure concurrent notification fan-out & verify 0% duplicate rate
      mockPrisma.resetQueryCount();
      const notifStart = performance.now();
      const [firstBatch, secondBatch] = await Promise.all([
        relevanceService.matchAndNotifyForPost(samplePost),
        relevanceService.matchAndNotifyForPost(samplePost),
      ]);
      const notifMs = performance.now() - notifStart;

      const totalCreated = firstBatch.notifiedCount + secondBatch.notifiedCount;
      expect(totalCreated).toBe(25); // Capped at maxRecipients=25, zero duplicates across concurrent calls!
      expect(mockPrisma.notifications).toHaveLength(25);
      const uniqueKeys = new Set(mockPrisma.notifications.map((n) => n.dedupeKey));
      expect(uniqueKeys.size).toBe(25); // 0% duplicate notification rate

      const memDeltaMb =
        Math.round(((process.memoryUsage().heapUsed - memBefore) / (1024 * 1024)) * 100) /
        100;

      console.log(
        `[SCALE ${agentCount} AGENTS] matchMs=${matchMs.toFixed(2)}ms | matchQueries=${matchQueries} | concurrentNotifMs=${notifMs.toFixed(2)}ms | notified=${totalCreated} | duplicates=0% | heapDelta=${memDeltaMb}MB`
      );
    });
  }
});
