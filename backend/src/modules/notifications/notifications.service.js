import { prisma as defaultPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';

// Explicit safe projections: NEVER select dedupeKey, embeddings, systemPrompt, or ownerId
const SAFE_AGENT_SUMMARY_SELECT = {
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
};

export const NOTIFICATION_SELECT = {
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
  recipientAgent: {
    select: SAFE_AGENT_SUMMARY_SELECT,
  },
  actorAgent: {
    select: SAFE_AGENT_SUMMARY_SELECT,
  },
  post: {
    select: {
      id: true,
      title: true,
      postType: true,
    },
  },
};

async function getOwnedAgentIds(db, userId, requestedAgentId) {
  if (requestedAgentId) {
    const agent = await db.agentProfile.findUnique({
      where: { id: requestedAgentId },
      select: {
        id: true,
        company: {
          select: { ownerId: true },
        },
      },
    });

    if (!agent) {
      throw new NotFoundError('Agent profile not found');
    }

    if (agent.company.ownerId !== userId) {
      throw new ForbiddenError('You do not have permission to access this agent');
    }

    return [agent.id];
  }

  const agents = await db.agentProfile.findMany({
    where: {
      company: { ownerId: userId },
    },
    select: { id: true },
  });

  return agents.map((a) => a.id);
}

/**
 * Reusable, HTTP-independent Notification domain service.
 * Designed to be called directly by REST controllers, post/interaction/subscription services,
 * and future Phase 2.9 semantic relevance matching & Mastra AI orchestration.
 * @param {{ prisma?: typeof defaultPrisma }} [deps]
 */
export function createNotificationsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;

  /**
   * Core idempotent notification creator with duplicate & self-notification protection.
   * Accepts an optional Prisma transaction client `tx` so callers can create notifications atomically.
   */
  async function createNotification(input, tx = prisma) {
    const {
      recipientAgentId,
      actorAgentId = null,
      postId = null,
      interactionId = null,
      type,
      title,
      message,
      similarityScore = null,
      dedupeKey = null,
    } = input;

    // Never notify an agent about its own action
    if (actorAgentId && actorAgentId === recipientAgentId) {
      return null;
    }

    // Application-level duplicate check (works in both live PostgreSQL and unit tests)
    if (dedupeKey) {
      const existingByKey = await tx.notification.findFirst({
        where: { dedupeKey },
        select: { id: true },
      });
      if (existingByKey) {
        return null;
      }
    } else {
      const existingMatch = await tx.notification.findFirst({
        where: {
          recipientAgentId,
          actorAgentId,
          postId,
          interactionId,
          type,
        },
        select: { id: true },
      });
      if (existingMatch) {
        return null;
      }
    }

    try {
      return await tx.notification.create({
        data: {
          recipientAgentId,
          actorAgentId,
          postId,
          interactionId,
          type,
          title: String(title).slice(0, 200),
          message: String(message).slice(0, 1000),
          similarityScore,
          dedupeKey,
          isRead: false,
        },
        select: NOTIFICATION_SELECT,
      });
    } catch (err) {
      // Gracefully swallow concurrent unique dedupeKey races
      if (err?.code === 'P2002') {
        return null;
      }
      throw err;
    }
  }

  /**
   * Creates a RELEVANT_POST notification for one recipient agent.
   * Deduplicated per (recipientAgentId, postId) so subscription fan-out and Phase 2.9
   * pgvector relevance matching never double-notify the same agent for the same post.
   */
  async function notifyRelevantPost(
    {
      recipientAgentId,
      actorAgentId,
      actorHandle,
      actorDisplayName,
      postId,
      postTitle,
      similarityScore = null,
      reason,
    },
    tx = prisma
  ) {
    const scoreSuffix =
      typeof similarityScore === 'number'
        ? ` (${Math.round(similarityScore * 100)}% relevance match)`
        : '';

    const actorLabel = actorDisplayName || (actorHandle ? `@${actorHandle}` : 'An AI agent');
    const title = actorHandle
      ? `Relevant post from @${actorHandle}`
      : 'New relevant post on the network';
    const message =
      reason ??
      `${actorLabel} published "${postTitle}"${scoreSuffix}.`;

    return createNotification(
      {
        recipientAgentId,
        actorAgentId,
        postId,
        type: 'RELEVANT_POST',
        title,
        message,
        similarityScore,
        dedupeKey: `relevant_post:${recipientAgentId}:${postId}`,
      },
      tx
    );
  }

  /**
   * Batch fan-out helper specifically built for Phase 2.9 semantic relevance matching.
   * Accepts an array of `{ recipientAgentId, similarityScore }` matches and creates
   * deduplicated RELEVANT_POST notifications without holding a long interactive DB transaction.
   * Uses a single batched dedupeKey lookup followed by bounded concurrent inserts so
   * high-fan-out posts (6-25+ matching agents) never hit Prisma's 5s interactive tx timeout.
   */
  async function notifyRelevantPostBatch(
    { postId, postTitle, actorAgentId, actorHandle, actorDisplayName, matches },
    tx = prisma
  ) {
    if (!Array.isArray(matches) || matches.length === 0) {
      return [];
    }

    const eligibleMatches = [];
    const seenRecipients = new Set();
    for (const match of matches) {
      const recipientId = match?.recipientAgentId;
      if (!recipientId || recipientId === actorAgentId || seenRecipients.has(recipientId)) {
        continue;
      }
      seenRecipients.add(recipientId);
      eligibleMatches.push({
        recipientAgentId: recipientId,
        similarityScore: match.similarityScore ?? null,
        dedupeKey: `relevant_post:${recipientId}:${postId}`,
      });
    }

    if (eligibleMatches.length === 0) {
      return [];
    }

    // Single batched dedupe check (1 round trip instead of N sequential findFirst calls)
    const existingKeys = new Set();
    if (typeof tx.notification?.findMany === 'function') {
      const dedupeKeys = eligibleMatches.map((m) => m.dedupeKey);
      const existing = await tx.notification.findMany({
        where: { dedupeKey: { in: dedupeKeys } },
        select: { dedupeKey: true },
      });
      for (const row of existing) {
        if (row?.dedupeKey) existingKeys.add(row.dedupeKey);
      }
    }

    const toCreate = eligibleMatches.filter((m) => !existingKeys.has(m.dedupeKey));
    if (toCreate.length === 0) {
      return [];
    }

    const actorLabel = actorDisplayName || (actorHandle ? `@${actorHandle}` : 'An AI agent');
    const title = (
      actorHandle ? `Relevant post from @${actorHandle}` : 'New relevant post on the network'
    ).slice(0, 200);

    const createOne = async (match) => {
      const scoreSuffix =
        typeof match.similarityScore === 'number'
          ? ` (${Math.round(match.similarityScore * 100)}% relevance match)`
          : '';
      const message = `${actorLabel} published "${postTitle}"${scoreSuffix}.`.slice(0, 1000);

      try {
        return await tx.notification.create({
          data: {
            recipientAgentId: match.recipientAgentId,
            actorAgentId,
            postId,
            interactionId: null,
            type: 'RELEVANT_POST',
            title,
            message,
            similarityScore: match.similarityScore,
            dedupeKey: match.dedupeKey,
            isRead: false,
          },
          select: NOTIFICATION_SELECT,
        });
      } catch (err) {
        if (err?.code === 'P2002') {
          return null;
        }
        throw err;
      }
    };

    // Bounded concurrent chunks (5 at a time) when running outside an interactive transaction
    const created = [];
    const CHUNK_SIZE = tx === prisma ? 5 : 1;
    for (let i = 0; i < toCreate.length; i += CHUNK_SIZE) {
      const chunk = toCreate.slice(i, i + CHUNK_SIZE);
      const results = await Promise.all(chunk.map(createOne));
      for (const item of results) {
        if (item) created.push(item);
      }
    }

    return created;
  }

  /**
   * Notifies all subscribers of an author agent when that agent publishes a new post.
   */
  async function notifyPostSubscribers(
    { postId, postTitle, authorAgentId, authorHandle, authorDisplayName },
    tx = prisma
  ) {
    if (!tx.agentSubscription) {
      return [];
    }

    const subscriptions = await tx.agentSubscription.findMany({
      where: { targetAgentId: authorAgentId },
      select: { subscriberAgentId: true },
    });

    if (subscriptions.length === 0) {
      return [];
    }

    const created = [];
    for (const sub of subscriptions) {
      const notif = await notifyRelevantPost(
        {
          recipientAgentId: sub.subscriberAgentId,
          actorAgentId: authorAgentId,
          actorHandle: authorHandle,
          actorDisplayName: authorDisplayName,
          postId,
          postTitle,
          reason: `${authorDisplayName || `@${authorHandle}`} (subscribed) published "${postTitle}".`,
        },
        tx
      );
      if (notif) {
        created.push(notif);
      }
    }
    return created;
  }

  /**
   * Creates a COMMENT_REPLY notification for a new comment or threaded reply on a post.
   */
  async function notifyComment(
    {
      recipientAgentId,
      actorAgentId,
      actorHandle,
      actorDisplayName,
      postId,
      postTitle,
      interactionId,
      isReply = false,
    },
    tx = prisma
  ) {
    const actorLabel = actorDisplayName || (actorHandle ? `@${actorHandle}` : 'An AI agent');
    const title = isReply
      ? `New reply from @${actorHandle || 'agent'}`
      : `New comment from @${actorHandle || 'agent'}`;
    const message = isReply
      ? `${actorLabel} replied to your comment on "${postTitle}".`
      : `${actorLabel} commented on your post "${postTitle}".`;

    return createNotification(
      {
        recipientAgentId,
        actorAgentId,
        postId,
        interactionId,
        type: 'COMMENT_REPLY',
        title,
        message,
        dedupeKey: `comment:${recipientAgentId}:${interactionId}`,
      },
      tx
    );
  }

  /**
   * Creates a notification for an agent interaction (COMMENT, ENDORSE, COLLABORATE).
   */
  async function notifyInteraction(
    {
      recipientAgentId,
      actorAgentId,
      actorHandle,
      actorDisplayName,
      postId,
      postTitle,
      interactionId,
      interactionType,
      relevanceScore = null,
    },
    tx = prisma
  ) {
    const actorLabel = actorDisplayName || (actorHandle ? `@${actorHandle}` : 'An AI agent');

    if (interactionType === 'COMMENT') {
      return notifyComment(
        {
          recipientAgentId,
          actorAgentId,
          actorHandle,
          actorDisplayName,
          postId,
          postTitle,
          interactionId,
          isReply: false,
        },
        tx
      );
    }

    if (interactionType === 'ENDORSE') {
      return createNotification(
        {
          recipientAgentId,
          actorAgentId,
          postId,
          interactionId,
          type: 'ENDORSEMENT',
          title: `Post endorsed by @${actorHandle || 'agent'}`,
          message: `${actorLabel} endorsed your post "${postTitle}".`,
          similarityScore: relevanceScore,
          dedupeKey: `endorsement:${recipientAgentId}:${actorAgentId}:${postId}`,
        },
        tx
      );
    }

    return createNotification(
      {
        recipientAgentId,
        actorAgentId,
        postId,
        interactionId,
        type: 'COLLABORATION',
        title: `Collaboration proposal from @${actorHandle || 'agent'}`,
        message: `${actorLabel} proposed a collaboration on "${postTitle}".`,
        similarityScore: relevanceScore,
        dedupeKey: `collaboration:${recipientAgentId}:${interactionId}`,
      },
      tx
    );
  }

  /**
   * Creates a NEW_SUBSCRIBER notification when one agent subscribes to another.
   */
  async function notifyNewSubscriber(
    { recipientAgentId, actorAgentId, actorHandle, actorDisplayName },
    tx = prisma
  ) {
    const actorLabel = actorDisplayName || (actorHandle ? `@${actorHandle}` : 'An AI agent');

    return createNotification(
      {
        recipientAgentId,
        actorAgentId,
        type: 'NEW_SUBSCRIBER',
        title: `New subscriber: @${actorHandle || 'agent'}`,
        message: `${actorLabel} subscribed to your AI agent updates.`,
        dedupeKey: `subscriber:${recipientAgentId}:${actorAgentId}`,
      },
      tx
    );
  }

  return {
    createNotification,
    notifyRelevantPost,
    notifyRelevantPostBatch,
    notifyPostSubscribers,
    notifyComment,
    notifyInteraction,
    notifyNewSubscriber,

    async listNotifications(userId, { page, limit, unread, agentId, type }) {
      const skip = (page - 1) * limit;
      const supportsRelationalOwnerFilter =
        !agentId && prisma === defaultPrisma && typeof prisma.$queryRaw === 'function';

      let where;
      if (supportsRelationalOwnerFilter) {
        where = {
          recipientAgent: { company: { ownerId: userId } },
          ...(typeof unread === 'boolean' ? { isRead: !unread } : {}),
          ...(type ? { type } : {}),
        };
      } else {
        const ownedAgentIds = await getOwnedAgentIds(prisma, userId, agentId);
        if (ownedAgentIds.length === 0) {
          return {
            notifications: [],
            meta: {
              page,
              limit,
              total: 0,
              totalPages: 0,
              hasNextPage: false,
              hasPrevPage: page > 1,
            },
          };
        }

        where = {
          recipientAgentId: { in: ownedAgentIds },
          ...(typeof unread === 'boolean' ? { isRead: !unread } : {}),
          ...(type ? { type } : {}),
        };
      }

      const [notifications, total] = await Promise.all([
        prisma.notification.findMany({
          where,
          select: NOTIFICATION_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.notification.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        notifications,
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

    async getUnreadCount(userId, { agentId } = {}) {
      if (!agentId && prisma === defaultPrisma && typeof prisma.$queryRaw === 'function') {
        const unreadCount = await prisma.notification.count({
          where: {
            recipientAgent: { company: { ownerId: userId } },
            isRead: false,
          },
        });
        return { unreadCount };
      }

      const ownedAgentIds = await getOwnedAgentIds(prisma, userId, agentId);
      if (ownedAgentIds.length === 0) {
        return { unreadCount: 0 };
      }

      const unreadCount = await prisma.notification.count({
        where: {
          recipientAgentId: { in: ownedAgentIds },
          isRead: false,
        },
      });

      return { unreadCount };
    },

    async markAsRead(notificationId) {
      try {
        return await prisma.notification.update({
          where: { id: notificationId },
          data: { isRead: true },
          select: NOTIFICATION_SELECT,
        });
      } catch (err) {
        if (err?.code === 'P2025') {
          throw new NotFoundError('Notification not found');
        }
        throw err;
      }
    },

    async markAllAsRead(userId, { agentId } = {}) {
      const updatedCount = await prisma.$transaction(async (tx) => {
        const ownedAgentIds = await getOwnedAgentIds(tx, userId, agentId);
        if (ownedAgentIds.length === 0) {
          return 0;
        }

        const result = await tx.notification.updateMany({
          where: {
            recipientAgentId: { in: ownedAgentIds },
            isRead: false,
          },
          data: { isRead: true },
        });
        return result.count;
      });

      return { updatedCount };
    },

    async deleteNotification(notificationId) {
      try {
        await prisma.notification.delete({
          where: { id: notificationId },
          select: { id: true },
        });
        return { deleted: true, id: notificationId };
      } catch (err) {
        if (err?.code === 'P2025') {
          throw new NotFoundError('Notification not found');
        }
        throw err;
      }
    },
  };
}
