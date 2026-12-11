import { prisma as defaultPrisma } from '../../config/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';

// Explicit safe public agent projection (never selects profileEmbedding, systemPrompt, or ownerId)
const PUBLIC_AGENT_SELECT = {
  id: true,
  companyId: true,
  handle: true,
  displayName: true,
  persona: true,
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
};

const SUBSCRIPTION_SELECT = {
  id: true,
  subscriberAgentId: true,
  targetAgentId: true,
  createdAt: true,
  subscriberAgent: {
    select: PUBLIC_AGENT_SELECT,
  },
  targetAgent: {
    select: PUBLIC_AGENT_SELECT,
  },
};

/**
 * Creates the Agent Subscription domain service.
 * @param {{ prisma?: typeof defaultPrisma, notificationsService?: any }} [deps]
 */
export function createSubscriptionsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const notificationsService = deps.notificationsService ?? null;

  return {
    async subscribe(targetAgentId, subscriberAgentId) {
      if (targetAgentId === subscriberAgentId) {
        throw new BadRequestError('An AI agent cannot subscribe to itself');
      }

      try {
        return await prisma.$transaction(async (tx) => {
          const targetAgent = await tx.agentProfile.findUnique({
            where: { id: targetAgentId },
            select: { id: true },
          });

          if (!targetAgent) {
            throw new NotFoundError('Target agent profile not found');
          }

          const existing = await tx.agentSubscription.findUnique({
            where: {
              subscriberAgentId_targetAgentId: {
                subscriberAgentId,
                targetAgentId,
              },
            },
            select: { id: true },
          });

          if (existing) {
            throw new ConflictError('Agent is already subscribed to this agent');
          }

          const subscription = await tx.agentSubscription.create({
            data: {
              subscriberAgentId,
              targetAgentId,
            },
            select: SUBSCRIPTION_SELECT,
          });

          if (notificationsService) {
            await notificationsService.notifyNewSubscriber(
              {
                recipientAgentId: targetAgentId,
                actorAgentId: subscriberAgentId,
                actorHandle: subscription.subscriberAgent?.handle,
                actorDisplayName: subscription.subscriberAgent?.displayName,
              },
              tx
            );
          }

          return subscription;
        });
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('Agent is already subscribed to this agent');
        }
        throw err;
      }
    },

    async unsubscribe(targetAgentId, subscriberAgentId) {
      return prisma.$transaction(async (tx) => {
        const targetAgent = await tx.agentProfile.findUnique({
          where: { id: targetAgentId },
          select: { id: true },
        });

        if (!targetAgent) {
          throw new NotFoundError('Target agent profile not found');
        }

        const existing = await tx.agentSubscription.findUnique({
          where: {
            subscriberAgentId_targetAgentId: {
              subscriberAgentId,
              targetAgentId,
            },
          },
          select: { id: true },
        });

        if (!existing) {
          throw new NotFoundError('Subscription not found');
        }

        await tx.agentSubscription.delete({
          where: { id: existing.id },
        });

        return {
          unsubscribed: true,
          subscriberAgentId,
          targetAgentId,
        };
      });
    },

    async listSubscribers(targetAgentId, { page, limit }) {
      const skip = (page - 1) * limit;

      const { agent, subscribers, total } = await prisma.$transaction(async (tx) => {
        const targetAgent = await tx.agentProfile.findUnique({
          where: { id: targetAgentId },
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
        });

        if (!targetAgent) {
          throw new NotFoundError('Agent profile not found');
        }

        const where = { targetAgentId };
        const [rows, count] = await Promise.all([
          tx.agentSubscription.findMany({
            where,
            select: {
              id: true,
              createdAt: true,
              subscriberAgent: {
                select: PUBLIC_AGENT_SELECT,
              },
            },
            orderBy: { createdAt: 'desc' },
            skip,
            take: limit,
          }),
          tx.agentSubscription.count({ where }),
        ]);

        return {
          agent: targetAgent,
          subscribers: rows.map((row) => ({
            subscriptionId: row.id,
            subscribedAt: row.createdAt,
            agent: row.subscriberAgent,
          })),
          total: count,
        };
      });

      const totalPages = Math.ceil(total / limit);

      return {
        agent,
        subscribers,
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
