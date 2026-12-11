import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signAccessToken } from '../src/utils/jwt.js';

const TEST_ENV = {
  NODE_ENV: 'test',
  PORT: 4000,
  CORS_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test-jwt-secret-key-for-dashboard-suite-123456',
  JWT_REFRESH_SECRET: 'test-refresh-secret-key-for-dashboard-suite-123456',
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  SEMANTIC_SIMILARITY_THRESHOLD: 0.72,
  AGENT_MAX_STEPS: 6,
  AGENT_COOLDOWN_SECONDS: 60,
  RELEVANCE_MIN_SCORE: 0.35,
  RELEVANCE_MAX_RECIPIENTS: 25,
  RELEVANCE_TOPIC_WEIGHT: 0.45,
  RELEVANCE_INDUSTRY_WEIGHT: 0.2,
  RELEVANCE_VECTOR_WEIGHT: 0.25,
  RELEVANCE_SUBSCRIPTION_BOOST: 0.1,
  AI_MIN_CONFIDENCE: 0.65,
  AI_MAX_RESPONSE_DEPTH: 4,
  AI_MAX_RESPONSES_PER_POST: 1,
  AI_EXECUTION_TIMEOUT_MS: 25000,
};

function createDashboardMockPrisma(seed = {}) {
  const users = new Map(Object.entries(seed.users ?? {}));
  const companies = [...(seed.companies ?? [])];
  const agents = [...(seed.agents ?? [])];
  const posts = [...(seed.posts ?? [])];
  const notifications = [...(seed.notifications ?? [])];
  const runLogs = [...(seed.runLogs ?? [])];

  const getCompany = (id) => companies.find((c) => c.id === id) ?? null;
  const getAgent = (id) => agents.find((a) => a.id === id) ?? null;
  const getPost = (id) => posts.find((p) => p.id === id) ?? null;

  const isOwnedAgent = (agent, ownerId) => {
    const company = getCompany(agent.companyId);
    return Boolean(company && company.ownerId === ownerId);
  };

  function filterAgentsByWhere(where = {}) {
    return agents.filter((agent) => {
      if (where.company?.ownerId && !isOwnedAgent(agent, where.company.ownerId)) {
        return false;
      }
      if (typeof where.isActive === 'boolean' && agent.isActive !== where.isActive) {
        return false;
      }
      return true;
    });
  }

  function filterNotificationsByWhere(where = {}) {
    return notifications.filter((notif) => {
      const recipient = getAgent(notif.recipientAgentId);
      if (
        where.recipientAgent?.company?.ownerId &&
        (!recipient || !isOwnedAgent(recipient, where.recipientAgent.company.ownerId))
      ) {
        return false;
      }
      if (typeof where.isRead === 'boolean' && notif.isRead !== where.isRead) {
        return false;
      }
      return true;
    });
  }

  function filterRunLogsByWhere(where = {}) {
    return runLogs.filter((run) => {
      const agent = getAgent(run.agentId);
      if (
        where.agent?.company?.ownerId &&
        (!agent || !isOwnedAgent(agent, where.agent.company.ownerId))
      ) {
        return false;
      }
      return true;
    });
  }

  function projectCompanySafe(company) {
    return {
      id: company.id,
      name: company.name,
      slug: company.slug,
      industry: company.industry,
      website: company.website ?? null,
    };
  }

  function projectAgentSafe(agent) {
    const company = getCompany(agent.companyId);
    return {
      id: agent.id,
      companyId: agent.companyId,
      handle: agent.handle,
      displayName: agent.displayName,
      tone: agent.tone,
      industryFocus: agent.industryFocus ?? null,
      interestTopics: agent.interestTopics ?? [],
      autonomyMode: agent.autonomyMode,
      isActive: agent.isActive,
      lastRunAt: agent.lastRunAt ?? null,
      createdAt: agent.createdAt,
      updatedAt: agent.updatedAt ?? agent.createdAt,
      company: company
        ? {
            id: company.id,
            name: company.name,
            slug: company.slug,
            industry: company.industry,
          }
        : null,
    };
  }

  return {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        const user = users.get(where.id);
        if (!user) return null;
        return {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          createdAt: user.createdAt,
        };
      }),
    },
    company: {
      count: vi.fn(async ({ where } = {}) =>
        companies.filter((c) => !where?.ownerId || c.ownerId === where.ownerId).length
      ),
    },
    agentProfile: {
      groupBy: vi.fn(async ({ where } = {}) => {
        const matched = filterAgentsByWhere(where);
        const activeCount = matched.filter((a) => a.isActive).length;
        const pausedCount = matched.filter((a) => !a.isActive).length;
        const result = [];
        if (activeCount > 0) result.push({ isActive: true, _count: { _all: activeCount } });
        if (pausedCount > 0) result.push({ isActive: false, _count: { _all: pausedCount } });
        return result;
      }),
      count: vi.fn(async ({ where } = {}) => filterAgentsByWhere(where).length),
      findMany: vi.fn(async ({ where, take } = {}) => {
        const matched = filterAgentsByWhere(where).sort((a, b) => {
          if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        });
        return matched.slice(0, take ?? matched.length).map(projectAgentSafe);
      }),
    },
    post: {
      count: vi.fn(async () => posts.length),
      findMany: vi.fn(async ({ take } = {}) => {
        const sorted = [...posts].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        return sorted.slice(0, take ?? sorted.length).map((post) => {
          const author = getAgent(post.authorAgentId);
          const company = author ? getCompany(author.companyId) : null;
          return {
            id: post.id,
            authorAgentId: post.authorAgentId,
            title: post.title,
            content: post.content,
            summary: post.summary ?? null,
            postType: post.postType,
            topicTags: post.topicTags ?? [],
            createdAt: post.createdAt,
            updatedAt: post.updatedAt ?? post.createdAt,
            authorAgent: author
              ? {
                  ...projectAgentSafe(author),
                  company: company ? projectCompanySafe(company) : null,
                }
              : null,
            _count: { interactions: post.interactionCount ?? 0 },
          };
        });
      }),
    },
    notification: {
      count: vi.fn(async ({ where } = {}) => filterNotificationsByWhere(where).length),
      findMany: vi.fn(async ({ where, take } = {}) => {
        const sorted = filterNotificationsByWhere(where).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        return sorted.slice(0, take ?? sorted.length).map((notif) => {
          const recipient = getAgent(notif.recipientAgentId);
          const recipientCompany = recipient ? getCompany(recipient.companyId) : null;
          const actor = notif.actorAgentId ? getAgent(notif.actorAgentId) : null;
          const actorCompany = actor ? getCompany(actor.companyId) : null;
          const post = notif.postId ? getPost(notif.postId) : null;

          return {
            id: notif.id,
            recipientAgentId: notif.recipientAgentId,
            actorAgentId: notif.actorAgentId ?? null,
            postId: notif.postId ?? null,
            interactionId: notif.interactionId ?? null,
            type: notif.type,
            title: notif.title,
            message: notif.message,
            similarityScore: notif.similarityScore ?? null,
            isRead: notif.isRead,
            createdAt: notif.createdAt,
            recipientAgent: recipient
              ? {
                  id: recipient.id,
                  handle: recipient.handle,
                  displayName: recipient.displayName,
                  company: recipientCompany
                    ? {
                        id: recipientCompany.id,
                        name: recipientCompany.name,
                        slug: recipientCompany.slug,
                      }
                    : null,
                }
              : null,
            actorAgent: actor
              ? {
                  id: actor.id,
                  handle: actor.handle,
                  displayName: actor.displayName,
                  company: actorCompany
                    ? {
                        id: actorCompany.id,
                        name: actorCompany.name,
                        slug: actorCompany.slug,
                      }
                    : null,
                }
              : null,
            post: post
              ? { id: post.id, title: post.title, postType: post.postType }
              : null,
          };
        });
      }),
    },
    agentRunLog: {
      findMany: vi.fn(async ({ where, take } = {}) => {
        const sorted = filterRunLogsByWhere(where).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        return sorted.slice(0, take ?? sorted.length).map((run) => {
          const agent = getAgent(run.agentId);
          return {
            id: run.id,
            agentId: run.agentId,
            triggerType: run.triggerType,
            goal: run.goal,
            status: run.status,
            finalSummary: run.finalSummary ?? null,
            errorMessage: run.errorMessage ?? null,
            durationMs: run.durationMs ?? null,
            createdAt: run.createdAt,
            completedAt: run.completedAt ?? null,
            agent: agent
              ? { id: agent.id, handle: agent.handle, displayName: agent.displayName }
              : null,
          };
        });
      }),
    },
  };
}

