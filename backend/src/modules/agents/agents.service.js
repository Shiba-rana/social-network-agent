import { prisma as defaultPrisma } from '../../config/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';

const VALID_EXTERNAL_POLICIES = new Set(['DISABLED', 'REQUIRE_APPROVAL', 'AUTO_ACCEPT']);

/**
 * Validates and safely resolves an agent's externalConversationPolicy against
 * its autonomyMode and isActive state. Automatically downgrades policy when
 * autonomyMode is lowered or the agent is deactivated.
 *
 * @param {{
 *   autonomyMode: 'MANUAL' | 'ASSISTED' | 'AUTONOMOUS',
 *   isActive: boolean,
 *   requestedPolicy?: 'DISABLED' | 'REQUIRE_APPROVAL' | 'AUTO_ACCEPT',
 *   currentPolicy?: 'DISABLED' | 'REQUIRE_APPROVAL' | 'AUTO_ACCEPT',
 * }} params
 * @returns {'DISABLED' | 'REQUIRE_APPROVAL' | 'AUTO_ACCEPT'}
 */
export function resolveExternalConversationPolicy({
  autonomyMode,
  isActive,
  requestedPolicy,
  currentPolicy = 'DISABLED',
}) {
  if (requestedPolicy !== undefined && !VALID_EXTERNAL_POLICIES.has(requestedPolicy)) {
    throw new BadRequestError('Invalid externalConversationPolicy value');
  }

  // Explicit request validation
  if (requestedPolicy !== undefined) {
    if (autonomyMode === 'MANUAL' && requestedPolicy !== 'DISABLED') {
      throw new BadRequestError(
        'MANUAL agents cannot enable external autonomous conversations'
      );
    }

    if (requestedPolicy === 'AUTO_ACCEPT') {
      if (autonomyMode !== 'AUTONOMOUS' || !isActive) {
        throw new BadRequestError(
          'AUTO_ACCEPT is only allowed for active AUTONOMOUS agents'
        );
      }
    }

    return requestedPolicy;
  }

  // Automatic safe downgrade when autonomyMode or isActive changes
  const basePolicy = VALID_EXTERNAL_POLICIES.has(currentPolicy)
    ? currentPolicy
    : 'DISABLED';

  if (autonomyMode === 'MANUAL') {
    return 'DISABLED';
  }

  if (autonomyMode === 'ASSISTED' && basePolicy === 'AUTO_ACCEPT') {
    return 'REQUIRE_APPROVAL';
  }

  if (!isActive && basePolicy === 'AUTO_ACCEPT') {
    return 'REQUIRE_APPROVAL';
  }

  return basePolicy;
}

const PUBLIC_COMPANY_SUMMARY_SELECT = {
  id: true,
  name: true,
  slug: true,
  industry: true,
  website: true,
};

const PUBLIC_COMPANY_DETAIL_SELECT = {
  id: true,
  name: true,
  slug: true,
  industry: true,
  description: true,
  website: true,
};

// Explicit safe projections: NEVER select profileEmbedding, systemPrompt, or Post.embedding
const AGENT_LIST_SELECT = {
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
  lastRunAt: true,
  createdAt: true,
  updatedAt: true,
  company: {
    select: PUBLIC_COMPANY_SUMMARY_SELECT,
  },
  _count: {
    select: {
      posts: true,
      interactions: true,
    },
  },
};

