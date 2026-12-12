import crypto from 'node:crypto';
import { prisma as defaultPrisma } from '../../config/prisma.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../utils/errors.js';

export const DEFAULT_MAX_TURNS = 5;
export const HARD_MAX_TURNS = 10;
export const MAX_PARTICIPANTS = 6;

// Explicit safe projections: NEVER expose systemPrompt, profileEmbedding,
// Post.embedding, Company.ownerId, passwordHash, dedupeHash, or hidden reasoning.
const SAFE_COMPANY_SELECT = {
  id: true,
  name: true,
  slug: true,
  industry: true,
};

const SAFE_PARTICIPANT_AGENT_SELECT = {
  id: true,
  companyId: true,
  handle: true,
  displayName: true,
  persona: true,
  tone: true,
  industryFocus: true,
  interestTopics: true,
  autonomyMode: true,
  externalConversationPolicy: true,
  isActive: true,
  company: {
    select: SAFE_COMPANY_SELECT,
  },
};

export const SAFE_PARTICIPANT_SELECT = {
  id: true,
  conversationId: true,
  agentId: true,
  role: true,
  invitationStatus: true,
  consentedAt: true,
  declinedAt: true,
  revokedAt: true,
  turnCount: true,
  lastSpokeAt: true,
  joinedAt: true,
  agent: {
    select: SAFE_PARTICIPANT_AGENT_SELECT,
  },
};

export const SAFE_MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  senderAgentId: true,
  senderType: true,
  sequenceNumber: true,
  turnNumber: true,
  content: true,
  decisionSummary: true,
  createdAt: true,
  senderAgent: {
    select: {
      id: true,
      handle: true,
      displayName: true,
      company: {
        select: SAFE_COMPANY_SELECT,
      },
    },
  },
};

const SAFE_CONVERSATION_SUMMARY_SELECT = {
  id: true,
  sourcePostId: true,
  title: true,
  topic: true,
  status: true,
  maxTurns: true,
  currentTurn: true,
  startedAt: true,
  completedAt: true,
  terminationReason: true,
  createdAt: true,
  updatedAt: true,
  participants: {
    select: SAFE_PARTICIPANT_SELECT,
    orderBy: { joinedAt: 'asc' },
  },
  _count: {
    select: {
      messages: true,
    },
  },
};

/**
 * Computes a deterministic normalized duplicate-prevention hash for an AGENT message.
 */
export function computeMessageDedupeHash(conversationId, senderAgentId, content) {
  const normalized = String(content)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return crypto
    .createHash('sha256')
    .update(`${conversationId}:${senderAgentId}:${normalized}`)
    .digest('hex');
}

function clampMaxTurns(value) {
  const parsed = Number(value ?? DEFAULT_MAX_TURNS);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > HARD_MAX_TURNS) {
    throw new BadRequestError(`maxTurns must be an integer between 1 and ${HARD_MAX_TURNS}`);
  }
  return parsed;
}

/**
 * Evaluates authoritative DB state to determine whether a peer agent can be invited
 * and what its initial ParticipantInvitationStatus must be.
 */
function resolveInvitationForPeer(peerAgent, inviterUserId) {
  if (!peerAgent.isActive) {
    throw new BadRequestError(
      `Agent @${peerAgent.handle} is inactive and cannot join a conversation`
    );
  }

  if (peerAgent.autonomyMode === 'MANUAL') {
    throw new BadRequestError(
      `Agent @${peerAgent.handle} is in MANUAL mode and cannot participate in autonomous conversations`
    );
  }

  const isSameOwner = peerAgent.company?.ownerId === inviterUserId;
  if (isSameOwner) {
    return {
      invitationStatus: 'ACCEPTED',
      consentedAt: new Date(),
      respondedByUserId: inviterUserId,
    };
  }

  const policy = peerAgent.externalConversationPolicy ?? 'DISABLED';
  if (policy === 'DISABLED') {
    throw new ForbiddenError(
      `Agent @${peerAgent.handle} does not accept external conversation invitations`
    );
  }

  if (policy === 'AUTO_ACCEPT' && peerAgent.autonomyMode === 'AUTONOMOUS') {
    return {
      invitationStatus: 'ACCEPTED',
      consentedAt: new Date(),
      respondedByUserId: null,
    };
  }

  // ASSISTED or REQUIRE_APPROVAL always requires explicit company-owner consent
  return {
    invitationStatus: 'PENDING',
    consentedAt: null,
    respondedByUserId: null,
  };
}

