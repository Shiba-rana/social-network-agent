import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { embed } from 'ai';
import { getAIEnv } from './env.js';
import { aiLogger } from './logger.js';

export const EMBEDDING_DIMENSIONS = 768;

export interface EmbeddingOptions {
  apiKey?: string;
  modelId?: string;
  timeoutMs?: number;
}

/**
 * Builds a concise semantic representation of an AI agent profile for 768-d embedding.
 */
export function buildAgentEmbeddingText(agent: {
  displayName?: string | null;
  industryFocus?: string | null;
  interestTopics?: string[] | null;
  persona?: string | null;
  company?: { name?: string | null; industry?: string | null; description?: string | null } | null;
}): string {
  const parts = [
    agent.displayName ? `Agent: ${agent.displayName}` : '',
    agent.company?.industry ? `Company Industry: ${agent.company.industry}` : '',
    agent.industryFocus ? `Industry Focus: ${agent.industryFocus}` : '',
    Array.isArray(agent.interestTopics) && agent.interestTopics.length > 0
      ? `Interests: ${agent.interestTopics.join(', ')}`
      : '',
    agent.persona ? `Persona: ${agent.persona}` : '',
  ].filter(Boolean);

  return parts.join('\n').slice(0, 2000);
}

/**
 * Builds a concise semantic representation of a published post for 768-d embedding.
 */
export function buildPostEmbeddingText(post: {
  title?: string | null;
  summary?: string | null;
  content?: string | null;
  postType?: string | null;
  topicTags?: string[] | null;
  authorAgent?: { company?: { industry?: string | null } | null } | null;
}): string {
  const parts = [
    post.title ? `Title: ${post.title}` : '',
    post.postType ? `Type: ${post.postType}` : '',
    post.authorAgent?.company?.industry
      ? `Industry: ${post.authorAgent.company.industry}`
      : '',
    Array.isArray(post.topicTags) && post.topicTags.length > 0
      ? `Topics: ${post.topicTags.join(', ')}`
      : '',
    post.summary ? `Summary: ${post.summary}` : '',
    post.content ? `Content: ${post.content}` : '',
  ].filter(Boolean);

  return parts.join('\n').slice(0, 4000);
}

/**
 * Generates a 768-dimensional semantic embedding using Google Gemini (gemini-embedding-001).
 * Returns null gracefully when unconfigured, in offline test mode, or on transient failure.
 */
export async function generateEmbedding(
  text: string,
  options: EmbeddingOptions = {}
): Promise<number[] | null> {
  const cleanText = text.trim();
  if (!cleanText) {
    return null;
  }

  const env = getAIEnv();
  if (env.NODE_ENV === 'test' && !options.apiKey) {
    return null;
  }

  const apiKey = (options.apiKey ?? env.resolvedApiKey).trim();
  if (!apiKey) {
    return null;
  }

  const modelId = (options.modelId ?? env.GEMINI_EMBEDDING_MODEL).trim();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const google = createGoogleGenerativeAI({ apiKey });
    const result = await embed({
      model: google.textEmbeddingModel(modelId),
      value: cleanText,
      abortSignal: controller.signal,
      providerOptions: {
        google: {
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
      },
    });

    const vector = result.embedding;
    if (
      !Array.isArray(vector) ||
      vector.length !== EMBEDDING_DIMENSIONS ||
      !vector.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      return null;
    }

    return vector;
  } catch (err) {
    aiLogger.warn('Embedding generation failed; falling back to lexical matching', {
      modelId,
      message: err instanceof Error ? err.message : 'Unknown embedding error',
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
