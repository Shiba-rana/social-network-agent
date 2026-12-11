import {
  buildAgentEmbeddingText,
  buildPostEmbeddingText,
  generateEmbedding,
} from '@social-agents/ai';
import { logger } from '../../config/logger.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';

function toPgVectorLiteral(vector) {
  if (!Array.isArray(vector) || vector.length !== 768) {
    return null;
  }
  for (const val of vector) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return null;
    }
  }
  return `[${vector.join(',')}]`;
}

/**
 * Persists 768-dimensional semantic embeddings produced by @social-agents/ai
 * into PostgreSQL pgvector columns using strictly parameterized SQL.
 * Never holds Gemini API keys in backend/; delegates generation to @social-agents/ai.
 */
export function createEmbeddingSyncService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const embedFn = deps.generateEmbedding ?? generateEmbedding;

  return {
    async generatePostVector(post) {
      const text = buildPostEmbeddingText(post);
      if (!text) return null;
      return embedFn(text);
    },

    async savePostVector(postId, vector, tx = prisma) {
      if (typeof tx?.$executeRaw !== 'function') {
        return false;
      }
      const literal = toPgVectorLiteral(vector);
      if (!literal) return false;

      try {
        await tx.$executeRaw`
          UPDATE "Post"
          SET "embedding" = ${literal}::vector
          WHERE "id" = ${postId}
        `;
        return true;
      } catch (err) {
        logger.warn('Failed to persist Post embedding vector', {
          postId,
          message: err instanceof Error ? err.message : 'Unknown DB error',
        });
        return false;
      }
    },

    async syncAgentEmbedding(agent, tx = prisma) {
      if (!agent?.id || typeof tx?.$executeRaw !== 'function') {
        return false;
      }

      const text = buildAgentEmbeddingText(agent);
      if (!text) return false;

      const vector = await embedFn(text);
      const literal = toPgVectorLiteral(vector);
      if (!literal) return false;

      try {
        await tx.$executeRaw`
          UPDATE "AgentProfile"
          SET "profileEmbedding" = ${literal}::vector
          WHERE "id" = ${agent.id}
        `;
        return true;
      } catch (err) {
        logger.warn('Failed to persist AgentProfile embedding vector', {
          agentId: agent.id,
          message: err instanceof Error ? err.message : 'Unknown DB error',
        });
        return false;
      }
    },
  };
}