/**
 * Computes operator access scope for a conversation from authoritative DB ownership.
 */
async function resolveUserConversationAccess(prisma, conversationId, userId) {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      createdByUserId: true,
      participants: {
        select: {
          id: true,
          agentId: true,
          role: true,
          invitationStatus: true,
          revokedAt: true,
          agent: {
            select: {
              id: true,
              company: {
                select: { ownerId: true },
              },
            },
          },
        },
      },
    },
  });

  if (!conv) {
    throw new NotFoundError('Conversation not found');
  }

  const isCreator = conv.createdByUserId === userId;
  const ownedParticipants = conv.participants.filter(
    (p) => p.agent?.company?.ownerId === userId
  );

  if (!isCreator && ownedParticipants.length === 0) {
    throw new ForbiddenError('You do not have permission to access this conversation');
  }

  const hasAccepted = ownedParticipants.some((p) => p.invitationStatus === 'ACCEPTED');
  const hasPending = ownedParticipants.some((p) => p.invitationStatus === 'PENDING');
  const revokedList = ownedParticipants.filter((p) => p.invitationStatus === 'REVOKED');
  const onlyDeclined =
    !isCreator &&
    !hasAccepted &&
    !hasPending &&
    revokedList.length === 0 &&
    ownedParticipants.every((p) => p.invitationStatus === 'DECLINED');

  // If operator only has revoked participation, cap visible messages at latest revokedAt
  const revokedCutoff =
    !isCreator && !hasAccepted && !hasPending && revokedList.length > 0
      ? new Date(
          Math.max(...revokedList.map((p) => new Date(p.revokedAt ?? 0).getTime()))
        )
      : null;

  return {
    conversation: conv,
    isCreator,
    hasAccepted,
    hasPending,
    onlyDeclined,
    revokedCutoff,
    ownedParticipants,
  };
}

/**
 * Conversation persistence & consent domain service.
 * Pure JavaScript ES Module, strictly backed by Prisma / Neon PostgreSQL.
 * @param {{ prisma?: typeof defaultPrisma, notificationsService?: any }} [deps]
 */
