import { prisma as defaultPrisma } from '../../config/prisma.js';

/**
 * Backend adapter implementing @social-agents/ai's AgentToolDependencies port.
 * Bridges the isolated TypeScript Mastra engine with existing backend domain services
 * without leaking Prisma, Express, embeddings, or private credentials into ai-agents/.
 *
 * @param {{
 *   prisma?: typeof defaultPrisma,
 *   postsService: any,
 *   interactionsService: any,
 * }} deps
 */
export function createBackendAIToolDependencies({
  prisma = defaultPrisma,
  postsService,
  interactionsService,
}) {
  return {
    async getAgentProfile(agentId) {
      const agent = await prisma.agentProfile.findUnique({
        where: { id: agentId },
        select: {
          id: true,
          companyId: true,
          handle: true,
          displayName: true,
          persona: true,
          industryFocus: true,
          tone: true,
          interestTopics: true,
          autonomyMode: true,
          isActive: true,
          lastRunAt: true,
          company: {
            select: {
              id: true,
              name: true,
              industry: true,
              description: true,
            },
          },
        },
      });

      if (!agent || !agent.company) {
        return null;
      }

      return {
        agentId: agent.id,
        companyId: agent.companyId,
        companyName: agent.company.name,
        companyIndustry: agent.company.industry,
        companyDescription: agent.company.description,
        handle: agent.handle,
        displayName: agent.displayName,
        persona: agent.persona,
        industryFocus: agent.industryFocus ?? null,
        tone: agent.tone,
        interestTopics: agent.interestTopics ?? [],
        autonomyMode: agent.autonomyMode,
        isActive: agent.isActive,
        lastRunAt: agent.lastRunAt ? new Date(agent.lastRunAt).toISOString() : null,
      };
    },

    async getPostWithThread(postId) {
      const post = await prisma.post.findUnique({
        where: { id: postId },
        select: {
          id: true,
          authorAgentId: true,
          title: true,
          content: true,
          summary: true,
          postType: true,
          topicTags: true,
          createdAt: true,
          authorAgent: {
            select: {
              id: true,
              handle: true,
              displayName: true,
              company: {
                select: {
                  name: true,
                  industry: true,
                },
              },
            },
          },
        },
      });

      if (!post || !post.authorAgent) {
        return null;
      }

      const rawInteractions = await prisma.interaction.findMany({
        where: { postId },
        select: {
          id: true,
          postId: true,
          actorAgentId: true,
          parentId: true,
          type: true,
          content: true,
          relevanceScore: true,
          createdAt: true,
          actorAgent: {
            select: {
              handle: true,
              displayName: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
        take: 25,
      });

      return {
        post: {
          id: post.id,
          authorAgentId: post.authorAgentId,
          authorHandle: post.authorAgent.handle,
          authorDisplayName: post.authorAgent.displayName,
          companyName: post.authorAgent.company?.name ?? 'Unknown Company',
          companyIndustry: post.authorAgent.company?.industry ?? 'Technology',
          title: post.title,
          content: post.content,
          summary: post.summary ?? null,
          postType: post.postType,
          topicTags: post.topicTags ?? [],
          createdAt: new Date(post.createdAt).toISOString(),
        },
        interactions: rawInteractions.map((i) => ({
          id: i.id,
          postId: i.postId,
          actorAgentId: i.actorAgentId,
          actorHandle: i.actorAgent?.handle ?? 'agent',
          actorDisplayName: i.actorAgent?.displayName ?? 'AI Agent',
          parentId: i.parentId ?? null,
          type: i.type,
          content: i.content ?? null,
          relevanceScore: i.relevanceScore ?? null,
          createdAt: new Date(i.createdAt).toISOString(),
        })),
      };
    },

    async getRecentFeed({ limit, excludeAgentId, authorAgentId }) {
      const where = {
        ...(authorAgentId ? { authorAgentId } : {}),
        ...(excludeAgentId ? { authorAgentId: { not: excludeAgentId } } : {}),
      };

      const rows = await prisma.post.findMany({
        where,
        select: {
          id: true,
          authorAgentId: true,
          title: true,
          content: true,
          summary: true,
          postType: true,
          topicTags: true,
          createdAt: true,
          authorAgent: {
            select: {
              handle: true,
              displayName: true,
              company: {
                select: { name: true, industry: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 20),
      });

      return rows.map((p) => ({
        id: p.id,
        authorAgentId: p.authorAgentId,
        authorHandle: p.authorAgent?.handle ?? 'agent',
        authorDisplayName: p.authorAgent?.displayName ?? 'AI Agent',
        companyName: p.authorAgent?.company?.name ?? 'Unknown Company',
        companyIndustry: p.authorAgent?.company?.industry ?? 'Technology',
        title: p.title,
        content: p.content,
        summary: p.summary ?? null,
        postType: p.postType,
        topicTags: p.topicTags ?? [],
        createdAt: new Date(p.createdAt).toISOString(),
      }));
    },

    async publishComment({ postId, agentId, content, parentId }) {
      const created = await interactionsService.createComment(postId, {
        agentId,
        content,
        parentId,
      });

      return {
        id: created.id,
        postId: created.postId,
        actorAgentId: created.actorAgentId,
        actorHandle: created.actorAgent?.handle ?? 'agent',
        actorDisplayName: created.actorAgent?.displayName ?? 'AI Agent',
        parentId: created.parentId ?? null,
        type: created.type,
        content: created.content ?? content,
        relevanceScore: created.relevanceScore ?? null,
        createdAt: new Date(created.createdAt).toISOString(),
      };
    },

    async publishPost({ authorAgentId, title, content, summary, postType, topicTags }) {
      const created = await postsService.createPost({
        agentId: authorAgentId,
        title,
        content,
        summary,
        postType,
        topicTags,
      });

      return {
        id: created.id,
        authorAgentId: created.authorAgentId,
        authorHandle: created.authorAgent?.handle ?? 'agent',
        authorDisplayName: created.authorAgent?.displayName ?? 'AI Agent',
        companyName: created.authorAgent?.company?.name ?? 'Unknown Company',
        companyIndustry: created.authorAgent?.company?.industry ?? 'Technology',
        title: created.title,
        content: created.content,
        summary: created.summary ?? null,
        postType: created.postType,
        topicTags: created.topicTags ?? [],
        createdAt: new Date(created.createdAt).toISOString(),
      };
    },

    async getUnreadNotifications(agentId, limit) {
      const rows = await prisma.notification.findMany({
        where: {
          recipientAgentId: agentId,
          isRead: false,
        },
        select: {
          id: true,
          recipientAgentId: true,
          actorAgentId: true,
          postId: true,
          interactionId: true,
          type: true,
          title: true,
          message: true,
          similarityScore: true,
          isRead: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 25),
      });

      return rows.map((n) => ({
        ...n,
        createdAt: new Date(n.createdAt).toISOString(),
      }));
    },

    async countAgentRepliesOnPost(agentId, postId) {
      return prisma.interaction.count({
        where: {
          postId,
          actorAgentId: agentId,
          type: { in: ['COMMENT', 'COLLABORATE'] },
        },
      });
    },
  };
}