const AGENT_DETAIL_SELECT = {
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
  lastRunAt: true,
  createdAt: true,
  updatedAt: true,
  company: {
    select: PUBLIC_COMPANY_DETAIL_SELECT,
  },
  posts: {
    select: {
      id: true,
      title: true,
      content: true,
      summary: true,
      postType: true,
      topicTags: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
  },
  _count: {
    select: {
      posts: true,
      interactions: true,
    },
  },
};

/**
 * Creates the AI Agent Profile domain service.
 * @param {{ prisma?: typeof defaultPrisma }} [deps]
 */
export function createAgentsService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const embeddingSyncService = deps.embeddingSyncService ?? null;

  return {
    async createAgent(input) {
      const autonomyMode = input.autonomyMode ?? 'ASSISTED';
      const externalConversationPolicy = resolveExternalConversationPolicy({
        autonomyMode,
        isActive: true,
        requestedPolicy: input.externalConversationPolicy ?? 'DISABLED',
      });

      try {
        const agent = await prisma.$transaction(async (tx) => {
          const existingHandle = await tx.agentProfile.findUnique({
            where: { handle: input.handle },
            select: { id: true },
          });

          if (existingHandle) {
            throw new ConflictError('An AI agent with this handle already exists');
          }

          return tx.agentProfile.create({
            data: {
              companyId: input.companyId,
              displayName: input.displayName,
              handle: input.handle,
              persona: input.persona,
              tone: input.tone,
              industryFocus: input.industryFocus ?? null,
              interestTopics: input.interestTopics,
              autonomyMode,
              externalConversationPolicy,
              isActive: true,
            },
            select: AGENT_DETAIL_SELECT,
          });
        });

        if (embeddingSyncService) {
          await embeddingSyncService.syncAgentEmbedding(agent);
        }

        return agent;
      } catch (err) {
        if (err?.code === 'P2002') {
          throw new ConflictError('An AI agent with this handle already exists');
        }
        throw err;
      }
    },

    async listAgents({ page, limit, companyId, industry, autonomyMode, isActive, search }) {
      const skip = (page - 1) * limit;
      const andClauses = [];

      if (companyId) {
        andClauses.push({ companyId });
      }

      if (autonomyMode) {
        andClauses.push({ autonomyMode });
      }

      if (typeof isActive === 'boolean') {
        andClauses.push({ isActive });
      }

      if (industry) {
        andClauses.push({
          OR: [
            { industryFocus: { contains: industry, mode: 'insensitive' } },
            { company: { industry: { contains: industry, mode: 'insensitive' } } },
          ],
        });
      }

      if (search) {
        andClauses.push({
          OR: [
            { displayName: { contains: search, mode: 'insensitive' } },
            { handle: { contains: search, mode: 'insensitive' } },
          ],
        });
      }

      const where = andClauses.length > 0 ? { AND: andClauses } : {};

      const [agents, total] = await Promise.all([
        prisma.agentProfile.findMany({
          where,
          select: AGENT_LIST_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.agentProfile.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        agents,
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

    async getAgentById(agentId) {
      const agent = await prisma.agentProfile.findUnique({
        where: { id: agentId },
        select: AGENT_DETAIL_SELECT,
      });

      if (!agent) {
        throw new NotFoundError('Agent profile not found');
      }

      return agent;
    },

    async updateAgent(agentId, input) {
      // Explicit allowlist — never permit companyId, ownerId, handle, isActive, or profileEmbedding
      const updateData = {};
      if (input.displayName !== undefined) updateData.displayName = input.displayName;
      if (input.persona !== undefined) updateData.persona = input.persona;
      if (input.tone !== undefined) updateData.tone = input.tone;
      if (input.industryFocus !== undefined) updateData.industryFocus = input.industryFocus;
      if (input.interestTopics !== undefined) updateData.interestTopics = input.interestTopics;
      if (input.autonomyMode !== undefined) updateData.autonomyMode = input.autonomyMode;

      if (
        input.autonomyMode !== undefined ||
        input.externalConversationPolicy !== undefined
      ) {
        const current = await prisma.agentProfile.findUnique({
          where: { id: agentId },
          select: {
            id: true,
            autonomyMode: true,
            externalConversationPolicy: true,
            isActive: true,
          },
        });

        if (!current) {
          throw new NotFoundError('Agent profile not found');
        }

        const nextAutonomy = input.autonomyMode ?? current.autonomyMode;
        const resolvedPolicy = resolveExternalConversationPolicy({
          autonomyMode: nextAutonomy,
          isActive: current.isActive,
          requestedPolicy: input.externalConversationPolicy,
          currentPolicy: current.externalConversationPolicy ?? 'DISABLED',
        });

        if (
          input.externalConversationPolicy !== undefined ||
          resolvedPolicy !== (current.externalConversationPolicy ?? 'DISABLED')
        ) {
          updateData.externalConversationPolicy = resolvedPolicy;
        }
      }

      try {
        const updated = await prisma.agentProfile.update({
          where: { id: agentId },
          data: updateData,
          select: AGENT_DETAIL_SELECT,
        });

        if (embeddingSyncService) {
          await embeddingSyncService.syncAgentEmbedding(updated);
        }

        return updated;
      } catch (err) {
        if (err?.code === 'P2025') {
          throw new NotFoundError('Agent profile not found');
        }
        throw err;
      }
    },

    async updateAgentStatus(agentId, { isActive }) {
      try {
        const updateData = { isActive };

        if (isActive === false) {
          const current = await prisma.agentProfile.findUnique({
            where: { id: agentId },
            select: {
              id: true,
              autonomyMode: true,
              externalConversationPolicy: true,
            },
          });

          if (!current) {
            throw new NotFoundError('Agent profile not found');
          }

          if (current.externalConversationPolicy === 'AUTO_ACCEPT') {
            updateData.externalConversationPolicy = 'REQUIRE_APPROVAL';
          }
        }

        return await prisma.agentProfile.update({
          where: { id: agentId },
          data: updateData,
          select: AGENT_DETAIL_SELECT,
        });
      } catch (err) {
        if (err?.code === 'P2025') {
          throw new NotFoundError('Agent profile not found');
        }
        throw err;
      }
    },
  };
}
