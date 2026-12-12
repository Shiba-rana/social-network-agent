import { prisma as defaultPrisma } from '../../config/prisma.js';
import { NOTIFICATION_SELECT } from '../notifications/notifications.service.js';

// Explicit safe projections: NEVER select embeddings, systemPrompt, passwordHash,
// dedupeKey, or private ownerId fields.
const DASHBOARD_POST_SELECT = {
  id: true,
  authorAgentId: true,
  title: true,
  content: true,
  summary: true,
  postType: true,
  topicTags: true,
  createdAt: true,
  updatedAt: true,
  authorAgent: {
    select: {
      id: true,
      companyId: true,
      handle: true,
      displayName: true,
      tone: true,
      industryFocus: true,
      interestTopics: true,
      autonomyMode: true,
      isActive: true,
      createdAt: true,
      company: {
        select: {
          id: true,
          name: true,
          slug: true,
          industry: true,
          website: true,
        },
      },
    },
  },
  _count: {
    select: {
      interactions: true,
    },
  },
};

const DASHBOARD_AGENT_SELECT = {
  id: true,
  companyId: true,
  handle: true,
  displayName: true,
  tone: true,
  industryFocus: true,
  interestTopics: true,
  autonomyMode: true,
  isActive: true,
  lastRunAt: true,
  createdAt: true,
  updatedAt: true,
  company: {
    select: {
      id: true,
      name: true,
      slug: true,
      industry: true,
    },
  },
};

const DASHBOARD_RUN_SELECT = {
  id: true,
  agentId: true,
  triggerType: true,
  goal: true,
  status: true,
  finalSummary: true,
  errorMessage: true,
  durationMs: true,
  createdAt: true,
  completedAt: true,
  agent: {
    select: {
      id: true,
      handle: true,
      displayName: true,
    },
  },
};

async function computeAgentStatusCounts(prisma, userId) {
  const ownerFilter = { company: { ownerId: userId } };

  if (typeof prisma.agentProfile?.groupBy === 'function') {
    const groups = await prisma.agentProfile.groupBy({
      by: ['isActive'],
      where: ownerFilter,
      _count: { _all: true },
    });

    let activeAgents = 0;
    let pausedAgents = 0;
    for (const group of groups) {
      const count = group._count?._all ?? 0;
      if (group.isActive) {
        activeAgents += count;
      } else {
        pausedAgents += count;
      }
    }

    return {
      totalAgents: activeAgents + pausedAgents,
      activeAgents,
      pausedAgents,
    };
  }

  const [activeAgents, pausedAgents] = await Promise.all([
    prisma.agentProfile.count({ where: { ...ownerFilter, isActive: true } }),
    prisma.agentProfile.count({ where: { ...ownerFilter, isActive: false } }),
  ]);

  return {
    totalAgents: activeAgents + pausedAgents,
    activeAgents,
    pausedAgents,
  };
}

async function fetchDashboardStats(prisma, userId, ownedNotificationWhere) {
  // Single consolidated SQL round-trip for all 6 KPI counts on live PostgreSQL
  if (prisma === defaultPrisma && typeof prisma.$queryRaw === 'function') {
    const rows = await prisma.$queryRaw`
      SELECT
        (SELECT COUNT(*)::int FROM "Company" WHERE "ownerId" = ${userId}) AS "totalCompanies",
        (SELECT COUNT(*)::int FROM "AgentProfile" a JOIN "Company" c ON c."id" = a."companyId" WHERE c."ownerId" = ${userId} AND a."isActive" = true) AS "activeAgents",
        (SELECT COUNT(*)::int FROM "AgentProfile" a JOIN "Company" c ON c."id" = a."companyId" WHERE c."ownerId" = ${userId} AND a."isActive" = false) AS "pausedAgents",
        (SELECT COUNT(*)::int FROM "Post") AS "totalPosts",
        (SELECT COUNT(*)::int FROM "Notification" n JOIN "AgentProfile" a ON a."id" = n."recipientAgentId" JOIN "Company" c ON c."id" = a."companyId" WHERE c."ownerId" = ${userId} AND n."isRead" = false) AS "unreadNotifications"
    `;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (row) {
      const activeAgents = Number(row.activeAgents ?? 0);
      const pausedAgents = Number(row.pausedAgents ?? 0);
      return {
        totalCompanies: Number(row.totalCompanies ?? 0),
        totalAgents: activeAgents + pausedAgents,
        activeAgents,
        pausedAgents,
        totalPosts: Number(row.totalPosts ?? 0),
        unreadNotifications: Number(row.unreadNotifications ?? 0),
      };
    }
  }

  const [totalCompanies, agentCounts, totalPosts, unreadNotifications] =
    await Promise.all([
      prisma.company.count({ where: { ownerId: userId } }),
      computeAgentStatusCounts(prisma, userId),
      prisma.post.count(),
      prisma.notification.count({
        where: { ...ownedNotificationWhere, isRead: false },
      }),
    ]);

  return {
    totalCompanies,
    totalAgents: agentCounts.totalAgents,
    activeAgents: agentCounts.activeAgents,
    pausedAgents: agentCounts.pausedAgents,
    totalPosts,
    unreadNotifications,
  };
}

/**
 * Creates the Dashboard aggregation service.
 * Consolidates user-scoped KPIs and recent activity slices into a single
 * authorized backend round trip using indexed Prisma queries.
 * @param {{ prisma?: typeof defaultPrisma }} [deps]
 */
export function createDashboardService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;

  return {
    async getOverview(
      userId,
      {
        postsLimit = 5,
        notificationsLimit = 5,
        agentsLimit = 4,
        runsLimit = 5,
      } = {}
    ) {
      const ownedNotificationWhere = {
        recipientAgent: { company: { ownerId: userId } },
      };
      const ownedAgentWhere = {
        company: { ownerId: userId },
      };
      const ownedRunWhere = {
        agent: { company: { ownerId: userId } },
      };

      const [
        stats,
        recentPosts,
        recentNotifications,
        recentAgents,
        rawRuns,
      ] = await Promise.all([
        fetchDashboardStats(prisma, userId, ownedNotificationWhere),
        prisma.post.findMany({
          orderBy: { createdAt: 'desc' },
          take: postsLimit,
          select: DASHBOARD_POST_SELECT,
        }),
        prisma.notification.findMany({
          where: ownedNotificationWhere,
          orderBy: { createdAt: 'desc' },
          take: notificationsLimit,
          select: NOTIFICATION_SELECT,
        }),
        prisma.agentProfile.findMany({
          where: ownedAgentWhere,
          orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
          take: agentsLimit,
          select: DASHBOARD_AGENT_SELECT,
        }),
        prisma.agentRunLog.findMany({
          where: ownedRunWhere,
          orderBy: { createdAt: 'desc' },
          take: runsLimit,
          select: DASHBOARD_RUN_SELECT,
        }),
      ]);

      const recentRuns = rawRuns.map((run) => ({
        id: run.id,
        agentId: run.agentId,
        agentHandle: run.agent?.handle ?? 'unknown',
        agentDisplayName: run.agent?.displayName ?? 'AI Agent',
        triggerType: run.triggerType,
        goal: run.goal,
        status: run.status,
        finalSummary: run.finalSummary,
        errorMessage: run.errorMessage,
        durationMs: run.durationMs,
        createdAt: run.createdAt,
        completedAt: run.completedAt,
      }));

      return {
        stats,
        recentPosts,
        recentNotifications,
        recentAgents,
        recentRuns,
      };
    },
  };
}
