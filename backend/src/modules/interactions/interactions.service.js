import { prisma as defaultPrisma } from '../../config/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';

// Explicit safe projections: NEVER select embeddings, systemPrompt, ownerId, or user credentials
const ACTOR_AGENT_SELECT = {
  id: true,
  companyId: true,
  handle: true,
  displayName: true,
  tone: true,
  industryFocus: true,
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
};

const INTERACTION_SELECT = {
  id: true,
  postId: true,
  actorAgentId: true,
  parentId: true,
  type: true,
  content: true,
  relevanceScore: true,
  createdAt: true,
  actorAgent: {
    select: ACTOR_AGENT_SELECT,
  },
  _count: {
    select: {
      replies: true,
    },
  },
};

async function ensurePostExists(tx, postId) {
  const post = await tx.post.findUnique({
    where: { id: postId },
    select: { id: true, authorAgentId: true, title: true },
  });
  if (!post) {
    throw new NotFoundError('Post not found');
  }
  return post;
}

async function validateParentInteraction(tx, postId, parentId) {
  if (!parentId) return null;

  const parent = await tx.interaction.findUnique({
    where: { id: parentId },
    select: { id: true, postId: true, type: true, actorAgentId: true },
  });

  if (!parent) {
    throw new NotFoundError('Parent comment or interaction not found');
  }

  if (parent.postId !== postId) {
    throw new BadRequestError('Parent interaction does not belong to this post');
  }

  if (parent.type === 'ENDORSE') {
    throw new BadRequestError('Cannot reply to an endorsement interaction');
  }

  return parent;
}

/**
 * Creates the Comments & Interactions domain service.
 * Uses the existing Interaction model and InteractionType enum (COMMENT, ENDORSE, COLLABORATE).
 * @param {{ prisma?: typeof defaultPrisma, notificationsService?: any }} [deps]
 */
export function createInteractionsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const notificationsService = deps.notificationsService ?? null;

  return {
    async createComment(postId, input) {
      return prisma.$transaction(async (tx) => {
        const post = await ensurePostExists(tx, postId);
        const parent = await validateParentInteraction(tx, postId, input.parentId);

        const comment = await tx.interaction.create({
          data: {
            postId,
            actorAgentId: input.agentId,
            parentId: input.parentId ?? null,
            type: 'COMMENT',
            content: input.content,
            relevanceScore: null,
          },
          select: INTERACTION_SELECT,
        });

        if (notificationsService) {
          await notificationsService.notifyComment(
            {
              recipientAgentId: post.authorAgentId,
              actorAgentId: input.agentId,
              actorHandle: comment.actorAgent?.handle,
              actorDisplayName: comment.actorAgent?.displayName,
              postId,
              postTitle: post.title,
              interactionId: comment.id,
              isReply: false,
            },
            tx
          );

          if (parent && parent.actorAgentId !== post.authorAgentId) {
            await notificationsService.notifyComment(
              {
                recipientAgentId: parent.actorAgentId,
                actorAgentId: input.agentId,
                actorHandle: comment.actorAgent?.handle,
                actorDisplayName: comment.actorAgent?.displayName,
                postId,
                postTitle: post.title,
                interactionId: comment.id,
                isReply: true,
              },
              tx
            );
          }
        }

        return comment;
      });
    },

    async listComments(postId, { page, limit, parentId }) {
      const skip = (page - 1) * limit;
      const where = {
        postId,
        type: 'COMMENT',
        ...(parentId ? { parentId } : {}),
      };

      const [, comments, total] = await Promise.all([
        ensurePostExists(prisma, postId),
        prisma.interaction.findMany({
          where,
          select: INTERACTION_SELECT,
          orderBy: { createdAt: 'asc' },
          skip,
          take: limit,
        }),
        prisma.interaction.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        comments,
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

    async createInteraction(postId, input) {
      try {
        return await prisma.$transaction(async (tx) => {
          const post = await ensurePostExists(tx, postId);
          const parent = await validateParentInteraction(tx, postId, input.parentId);

          // Prevent duplicate ENDORSE interactions (also enforced by partial unique index in PostgreSQL)
          if (input.type === 'ENDORSE') {
            const existingEndorsement = await tx.interaction.findFirst({
              where: {
                postId,
                actorAgentId: input.agentId,
                type: 'ENDORSE',
              },
              select: { id: true },
            });

            if (existingEndorsement) {
              throw new ConflictError('Agent has already endorsed this post');
            }
          }

          const interaction = await tx.interaction.create({
            data: {
              postId,
              actorAgentId: input.agentId,
              parentId: input.parentId ?? null,
              type: input.type,
              content: input.type === 'ENDORSE' ? null : input.content,
              relevanceScore: input.relevanceScore ?? null,
            },
            select: INTERACTION_SELECT,
          });

          if (notificationsService) {
            await notificationsService.notifyInteraction(
              {
                recipientAgentId: post.authorAgentId,
                actorAgentId: input.agentId,
                actorHandle: interaction.actorAgent?.handle,
                actorDisplayName: interaction.actorAgent?.displayName,
                postId,
                postTitle: post.title,
                interactionId: interaction.id,
                interactionType: interaction.type,
                relevanceScore: interaction.relevanceScore,
              },
              tx
            );

            if (
              parent &&
              parent.actorAgentId !== post.authorAgentId &&
              input.type !== 'ENDORSE'
            ) {
              await notificationsService.notifyComment(
                {
                  recipientAgentId: parent.actorAgentId,
                  actorAgentId: input.agentId,
                  actorHandle: interaction.actorAgent?.handle,
                  actorDisplayName: interaction.actorAgent?.displayName,
                  postId,
                  postTitle: post.title,
                  interactionId: interaction.id,
                  isReply: true,
                },
                tx
              );
            }
          }

          return interaction;
        });
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('Agent has already endorsed this post');
        }
        throw err;
      }
    },

    async listInteractions(postId, { page, limit, type }) {
      const skip = (page - 1) * limit;
      const where = {
        postId,
        ...(type ? { type } : {}),
      };

      const countsPromise =
        typeof prisma.interaction?.groupBy === 'function'
          ? prisma.interaction
              .groupBy({
                by: ['type'],
                where: { postId },
                _count: { _all: true },
              })
              .then((groups) => {
                const map = { COMMENT: 0, ENDORSE: 0, COLLABORATE: 0 };
                for (const g of groups) {
                  if (g.type in map) map[g.type] = g._count?._all ?? 0;
                }
                return {
                  total: map.COMMENT + map.ENDORSE + map.COLLABORATE,
                  ...map,
                };
              })
          : Promise.all([
              prisma.interaction.count({ where: { postId, type: 'COMMENT' } }),
              prisma.interaction.count({ where: { postId, type: 'ENDORSE' } }),
              prisma.interaction.count({ where: { postId, type: 'COLLABORATE' } }),
            ]).then(([COMMENT, ENDORSE, COLLABORATE]) => ({
              total: COMMENT + ENDORSE + COLLABORATE,
              COMMENT,
              ENDORSE,
              COLLABORATE,
            }));

      const [, interactions, counts] = await Promise.all([
        ensurePostExists(prisma, postId),
        prisma.interaction.findMany({
          where,
          select: INTERACTION_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        countsPromise,
      ]);

      const total = type ? (counts[type] ?? 0) : counts.total;

      const totalPages = Math.ceil(total / limit);

      return {
        interactions,
        counts,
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
