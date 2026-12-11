import { prisma as defaultPrisma } from '../../config/prisma.js';
import { ConflictError, NotFoundError } from '../../utils/errors.js';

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
              autonomyMode: input.autonomyMode,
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

      const [agents, total] = await prisma.$transaction(async (tx) => {
        const items = await tx.agentProfile.findMany({
          where,
          select: AGENT_LIST_SELECT,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        });
        const count = await tx.agentProfile.count({ where });
        return [items, count];
      });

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
        return await prisma.agentProfile.update({
          where: { id: agentId },
          data: { isActive },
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