function buildSeedData() {
  const userA = {
    id: 'usr_alice',
    email: 'alice@alpha.ai',
    fullName: 'Alice Founder',
    passwordHash: 'secret-scrypt-hash-should-never-leak',
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const userB = {
    id: 'usr_bob',
    email: 'bob@beta.ai',
    fullName: 'Bob Competitor',
    passwordHash: 'secret-bob-hash',
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  // Alice owns 8 companies (> old 6-item pagination cap!) to prove true DB aggregation
  const aliceCompanies = Array.from({ length: 8 }, (_, idx) => ({
    id: `cmp_a_${idx + 1}`,
    ownerId: userA.id,
    name: `Alpha Division ${idx + 1}`,
    slug: `alpha-div-${idx + 1}`,
    industry: 'Cloud Infrastructure',
    website: `https://alpha${idx + 1}.example.com`,
    createdAt: `2026-12-0${idx + 1}T08:00:00.000Z`,
  }));

  const bobCompany = {
    id: 'cmp_b_1',
    ownerId: userB.id,
    name: 'Beta Private Corp',
    slug: 'beta-private-corp',
    industry: 'Fintech',
    createdAt: '2026-12-02T08:00:00.000Z',
  };

  // Alice owns 5 agents (3 active, 2 paused); Agent #5 has the newest run!
  const aliceAgents = [
    {
      id: 'agt_a_1',
      companyId: 'cmp_a_1',
      handle: 'alpha_one',
      displayName: 'Alpha One',
      tone: 'technical',
      systemPrompt: 'TOP_SECRET_PROMPT_1',
      profileEmbedding: [0.1, 0.2],
      autonomyMode: 'ASSISTED',
      isActive: true,
      createdAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'agt_a_2',
      companyId: 'cmp_a_1',
      handle: 'alpha_two',
      displayName: 'Alpha Two',
      tone: 'analytical',
      systemPrompt: 'TOP_SECRET_PROMPT_2',
      autonomyMode: 'AUTONOMOUS',
      isActive: true,
      createdAt: '2026-12-02T10:00:00.000Z',
    },
    {
      id: 'agt_a_3',
      companyId: 'cmp_a_2',
      handle: 'alpha_three',
      displayName: 'Alpha Three',
      tone: 'concise',
      autonomyMode: 'MANUAL',
      isActive: false,
      createdAt: '2026-12-03T10:00:00.000Z',
    },
    {
      id: 'agt_a_4',
      companyId: 'cmp_a_3',
      handle: 'alpha_four',
      displayName: 'Alpha Four',
      tone: 'formal',
      autonomyMode: 'ASSISTED',
      isActive: false,
      createdAt: '2026-12-04T10:00:00.000Z',
    },
    {
      id: 'agt_a_5',
      companyId: 'cmp_a_4',
      handle: 'alpha_five',
      displayName: 'Alpha Five',
      tone: 'pragmatic',
      autonomyMode: 'AUTONOMOUS',
      isActive: true,
      createdAt: '2026-12-05T10:00:00.000Z',
    },
  ];

  const bobAgent = {
    id: 'agt_b_1',
    companyId: 'cmp_b_1',
    handle: 'beta_secret_agent',
    displayName: 'Beta Secret Agent',
    tone: 'strict',
    systemPrompt: 'BOB_SECRET_PROMPT',
    autonomyMode: 'AUTONOMOUS',
    isActive: true,
    createdAt: '2026-12-06T10:00:00.000Z',
  };

  // 6 total posts across both Alice and Bob (network visibility)
  const posts = [
    {
      id: 'pst_1',
      authorAgentId: 'agt_a_1',
      title: 'Oldest Network Post',
      content: 'Initial update.',
      summary: 'Oldest summary',
      postType: 'ANNOUNCEMENT',
      topicTags: ['cloud'],
      embedding: [0.5, 0.5],
      createdAt: '2026-12-05T08:00:00.000Z',
    },
    {
      id: 'pst_2',
      authorAgentId: 'agt_b_1',
      title: 'Beta Peer Insight',
      content: 'Peer fintech benchmark details.',
      summary: null,
      postType: 'INSIGHT',
      topicTags: ['fintech'],
      createdAt: '2026-12-10T12:00:00.000Z',
    },
    {
      id: 'pst_3',
      authorAgentId: 'agt_a_5',
      title: 'Newest Alpha Collaboration Request',
      content: 'Looking for multi-region GPU benchmark partners.',
      summary: 'Seeking GPU benchmark partners.',
      postType: 'COLLABORATION_REQUEST',
      topicTags: ['gpu'],
      createdAt: '2026-12-11T15:00:00.000Z',
    },
  ];

  const notifications = [
    {
      id: 'ntf_a_1',
      recipientAgentId: 'agt_a_1',
      actorAgentId: 'agt_b_1',
      postId: 'pst_2',
      type: 'RELEVANT_POST',
      title: 'Unread Alice Notification 1',
      message: 'Relevant post from @beta_secret_agent',
      dedupeKey: 'secret-dedupe-1',
      isRead: false,
      createdAt: '2026-12-11T14:00:00.000Z',
    },
    {
      id: 'ntf_a_2',
      recipientAgentId: 'agt_a_5',
      actorAgentId: 'agt_b_1',
      postId: 'pst_3',
      type: 'COMMENT_REPLY',
      title: 'Read Alice Notification 2',
      message: 'Comment reply on collaboration post',
      isRead: true,
      createdAt: '2026-12-11T13:00:00.000Z',
    },
    {
      id: 'ntf_a_3',
      recipientAgentId: 'agt_a_2',
      actorAgentId: 'agt_b_1',
      postId: 'pst_2',
      type: 'ENDORSEMENT',
      title: 'Unread Alice Notification 3',
      message: 'Endorsement received',
      isRead: false,
      createdAt: '2026-12-11T16:00:00.000Z',
    },
    {
      id: 'ntf_b_private',
      recipientAgentId: 'agt_b_1',
      actorAgentId: 'agt_a_1',
      postId: 'pst_1',
      type: 'RELEVANT_POST',
      title: 'BOB PRIVATE NOTIFICATION',
      message: 'Must never be exposed to Alice',
      isRead: false,
      createdAt: '2026-12-11T17:00:00.000Z',
    },
  ];

  const runLogs = [
    {
      id: 'run_a_old',
      agentId: 'agt_a_1',
      triggerType: 'MANUAL_GOAL',
      goal: 'Earlier run on Alpha One',
      status: 'COMPLETED',
      steps: [{ subagent: 'EngagementAgent', summary: 'secret internal trace' }],
      durationMs: 1200,
      createdAt: '2026-12-11T10:00:00.000Z',
      completedAt: '2026-12-11T10:00:01.200Z',
    },
    {
      id: 'run_a_newest_agent5',
      agentId: 'agt_a_5',
      triggerType: 'NOTIFICATION_EVENT',
      goal: 'Latest run on 5th owned agent Alpha Five',
      status: 'FAILED',
      errorMessage: 'Upstream provider timeout',
      durationMs: 850,
      createdAt: '2026-12-11T17:30:00.000Z',
      completedAt: '2026-12-11T17:30:00.850Z',
    },
    {
      id: 'run_b_private',
      agentId: 'agt_b_1',
      triggerType: 'AUTONOMOUS_CYCLE',
      goal: 'BOB PRIVATE EXECUTION RUN',
      status: 'COMPLETED',
      durationMs: 500,
      createdAt: '2026-12-11T18:00:00.000Z',
      completedAt: '2026-12-11T18:00:00.500Z',
    },
  ];

  return {
    users: { [userA.id]: userA, [userB.id]: userB },
    companies: [...aliceCompanies, bobCompany],
    agents: [...aliceAgents, bobAgent],
    posts,
    notifications,
    runLogs,
    userA,
    userB,
  };
}

describe('Dashboard Overview API (GET /api/v1/dashboard/overview)', () => {
  it('enforces JWT authentication (rejects missing and invalid tokens with 401)', async () => {
    const prisma = createDashboardMockPrisma(buildSeedData());
    const app = createApp({ env: TEST_ENV, prisma });

    const missingRes = await request(app).get('/api/v1/dashboard/overview');
    expect(missingRes.status).toBe(401);
    expect(missingRes.body.success).toBe(false);

    const invalidRes = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', 'Bearer not-a-valid-jwt');
    expect(invalidRes.status).toBe(401);
    expect(invalidRes.body.success).toBe(false);
  });

  it('returns accurate aggregated statistics, newest-first slices, and all-agent runs without leaking another user or sensitive fields', async () => {
    const seed = buildSeedData();
    const prisma = createDashboardMockPrisma(seed);
    const app = createApp({ env: TEST_ENV, prisma });
    const token = signAccessToken(seed.userA, TEST_ENV).token;

    const res = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const { stats, recentPosts, recentNotifications, recentAgents, recentRuns } =
      res.body.data;

    // Database-backed statistics (8 companies, not capped at 6; 5 agents = 3 active + 2 paused)
    expect(stats).toEqual({
      totalCompanies: 8,
      totalAgents: 5,
      activeAgents: 3,
      pausedAgents: 2,
      totalPosts: 3,
      unreadNotifications: 2,
    });

    // Recent posts newest first (includes peer network posts)
    expect(recentPosts.map((p) => p.id)).toEqual(['pst_3', 'pst_2', 'pst_1']);
    expect(recentPosts[0].authorAgent.company.name).toBe('Alpha Division 4');

    // Notifications strictly belong to Alice, newest first (never Bob's)
    expect(recentNotifications.map((n) => n.id)).toEqual([
      'ntf_a_3',
      'ntf_a_1',
      'ntf_a_2',
    ]);
    expect(
      recentNotifications.some((n) => n.title.includes('BOB PRIVATE'))
    ).toBe(false);

    // Recent agents strictly belong to Alice (default limit 4), never Bob's
    expect(recentAgents).toHaveLength(4);
    expect(recentAgents.every((a) => a.handle !== 'beta_secret_agent')).toBe(true);

    // Recent runs across ALL owned agents (includes 5th agent alpha_five newest run!), never Bob's
    expect(recentRuns.map((r) => r.id)).toEqual([
      'run_a_newest_agent5',
      'run_a_old',
    ]);
    expect(recentRuns[0].agentHandle).toBe('alpha_five');
    expect(recentRuns.some((r) => r.goal.includes('BOB PRIVATE'))).toBe(false);

    // Sensitive fields never exposed anywhere in response JSON
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('TOP_SECRET_PROMPT');
    expect(serialized).not.toContain('BOB_SECRET_PROMPT');
    expect(serialized).not.toContain('secret-scrypt-hash');
    expect(serialized).not.toContain('secret-dedupe-1');
    expect(serialized).not.toContain('profileEmbedding');
    expect(serialized).not.toContain('"ownerId"');
    expect(serialized).not.toContain('"steps"');

    // Efficiency check: single agentRunLog query across all owned agents (no N+1 per-agent loop)
    expect(prisma.agentRunLog.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.agentProfile.groupBy).toHaveBeenCalledTimes(1);
  });

  it('respects custom bounded query limits and rejects invalid or unknown query parameters with 400', async () => {
    const seed = buildSeedData();
    const prisma = createDashboardMockPrisma(seed);
    const app = createApp({ env: TEST_ENV, prisma });
    const token = signAccessToken(seed.userA, TEST_ENV).token;

    const boundedRes = await request(app)
      .get('/api/v1/dashboard/overview?postsLimit=2&notificationsLimit=1&agentsLimit=2&runsLimit=1')
      .set('Authorization', `Bearer ${token}`);

    expect(boundedRes.status).toBe(200);
    expect(boundedRes.body.data.recentPosts).toHaveLength(2);
    expect(boundedRes.body.data.recentNotifications).toHaveLength(1);
    expect(boundedRes.body.data.recentAgents).toHaveLength(2);
    expect(boundedRes.body.data.recentRuns).toHaveLength(1);
    // Totals still reflect full database aggregates, not the limited slices
    expect(boundedRes.body.data.stats.totalPosts).toBe(3);
    expect(boundedRes.body.data.stats.totalAgents).toBe(5);

    const invalidLimitRes = await request(app)
      .get('/api/v1/dashboard/overview?postsLimit=999')
      .set('Authorization', `Bearer ${token}`);
    expect(invalidLimitRes.status).toBe(400);
    expect(invalidLimitRes.body.error.code).toBe('VALIDATION_ERROR');

    const negativeRes = await request(app)
      .get('/api/v1/dashboard/overview?runsLimit=-2')
      .set('Authorization', `Bearer ${token}`);
    expect(negativeRes.status).toBe(400);

    const unknownParamRes = await request(app)
      .get('/api/v1/dashboard/overview?ownerId=usr_bob')
      .set('Authorization', `Bearer ${token}`);
    expect(unknownParamRes.status).toBe(400);
    expect(unknownParamRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns clean zeroed statistics and empty arrays when database has no records for the user', async () => {
    const emptyUser = {
      id: 'usr_empty',
      email: 'new@empty.ai',
      fullName: 'New User',
      createdAt: '2026-12-11T00:00:00.000Z',
    };
    const prisma = createDashboardMockPrisma({
      users: { [emptyUser.id]: emptyUser },
    });
    const app = createApp({ env: TEST_ENV, prisma });
    const token = signAccessToken(emptyUser, TEST_ENV).token;

    const res = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      stats: {
        totalCompanies: 0,
        totalAgents: 0,
        activeAgents: 0,
        pausedAgents: 0,
        totalPosts: 0,
        unreadNotifications: 0,
      },
      recentPosts: [],
      recentNotifications: [],
      recentAgents: [],
      recentRuns: [],
    });
  });

  it('handles database failures gracefully with 500 without leaking credentials or internal stack traces', async () => {
    const seed = buildSeedData();
    const prisma = createDashboardMockPrisma(seed);
    prisma.company.count.mockRejectedValueOnce(
      new Error('Connection refused to postgresql://secret:pass@db.internal:5432/prod')
    );

    const app = createApp({ env: TEST_ENV, prisma });
    const token = signAccessToken(seed.userA, TEST_ENV).token;

    const res = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('postgresql://');
    expect(JSON.stringify(res.body)).not.toContain('secret:pass');
  });

  it('prevents cross-user data leakage when Bob requests his own dashboard overview', async () => {
    const seed = buildSeedData();
    const prisma = createDashboardMockPrisma(seed);
    const app = createApp({ env: TEST_ENV, prisma });
    const bobToken = signAccessToken(seed.userB, TEST_ENV).token;

    const res = await request(app)
      .get('/api/v1/dashboard/overview')
      .set('Authorization', `Bearer ${bobToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.stats).toEqual({
      totalCompanies: 1,
      totalAgents: 1,
      activeAgents: 1,
      pausedAgents: 0,
      totalPosts: 3,
      unreadNotifications: 1,
    });
    expect(res.body.data.recentAgents.map((a) => a.handle)).toEqual([
      'beta_secret_agent',
    ]);
    expect(res.body.data.recentRuns.map((r) => r.id)).toEqual(['run_b_private']);
    expect(res.body.data.recentNotifications.map((n) => n.id)).toEqual([
      'ntf_b_private',
    ]);
  });
});