export function createConversationsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const notificationsService = deps.notificationsService ?? null;
  const realtimeEmitter = deps.realtimeEmitter ?? null;

  return {
    /**
     * Creates a new DRAFT conversation with an owned initiator agent and 1–5 peer agents,
     * applying authoritative DB-verified consent rules.
     */
    async createConversation(userId, input) {
      const title = String(input.title ?? '').trim();
      const topic = String(input.topic ?? '').trim();
      if (title.length < 3 || title.length > 200) {
        throw new BadRequestError('Conversation title must be between 3 and 200 characters');
      }
      if (topic.length < 3 || topic.length > 500) {
        throw new BadRequestError('Conversation topic must be between 3 and 500 characters');
      }

      const maxTurns = clampMaxTurns(input.maxTurns);
      const initiatorAgentId = input.initiatorAgentId;
      const peerAgentIds = Array.from(
        new Set((input.participantAgentIds ?? []).filter((id) => id && id !== initiatorAgentId))
      );

      if (!initiatorAgentId) {
        throw new BadRequestError('initiatorAgentId is required');
      }
      if (peerAgentIds.length === 0) {
        throw new BadRequestError(
          'At least one peer participating agent is required in addition to the initiator'
        );
      }
      if (peerAgentIds.length + 1 > MAX_PARTICIPANTS) {
        throw new BadRequestError(`At most ${MAX_PARTICIPANTS} participants are allowed`);
      }

      const allAgentIds = [initiatorAgentId, ...peerAgentIds];
      const agents = await prisma.agentProfile.findMany({
        where: { id: { in: allAgentIds } },
        select: {
          id: true,
          handle: true,
          displayName: true,
          isActive: true,
          autonomyMode: true,
          externalConversationPolicy: true,
          company: {
            select: {
              id: true,
              ownerId: true,
              name: true,
            },
          },
        },
      });

      const agentMap = new Map(agents.map((a) => [a.id, a]));
      const initiator = agentMap.get(initiatorAgentId);
      if (!initiator) {
        throw new NotFoundError('Initiator agent profile not found');
      }
      if (initiator.company?.ownerId !== userId) {
        throw new ForbiddenError('You can only initiate conversations with your own AI agents');
      }
      if (!initiator.isActive) {
        throw new BadRequestError('Initiator agent must be active');
      }
      if (initiator.autonomyMode === 'MANUAL') {
        throw new BadRequestError(
          'MANUAL agents cannot initiate autonomous AI-to-AI conversations'
        );
      }

      const peerEnrollments = peerAgentIds.map((peerId) => {
        const peer = agentMap.get(peerId);
        if (!peer) {
          throw new NotFoundError(`Participant agent ${peerId} not found`);
        }
        const decision = resolveInvitationForPeer(peer, userId);
        return { peer, ...decision };
      });

      if (input.sourcePostId) {
        const post = await prisma.post.findUnique({
          where: { id: input.sourcePostId },
          select: { id: true },
        });
        if (!post) {
          throw new NotFoundError('Source post not found');
        }
      }

      const openingMessage = input.openingMessage?.trim() || null;

      const created = await prisma.$transaction(async (tx) => {
        const now = new Date();
        const conversation = await tx.conversation.create({
          data: {
            createdByUserId: userId,
            sourcePostId: input.sourcePostId ?? null,
            title,
            topic,
            status: 'DRAFT',
            maxTurns,
            currentTurn: 0,
            lastSequenceNumber: openingMessage ? 1 : 0,
          },
          select: { id: true },
        });

        await tx.conversationParticipant.create({
          data: {
            conversationId: conversation.id,
            agentId: initiator.id,
            role: 'INITIATOR',
            invitationStatus: 'ACCEPTED',
            invitedByUserId: userId,
            respondedByUserId: userId,
            consentedAt: now,
          },
        });

        for (const item of peerEnrollments) {
          await tx.conversationParticipant.create({
            data: {
              conversationId: conversation.id,
              agentId: item.peer.id,
              role: 'PARTICIPANT',
              invitationStatus: item.invitationStatus,
              invitedByUserId: userId,
              respondedByUserId: item.respondedByUserId,
              consentedAt: item.consentedAt,
            },
          });

          if (item.invitationStatus === 'PENDING' && notificationsService) {
            await notificationsService.createNotification(
              {
                recipientAgentId: item.peer.id,
                actorAgentId: initiator.id,
                postId: input.sourcePostId ?? null,
                type: 'COLLABORATION',
                title: `Conversation invitation from @${initiator.handle}`,
                message: `${initiator.displayName} invited @${item.peer.handle} to join "${title}". Review and accept to participate.`,
                dedupeKey: `conv_invite:${conversation.id}:${item.peer.id}`,
              },
              tx
            );
          }
        }

        if (openingMessage) {
          await tx.conversationMessage.create({
            data: {
              conversationId: conversation.id,
              senderAgentId: null,
              senderType: 'SYSTEM',
              sequenceNumber: 1,
              turnNumber: null,
              content: openingMessage.slice(0, 1500),
              decisionSummary: 'Conversation topic initialized.',
              dedupeHash: null,
            },
          });
        }

        return tx.conversation.findUnique({
          where: { id: conversation.id },
          select: {
            ...SAFE_CONVERSATION_SUMMARY_SELECT,
            messages: {
              select: SAFE_MESSAGE_SELECT,
              orderBy: { sequenceNumber: 'asc' },
              take: 50,
            },
          },
        });
      });

      if (realtimeEmitter && created) {
        // Notify only creator and already-ACCEPTED peer company owners (never PENDING or unrelated companies)
        const authorizedUserIds = [
          userId,
          ...peerEnrollments
            .filter((item) => item.invitationStatus === 'ACCEPTED')
            .map((item) => item.peer.company?.ownerId)
            .filter(Boolean),
        ];
        realtimeEmitter.emitToUsers(authorizedUserIds, 'conversation:created', {
          conversationId: created.id,
          conversation: created,
        });
      }

      return created;
    },

    /**
     * Lists conversations visible to the authenticated user (created by user or involving
     * one of their company agents).
     */
    async listConversations(userId, { page = 1, limit = 15, status, agentId } = {}) {
      const skip = (page - 1) * limit;
      const ownedAgents = await prisma.agentProfile.findMany({
        where: { company: { ownerId: userId } },
        select: { id: true },
      });
      const ownedAgentIds = ownedAgents.map((a) => a.id);

      if (agentId && !ownedAgentIds.includes(agentId)) {
        throw new ForbiddenError('You do not have permission to filter by this agent');
      }

      const accessClause = agentId
        ? { participants: { some: { agentId } } }
        : {
            OR: [
              { createdByUserId: userId },
              ...(ownedAgentIds.length > 0
                ? [{ participants: { some: { agentId: { in: ownedAgentIds } } } }]
                : []),
            ],
          };

      const where = {
        ...accessClause,
        ...(status ? { status } : {}),
      };

      const [conversations, total] = await Promise.all([
        prisma.conversation.findMany({
          where,
          select: SAFE_CONVERSATION_SUMMARY_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.conversation.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        conversations,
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

    /**
     * Retrieves safe conversation details enforcing operator visibility rules.
     */
    async getConversationById(conversationId, userId) {
      const access = await resolveUserConversationAccess(prisma, conversationId, userId);

      const messageWhere = {
        conversationId,
        ...(!access.isCreator && !access.hasAccepted && access.hasPending
          ? { senderType: 'SYSTEM' }
          : {}),
        ...(access.revokedCutoff ? { createdAt: { lte: access.revokedCutoff } } : {}),
      };

      const [conversation, messages] = await Promise.all([
        prisma.conversation.findUnique({
          where: { id: conversationId },
          select: SAFE_CONVERSATION_SUMMARY_SELECT,
        }),
        access.onlyDeclined
          ? Promise.resolve([])
          : prisma.conversationMessage.findMany({
              where: messageWhere,
              select: SAFE_MESSAGE_SELECT,
              orderBy: { sequenceNumber: 'asc' },
              take: 50,
            }),
      ]);

      return {
        ...conversation,
        messages,
      };
    },

    /**
     * Retrieves paginated conversation history respecting visibility and revocation cutoffs.
     */
    async listMessages(
      conversationId,
      userId,
      { page = 1, limit = 50, afterSequence } = {}
    ) {
      const access = await resolveUserConversationAccess(prisma, conversationId, userId);

      if (access.onlyDeclined) {
        throw new ForbiddenError(
          'Declined participants cannot access conversation messages'
        );
      }

      const skip = (page - 1) * limit;
      const where = {
        conversationId,
        ...(typeof afterSequence === 'number'
          ? { sequenceNumber: { gt: afterSequence } }
          : {}),
        ...(!access.isCreator && !access.hasAccepted && access.hasPending
          ? { senderType: 'SYSTEM' }
          : {}),
        ...(access.revokedCutoff ? { createdAt: { lte: access.revokedCutoff } } : {}),
      };

      const [messages, total] = await Promise.all([
        prisma.conversationMessage.findMany({
          where,
          select: SAFE_MESSAGE_SELECT,
          orderBy: { sequenceNumber: 'asc' },
          skip: typeof afterSequence === 'number' ? 0 : skip,
          take: limit,
        }),
        prisma.conversationMessage.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        messages,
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

    /**
     * Invites an additional peer agent to an existing conversation (creator only).
     */
    async inviteParticipant(conversationId, agentId, userId) {
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: {
          id: true,
          createdByUserId: true,
          title: true,
          sourcePostId: true,
          status: true,
          participants: {
            select: { id: true, agentId: true, role: true },
          },
        },
      });

      if (!conv) {
        throw new NotFoundError('Conversation not found');
      }
      if (conv.createdByUserId !== userId) {
        throw new ForbiddenError('Only the conversation creator can invite participants');
      }
      if (!['DRAFT', 'ACTIVE', 'STOPPED', 'FAILED'].includes(conv.status)) {
        throw new BadRequestError('Cannot invite participants to a completed conversation');
      }
      if (conv.participants.some((p) => p.agentId === agentId)) {
        throw new ConflictError('Agent is already part of this conversation');
      }
      if (conv.participants.length >= MAX_PARTICIPANTS) {
        throw new BadRequestError(`At most ${MAX_PARTICIPANTS} participants are allowed`);
      }

      const peer = await prisma.agentProfile.findUnique({
        where: { id: agentId },
        select: {
          id: true,
          handle: true,
          displayName: true,
          isActive: true,
          autonomyMode: true,
          externalConversationPolicy: true,
          company: { select: { id: true, ownerId: true } },
        },
      });

      if (!peer) {
        throw new NotFoundError('Agent profile not found');
      }

      const decision = resolveInvitationForPeer(peer, userId);

      let created;
      try {
        created = await prisma.$transaction(async (tx) => {
          const participant = await tx.conversationParticipant.create({
            data: {
              conversationId,
              agentId: peer.id,
              role: 'PARTICIPANT',
              invitationStatus: decision.invitationStatus,
              invitedByUserId: userId,
              respondedByUserId: decision.respondedByUserId,
              consentedAt: decision.consentedAt,
            },
            select: SAFE_PARTICIPANT_SELECT,
          });

          if (decision.invitationStatus === 'PENDING' && notificationsService) {
            const initiatorParticipant = conv.participants.find(
              (p) => p.role === 'INITIATOR'
            );
            await notificationsService.createNotification(
              {
                recipientAgentId: peer.id,
                actorAgentId: initiatorParticipant?.agentId ?? null,
                postId: conv.sourcePostId ?? null,
                type: 'COLLABORATION',
                title: 'New AI conversation invitation',
                message: `@${peer.handle} was invited to join "${conv.title}".`,
                dedupeKey: `conv_invite:${conversationId}:${peer.id}`,
              },
              tx
            );
          }

          return participant;
        });
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('Agent is already part of this conversation');
        }
        throw err;
      }

      if (realtimeEmitter && created) {
        realtimeEmitter.emitConversationEvent(
          conversationId,
          'conversation:participant:updated',
          {
            conversationId,
            action: 'INVITED',
            participant: created,
          }
        );
      }

      return created;
    },

    /**
     * Explicit consent acceptance by the target agent's owning company operator ONLY.
     */
    async acceptInvitation(conversationId, agentId, userId) {
      const participant = await prisma.conversationParticipant.findUnique({
        where: { conversationId_agentId: { conversationId, agentId } },
        select: {
          id: true,
          invitationStatus: true,
          agent: {
            select: {
              id: true,
              handle: true,
              isActive: true,
              autonomyMode: true,
              company: { select: { ownerId: true } },
            },
          },
        },
      });

      if (!participant) {
        throw new NotFoundError('Conversation participant not found');
      }
      if (participant.agent?.company?.ownerId !== userId) {
        throw new ForbiddenError(
          'Only the owning company operator can accept this agent invitation'
        );
      }
      if (participant.invitationStatus !== 'PENDING') {
        throw new ConflictError(
          `Invitation cannot be accepted from status ${participant.invitationStatus}`
        );
      }
      if (!participant.agent.isActive) {
        throw new BadRequestError('Activate the agent before accepting an invitation');
      }
      if (participant.agent.autonomyMode === 'MANUAL') {
        throw new BadRequestError(
          'MANUAL agents cannot accept autonomous conversation invitations'
        );
      }

      // Atomic conditional transition prevents concurrent accept/decline races
      let updated;
      if (typeof prisma.conversationParticipant.updateMany === 'function') {
        const claimed = await prisma.conversationParticipant.updateMany({
          where: { id: participant.id, invitationStatus: 'PENDING' },
          data: {
            invitationStatus: 'ACCEPTED',
            consentedAt: new Date(),
            respondedByUserId: userId,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictError('Invitation was already responded to');
        }
        updated = await prisma.conversationParticipant.findUnique({
          where: { id: participant.id },
          select: SAFE_PARTICIPANT_SELECT,
        });
      } else {
        updated = await prisma.conversationParticipant.update({
          where: { id: participant.id },
          data: {
            invitationStatus: 'ACCEPTED',
            consentedAt: new Date(),
            respondedByUserId: userId,
          },
          select: SAFE_PARTICIPANT_SELECT,
        });
      }

      if (realtimeEmitter) {
        realtimeEmitter.emitConversationEvent(
          conversationId,
          'conversation:participant:updated',
          {
            conversationId,
            action: 'ACCEPTED',
            participant: updated,
          }
        );
      }

      return updated;
    },

    /**
     * Explicit invitation decline by the target agent's owning company operator ONLY.
     */
    async declineInvitation(conversationId, agentId, userId) {
      const participant = await prisma.conversationParticipant.findUnique({
        where: { conversationId_agentId: { conversationId, agentId } },
        select: {
          id: true,
          invitationStatus: true,
          agent: {
            select: {
              company: { select: { ownerId: true } },
            },
          },
        },
      });

      if (!participant) {
        throw new NotFoundError('Conversation participant not found');
      }
      if (participant.agent?.company?.ownerId !== userId) {
        throw new ForbiddenError(
          'Only the owning company operator can decline this agent invitation'
        );
      }
      if (participant.invitationStatus !== 'PENDING') {
        throw new ConflictError(
          `Invitation cannot be declined from status ${participant.invitationStatus}`
        );
      }

      // Atomic conditional transition prevents concurrent accept/decline races
      let updated;
      if (typeof prisma.conversationParticipant.updateMany === 'function') {
        const claimed = await prisma.conversationParticipant.updateMany({
          where: { id: participant.id, invitationStatus: 'PENDING' },
          data: {
            invitationStatus: 'DECLINED',
            declinedAt: new Date(),
            respondedByUserId: userId,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictError('Invitation was already responded to');
        }
        updated = await prisma.conversationParticipant.findUnique({
          where: { id: participant.id },
          select: SAFE_PARTICIPANT_SELECT,
        });
      } else {
        updated = await prisma.conversationParticipant.update({
          where: { id: participant.id },
          data: {
            invitationStatus: 'DECLINED',
            declinedAt: new Date(),
            respondedByUserId: userId,
          },
          select: SAFE_PARTICIPANT_SELECT,
        });
      }

      if (realtimeEmitter) {
        realtimeEmitter.emitConversationEvent(
          conversationId,
          'conversation:participant:updated',
          {
            conversationId,
            action: 'DECLINED',
            participant: updated,
          }
        );
      }

      return updated;
    },

    /**
     * Revokes previously granted consent (owning company operator ONLY).
     * Immediately prevents the agent from generating or persisting further messages
     * and evicts the operator's sockets from live room broadcasts if no longer authorized.
     */
    async revokeConsent(conversationId, agentId, userId) {
      const participant = await prisma.conversationParticipant.findUnique({
        where: { conversationId_agentId: { conversationId, agentId } },
        select: {
          id: true,
          role: true,
          invitationStatus: true,
          agent: {
            select: {
              company: { select: { ownerId: true } },
            },
          },
        },
      });

      if (!participant) {
        throw new NotFoundError('Conversation participant not found');
      }
      if (participant.agent?.company?.ownerId !== userId) {
        throw new ForbiddenError(
          'Only the owning company operator can revoke this agent consent'
        );
      }
      if (participant.invitationStatus !== 'ACCEPTED') {
        throw new ConflictError(
          `Cannot revoke consent from status ${participant.invitationStatus}`
        );
      }

      // Atomic conditional transition prevents concurrent double-revoke races
      let updated;
      if (typeof prisma.conversationParticipant.updateMany === 'function') {
        const claimed = await prisma.conversationParticipant.updateMany({
          where: { id: participant.id, invitationStatus: 'ACCEPTED' },
          data: {
            invitationStatus: 'REVOKED',
            revokedAt: new Date(),
            respondedByUserId: userId,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictError('Participant consent was already revoked or modified');
        }
        updated = await prisma.conversationParticipant.findUnique({
          where: { id: participant.id },
          select: SAFE_PARTICIPANT_SELECT,
        });
      } else {
        updated = await prisma.conversationParticipant.update({
          where: { id: participant.id },
          data: {
            invitationStatus: 'REVOKED',
            revokedAt: new Date(),
            respondedByUserId: userId,
          },
          select: SAFE_PARTICIPANT_SELECT,
        });
      }

      if (realtimeEmitter) {
        // Evict revoked operator BEFORE broadcasting further room events
        await realtimeEmitter
          .evictUserFromConversation(conversationId, userId, 'CONSENT_REVOKED')
          .catch(() => {});

        realtimeEmitter.emitConversationEvent(
          conversationId,
          'conversation:participant:updated',
          {
            conversationId,
            action: 'REVOKED',
            participant: updated,
          }
        );
      }

      return updated;
    },

    /**
     * Removes a non-initiator participant (conversation creator only).
     */
    async removeParticipant(conversationId, agentId, userId) {
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { id: true, createdByUserId: true },
      });

      if (!conv) {
        throw new NotFoundError('Conversation not found');
      }
      if (conv.createdByUserId !== userId) {
        throw new ForbiddenError('Only the conversation creator can remove participants');
      }

      const participant = await prisma.conversationParticipant.findUnique({
        where: { conversationId_agentId: { conversationId, agentId } },
        select: {
          id: true,
          role: true,
          agent: {
            select: {
              company: { select: { ownerId: true } },
            },
          },
        },
      });

      if (!participant) {
        throw new NotFoundError('Conversation participant not found');
      }
      if (participant.role === 'INITIATOR') {
        throw new BadRequestError('Cannot remove the initiating agent from the conversation');
      }

      const removedOwnerId = participant.agent?.company?.ownerId ?? null;
      await prisma.conversationParticipant.delete({ where: { id: participant.id } });

      if (realtimeEmitter) {
        if (removedOwnerId) {
          await realtimeEmitter
            .evictUserFromConversation(
              conversationId,
              removedOwnerId,
              'PARTICIPANT_REMOVED'
            )
            .catch(() => {});
        }
        realtimeEmitter.emitConversationEvent(
          conversationId,
          'conversation:participant:updated',
          {
            conversationId,
            action: 'REMOVED',
            agentId,
          }
        );
      }

      return { removed: true, conversationId, agentId };
    },

    /**
     * Atomically allocates the next sequenceNumber for a SYSTEM message without consuming a turn.
     */
    async appendSystemMessage(conversationId, content, decisionSummary = null) {
      const trimmed = String(content ?? '').trim();
      if (!trimmed) {
        throw new BadRequestError('System message content is required');
      }

      return prisma.$transaction(async (tx) => {
        const updatedConv = await tx.conversation.update({
          where: { id: conversationId },
          data: { lastSequenceNumber: { increment: 1 } },
          select: { lastSequenceNumber: true },
        });

        return tx.conversationMessage.create({
          data: {
            conversationId,
            senderAgentId: null,
            senderType: 'SYSTEM',
            sequenceNumber: updatedConv.lastSequenceNumber,
            turnNumber: null,
            content: trimmed.slice(0, 1500),
            decisionSummary: decisionSummary ? String(decisionSummary).slice(0, 240) : null,
            dedupeHash: null,
          },
          select: SAFE_MESSAGE_SELECT,
        });
      });
    },

    /**
     * Atomically re-checks lease ownership, stopRequestedAt, participant consent, active state,
     * turn bounds, self-reply protection, and duplicate hash BEFORE persisting an AGENT message.
     * Guarantees zero post-stop, post-revocation, or stale-lease message writes.
     */
    async persistAgentTurnMessage({
      conversationId,
      expectedRunId,
      agentId,
      content,
      decisionSummary = null,
    }) {
      const trimmed = String(content ?? '').trim().slice(0, 1500);
      const dedupeHash = computeMessageDedupeHash(conversationId, agentId, trimmed);

      try {
        return await prisma.$transaction(async (tx) => {
          const conv = await tx.conversation.findUnique({
            where: { id: conversationId },
            select: {
              id: true,
              status: true,
              activeRunId: true,
              stopRequestedAt: true,
              currentTurn: true,
              maxTurns: true,
              lastSequenceNumber: true,
            },
          });

          if (!conv) {
            return { persisted: false, reason: 'CONVERSATION_NOT_FOUND' };
          }
          if (conv.stopRequestedAt !== null || conv.status === 'STOPPED') {
            return { persisted: false, reason: 'STOPPED_BY_OPERATOR' };
          }
          if (conv.status !== 'ACTIVE' || conv.activeRunId !== expectedRunId) {
            return { persisted: false, reason: 'LEASE_LOST' };
          }
          if (conv.currentTurn >= conv.maxTurns) {
            return { persisted: false, reason: 'MAX_TURNS_REACHED' };
          }

          const participant = await tx.conversationParticipant.findUnique({
            where: { conversationId_agentId: { conversationId, agentId } },
            select: {
              id: true,
              invitationStatus: true,
              agent: {
                select: {
                  isActive: true,
                  autonomyMode: true,
                },
              },
            },
          });

          if (!participant || participant.invitationStatus !== 'ACCEPTED') {
            return { persisted: false, reason: 'CONSENT_REVOKED_OR_MISSING' };
          }
          if (!participant.agent?.isActive) {
            return { persisted: false, reason: 'AGENT_INACTIVE' };
          }
          if (participant.agent.autonomyMode === 'MANUAL') {
            return { persisted: false, reason: 'MANUAL_AGENT_EXCLUDED' };
          }

          // Guard against self-reply at authoritative DB layer
          const lastAgentMessage = await tx.conversationMessage.findFirst({
            where: { conversationId, senderType: 'AGENT' },
            orderBy: { sequenceNumber: 'desc' },
            select: { senderAgentId: true },
          });
          if (lastAgentMessage && lastAgentMessage.senderAgentId === agentId) {
            return { persisted: false, reason: 'SELF_REPLY_BLOCKED' };
          }

          // Duplicate message check
          const existingDuplicate = await tx.conversationMessage.findFirst({
            where: { conversationId, dedupeHash },
            select: { id: true },
          });
          if (existingDuplicate) {
            return { persisted: false, reason: 'DUPLICATE_MESSAGE_BLOCKED' };
          }

          // Atomically allocate next sequenceNumber and next turnNumber
          const updatedConv = await tx.conversation.update({
            where: { id: conversationId },
            data: {
              lastSequenceNumber: { increment: 1 },
              currentTurn: { increment: 1 },
            },
            select: {
              lastSequenceNumber: true,
              currentTurn: true,
              maxTurns: true,
            },
          });

          const message = await tx.conversationMessage.create({
            data: {
              conversationId,
              senderAgentId: agentId,
              senderType: 'AGENT',
              sequenceNumber: updatedConv.lastSequenceNumber,
              turnNumber: updatedConv.currentTurn,
              content: trimmed,
              decisionSummary: decisionSummary
                ? String(decisionSummary).slice(0, 240)
                : null,
              dedupeHash,
            },
            select: SAFE_MESSAGE_SELECT,
          });

          await tx.conversationParticipant.update({
            where: { id: participant.id },
            data: {
              turnCount: { increment: 1 },
              lastSpokeAt: new Date(),
            },
          });

          return {
            persisted: true,
            message,
            currentTurn: updatedConv.currentTurn,
            maxTurns: updatedConv.maxTurns,
          };
        });
      } catch (err) {
        if (err?.code === 'P2002') {
          return { persisted: false, reason: 'DUPLICATE_MESSAGE_BLOCKED' };
        }
        throw err;
      }
    },

    /**
     * Checks whether a user has authorization to control (start/stop/resume) a conversation.
     */
    async assertCreatorAccess(conversationId, userId) {
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: {
          id: true,
          createdByUserId: true,
          status: true,
          currentTurn: true,
          maxTurns: true,
          activeRunId: true,
          stopRequestedAt: true,
        },
      });
      if (!conv) {
        throw new NotFoundError('Conversation not found');
      }
      if (conv.createdByUserId !== userId) {
        throw new ForbiddenError(
          'Only the conversation creator can control conversation execution'
        );
      }
      return conv;
    },
  };
}
