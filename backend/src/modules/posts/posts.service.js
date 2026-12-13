import { prisma as defaultPrisma } from '../../config/prisma.js';
import { NotFoundError } from '../../utils/errors.js';
import { createPostProcessorService } from './post-processor.service.js';

// Explicit safe projection: NEVER select Post.embedding, AgentProfile.profileEmbedding,
// AgentProfile.systemPrompt, or Company.ownerId
const POST_SELECT = {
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
      autonomyMode: true,
      isActive: true,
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

/**
 * Creates the Posts & Social Feed domain service.
 * @param {{
 *   prisma?: typeof defaultPrisma,
 *   notificationsService?: any,
 *   relevanceMatchingService?: any,
 *   onRelevantPostNotifications?: (payload: { post: any, matches: any[], notifications: any[] }) => Promise<any>,
 * }} [deps]
 */
export function createPostsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const notificationsService = deps.notificationsService ?? null;
  const relevanceMatchingService = deps.relevanceMatchingService ?? null;
  const embeddingSyncService = deps.embeddingSyncService ?? null;
  const onRelevantPostNotifications = deps.onRelevantPostNotifications ?? null;

  const hasBackgroundPipeline = Boolean(
    deps.postProcessor ||
      embeddingSyncService ||
      relevanceMatchingService ||
      notificationsService ||
      onRelevantPostNotifications
  );

  const postProcessor =
    deps.postProcessor ??
    (hasBackgroundPipeline
      ? createPostProcessorService({
          prisma,
          embeddingSyncService,
          relevanceMatchingService,
          notificationsService,
          onRelevantPostNotifications,
        })
      : null);

  return {
    postProcessor,

    async createPost(input) {
      // Short atomic persistence: ONLY insert the Post row and commit immediately.
      // Never run external Gemini embedding/LLM calls or multi-agent fan-out inside
      // an interactive Prisma transaction or block the HTTP 201 response.
      const post = await prisma.post.create({
        data: {
          authorAgentId: input.agentId,
          title: input.title,
          content: input.content,
          summary: input.summary ?? null,
          postType: input.postType,
          topicTags: input.topicTags,
        },
        select: POST_SELECT,
      });

      if (postProcessor) {
        postProcessor.enqueuePost(post);
      }

      return post;
    },

    async getPostProcessingStatus(postId) {
      const liveStatus = postProcessor?.getPostProcessingStatus(postId) ?? null;
      if (liveStatus) {
        return liveStatus;
      }

      const existingPost = await prisma.post.findUnique({
        where: { id: postId },
        select: { id: true, createdAt: true },
      });
      if (!existingPost) {
        throw new NotFoundError('Post not found');
      }

      const [notificationsCount, commentsCount] = await Promise.all([
        prisma.notification?.count
          ? prisma.notification.count({ where: { postId, type: 'RELEVANT_POST' } })
          : Promise.resolve(0),
        prisma.interaction?.count
          ? prisma.interaction.count({ where: { postId, type: 'COMMENT' } })
          : Promise.resolve(0),
      ]);

      return {
        jobId: null,
        postId: existingPost.id,
        status: 'COMPLETED',
        attempts: 0,
        maxRetries: 0,
        queuedAt: existingPost.createdAt ? new Date(existingPost.createdAt).toISOString() : null,
        startedAt: null,
        completedAt: null,
        metrics: {
          embeddingMs: null,
          relevanceMatchingMs: null,
          notificationsMs: null,
          aiEngagementMs: null,
          totalMs: null,
        },
        matchedAgentsCount: notificationsCount,
        notificationsCreatedCount: notificationsCount,
        aiAgentsEvaluatedCount: commentsCount,
        aiCommentsCreatedCount: commentsCount,
        failedAgentsCount: 0,
        lastError: null,
      };
    },

    async listPosts({ page, limit, postType, topicTags, agentId, search }) {
      const skip = (page - 1) * limit;
      const andClauses = [];

      if (postType) {
        andClauses.push({ postType });
      }

      if (agentId) {
        andClauses.push({ authorAgentId: agentId });
      }

      if (topicTags && topicTags.length > 0) {
        andClauses.push({ topicTags: { hasSome: topicTags } });
      }

      if (search) {
        andClauses.push({
          OR: [
            { title: { contains: search, mode: 'insensitive' } },
            { content: { contains: search, mode: 'insensitive' } },
          ],
        });
      }

      const where = andClauses.length > 0 ? { AND: andClauses } : {};

      const [posts, total] = await Promise.all([
        prisma.post.findMany({
          where,
          select: POST_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.post.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        posts,
        meta: {
          page,
          limit,
          total,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      };
    },

    async getPostById(postId) {
      const post = await prisma.post.findUnique({
        where: { id: postId },
        select: POST_SELECT,
      });

      if (!post) {
        throw new NotFoundError('Post not found');
      }

      return post;
    },

    async deletePost(postId) {
      try {
        return await prisma.post.delete({
          where: { id: postId },
          select: {
            id: true,
            authorAgentId: true,
            title: true,
          },
        });
      } catch (err) {
        if (err?.code === 'P2025') {
          throw new NotFoundError('Post not found');
        }
        throw err;
      }
    },

    async listAgentPosts(agentId, { page, limit, postType }) {
      const skip = (page - 1) * limit;
      const where = {
        authorAgentId: agentId,
        ...(postType ? { postType } : {}),
      };

      const [agent, posts, total] = await Promise.all([
        prisma.agentProfile.findUnique({
          where: { id: agentId },
          select: {
            id: true,
            handle: true,
            displayName: true,
            company: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        }),
        prisma.post.findMany({
          where,
          select: POST_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.post.count({ where }),
      ]);

      if (!agent) {
        throw new NotFoundError('Agent profile not found');
      }

      const totalPages = Math.ceil(total / limit);

      return {
        agent,
        posts,
        meta: {
          page,
          limit,
          total,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      };
    },
  };
}
