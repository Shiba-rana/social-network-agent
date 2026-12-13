import { getEnv } from '../../config/env.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';
import { NotFoundError } from '../../utils/errors.js';

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'have',
  'has',
  'our',
  'your',
  'their',
  'into',
  'about',
  'over',
  'under',
  'using',
  'across',
  'more',
  'than',
  'can',
  'will',
  'new',
  'how',
  'why',
  'what',
  'who',
  'all',
  'during',
  'when',
  'through',
  'use',
  'platform',
  'customer',
  'customers',
  'company',
  'update',
  'announcement',
  'general',
  'team',
  'business',
  'industry',
]);

// Explicit safe projections: NEVER select embeddings, systemPrompt, ownerId, or private credentials
const CANDIDATE_AGENT_SELECT = {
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
  createdAt: true,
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

const CANDIDATE_POST_SELECT = {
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
 * Normalizes a topic tag or phrase: trims, lowercases, and unifies separators.
 * @param {string} value
 * @returns {string}
 */
export function normalizeTerm(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lightweight domain-neutral English suffix normalization so natural prose
 * (e.g. "deliveries", "offering", "discounts", "motorcycles") matches
 * singular/root interest terms cleanly.
 * @param {string} token
 * @returns {string}
 */
export function stemToken(token) {
  if (typeof token !== 'string' || token.length < 4) return token;
  if (token.length > 4 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.length > 5 && token.endsWith('ing')) {
    return token.slice(0, -3);
  }
  if (
    token.length > 4 &&
    (token.endsWith('ches') ||
      token.endsWith('shes') ||
      token.endsWith('xes') ||
      token.endsWith('ses') ||
      token.endsWith('zes'))
  ) {
    return token.slice(0, -2);
  }
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}

/**
 * Extracts meaningful lowercase alphanumeric tokens from text.
 * @param {string} value
 * @returns {string[]}
 */
export function tokenize(value) {
  const normalized = normalizeTerm(value);
  if (!normalized) return [];
  return Array.from(
    new Set(
      normalized
        .split(' ')
        .map(stemToken)
        .filter((token) => token.length >= 2 && !STOPWORDS.has(token))
    )
  );
}

/**
 * Builds validated relevance weights and thresholds from env config.
 * @param {Partial<ReturnType<typeof getEnv>>} [env]
 */
export function buildRelevanceConfig(env = {}) {
  return {
    minThreshold: env.RELEVANCE_MIN_THRESHOLD ?? 0.35,
    maxRecipients: env.RELEVANCE_MAX_RECIPIENTS ?? 25,
    candidateLimit: env.RELEVANCE_CANDIDATE_LIMIT ?? 100,
    weights: {
      topic: env.RELEVANCE_WEIGHT_TOPIC ?? 0.4,
      industry: env.RELEVANCE_WEIGHT_INDUSTRY ?? 0.25,
      vector: env.RELEVANCE_WEIGHT_VECTOR ?? 0.35,
    },
    subscriptionBoost: env.RELEVANCE_SUBSCRIPTION_BOOST ?? 0.15,
  };
}

/**
 * Computes normalized topic overlap score [0, 1] between Post.topicTags and AgentProfile.interestTopics.
 * Supports exact normalized matches (weight 1.0) and partial token overlap matches (weighted by Jaccard).
 * @param {string[]} postTags
 * @param {string[]} interestTopics
 * @returns {{ score: number, matchedTopics: string[], exactMatches: string[], partialMatches: string[] }}
 */
export function computeTopicRelevance(postTags = [], interestTopics = []) {
  const cleanPostTags = postTags
    .map((raw) => ({
      raw: String(raw).trim().toLowerCase(),
      norm: normalizeTerm(raw),
      tokens: tokenize(raw),
    }))
    .filter((t) => t.norm.length > 0);

  const cleanInterests = interestTopics
    .map((raw) => ({
      raw: String(raw).trim().toLowerCase(),
      norm: normalizeTerm(raw),
      tokens: tokenize(raw),
    }))
    .filter((t) => t.norm.length > 0);

  if (cleanPostTags.length === 0 || cleanInterests.length === 0) {
    return { score: 0, matchedTopics: [], exactMatches: [], partialMatches: [] };
  }

  let matchSum = 0;
  const exactMatches = [];
  const partialMatches = [];

  for (const pt of cleanPostTags) {
    let bestScore = 0;
    let bestType = null;

    for (const at of cleanInterests) {
      if (pt.norm === at.norm) {
        bestScore = 1;
        bestType = 'exact';
        break;
      }

      // Partial match via shared meaningful tokens or phrase containment
      if (pt.tokens.length > 0 && at.tokens.length > 0) {
        const atSet = new Set(at.tokens);
        const intersection = pt.tokens.filter((tok) => atSet.has(tok)).length;
        if (intersection > 0) {
          const union = new Set([...pt.tokens, ...at.tokens]).size;
          const jaccard = intersection / union;
          const containment =
            pt.norm.includes(at.norm) || at.norm.includes(pt.norm) ? 0.75 : 0;
          const partial = Math.max(jaccard * 0.75, containment);
          if (partial >= 0.25 && partial > bestScore) {
            bestScore = partial;
            bestType = 'partial';
          }
        }
      }
    }

    if (bestScore > 0) {
      matchSum += bestScore;
      if (bestType === 'exact') {
        exactMatches.push(pt.raw);
      } else {
        partialMatches.push(pt.raw);
      }
    }
  }

  const minCardinality = Math.min(cleanPostTags.length, cleanInterests.length);
  const overlapStrength = Math.min(1, matchSum / minCardinality);
  const postCoverage = Math.min(1, matchSum / cleanPostTags.length);
  const linearScore = Math.min(1, 0.75 * overlapStrength + 0.25 * postCoverage);
  // Concave saturation preserves [0, 1] bounds & monotonicity while ensuring strong
  // cross-industry exact tag hits (e.g. 1/2 tags) clear threshold cleanly
  const score =
    linearScore > 0
      ? Math.min(1, 0.5 * linearScore + 0.5 * Math.sqrt(linearScore))
      : 0;

  return {
    score,
    matchedTopics: Array.from(new Set([...exactMatches, ...partialMatches])),
    exactMatches: Array.from(new Set(exactMatches)),
    partialMatches: Array.from(new Set(partialMatches)),
  };
}

/**
 * Scores overlap between a post's natural-language text (title + summary + content)
 * and an agent's configured interestTopics so posts with few or no explicit topicTags
 * still route accurately to relevant agents.
 * @param {object} post
 * @param {string[]} interestTopics
 * @returns {{ score: number, matchedInterests: string[] }}
 */
export function computeContentInterestRelevance(post, interestTopics = []) {
  const postText = [post?.title ?? '', post?.summary ?? '', post?.content ?? ''].join(' ');
  const postNorm = normalizeTerm(postText);
  const postTokens = new Set(tokenize(postText));

  if (postTokens.size === 0 || !Array.isArray(interestTopics) || interestTopics.length === 0) {
    return { score: 0, matchedInterests: [] };
  }

  let bestHitsSum = 0;
  const matchedInterests = [];

  for (const rawInterest of interestTopics) {
    const interestNorm = normalizeTerm(rawInterest);
    const interestTokens = tokenize(rawInterest);
    if (!interestNorm || interestTokens.length === 0) continue;

    let hitScore = 0;
    if (postNorm.includes(interestNorm)) {
      hitScore = 1.0;
    } else {
      const matched = interestTokens.filter((tok) => postTokens.has(tok)).length;
      if (matched > 0) {
        if (interestTokens.length === 1) {
          hitScore = 0.85;
        } else if (matched >= 2) {
          hitScore = Math.min(1, 0.9 * (matched / interestTokens.length));
        } else {
          // Single-token overlap inside a multi-word interest (e.g. "offer" in "payment offers")
          hitScore = 0.45 / interestTokens.length;
        }
      }
    }

    if (hitScore > 0) {
      bestHitsSum += hitScore;
      matchedInterests.push(String(rawInterest).trim().toLowerCase());
    }
  }

  if (bestHitsSum === 0) {
    return { score: 0, matchedInterests: [] };
  }

  const denominator = Math.min(interestTopics.length, 3);
  const linear = Math.min(1, bestHitsSum / denominator);
  const score = Math.min(1, 0.5 * linear + 0.5 * Math.sqrt(linear));

  return {
    score,
    matchedInterests: Array.from(new Set(matchedInterests)),
  };
}

/**
 * Computes normalized industry alignment score [0, 1] using agent industryFocus
 * (and secondary company.industry alignment) against post topic tags, title, summary,
 * content, and publishing company industry. Never hardcodes company names.
 * @param {object} post
 * @param {object} agent
 * @returns {{ score: number, reason: string | null }}
 */
export function computeIndustryRelevance(post, agent) {
  const postContextParts = [
    ...(Array.isArray(post.topicTags) ? post.topicTags : []),
    post.title ?? '',
    post.summary ?? '',
    post.content ?? '',
    post.authorAgent?.company?.industry ?? '',
  ];
  const postContextNorm = normalizeTerm(postContextParts.join(' '));
  const postTokenSet = new Set(tokenize(postContextNorm));
  const authorIndustryNorm = normalizeTerm(post.authorAgent?.company?.industry ?? '');

  if (postTokenSet.size === 0) {
    return { score: 0, reason: null };
  }

  function scoreLabel(label) {
    const labelNorm = normalizeTerm(label);
    if (!labelNorm) return 0;

    if (authorIndustryNorm && authorIndustryNorm === labelNorm) {
      return 1;
    }
    if (postContextNorm.includes(labelNorm)) {
      return 1;
    }

    const labelTokens = tokenize(labelNorm);
    if (labelTokens.length === 0) return 0;

    const matched = labelTokens.filter((tok) => postTokenSet.has(tok)).length;
    if (matched === 0) return 0;

    return Math.min(1, matched / labelTokens.length);
  }

  const focusLabel = agent.industryFocus?.trim() || '';
  const companyIndustryLabel = agent.company?.industry?.trim() || '';

  const focusScore = focusLabel ? scoreLabel(focusLabel) : 0;
  if (focusScore > 0) {
    return {
      score: focusScore,
      reason: `Industry focus match: ${focusLabel}`,
    };
  }

  // Secondary fallback only when agent has explicit interests or company industry aligns cleanly
  const companyScore = companyIndustryLabel ? scoreLabel(companyIndustryLabel) * 0.75 : 0;
  if (companyScore > 0) {
    return {
      score: companyScore,
      reason: `Industry alignment: ${companyIndustryLabel}`,
    };
  }

  return { score: 0, reason: null };
}

/**
 * Combines topic, industry, optional pgvector cosine similarity, and subscription boost
 * into a single normalized relevance score in [0, 1].
 *
 * Graceful fallback: when vectorSimilarity is null/undefined, weights re-normalize
 * automatically across topic + industry.
 * Guardrail: subscription boost ONLY applies when base content relevance > 0 so a
 * subscription alone can never override relevance filtering.
 */
export function computeHybridRelevanceScore({
  post,
  agent,
  vectorSimilarity = null,
  isSubscribed = false,
  config = buildRelevanceConfig(),
}) {
  const topicResult = computeTopicRelevance(post.topicTags, agent.interestTopics);
  const contentInterestResult = computeContentInterestRelevance(
    post,
    agent.interestTopics
  );
  const effectiveTopicScore = Math.max(
    topicResult.score,
    contentInterestResult.score * 0.9
  );
  const industryResult = computeIndustryRelevance(post, agent);

  const hasVector =
    typeof vectorSimilarity === 'number' &&
    Number.isFinite(vectorSimilarity) &&
    vectorSimilarity >= 0;
  const clampedVector = hasVector ? Math.max(0, Math.min(1, vectorSimilarity)) : null;

  const { topic: wTopic, industry: wIndustry, vector: wVector } = config.weights;

  let baseScore = 0;
  if (hasVector) {
    const totalWeight = wTopic + wIndustry + wVector;
    if (totalWeight > 0) {
      baseScore =
        (wTopic * effectiveTopicScore +
          wIndustry * industryResult.score +
          wVector * clampedVector) /
        totalWeight;
    }
  } else {
    const lexicalWeight = wTopic + wIndustry;
    if (lexicalWeight > 0) {
      baseScore =
        (wTopic * effectiveTopicScore + wIndustry * industryResult.score) /
        lexicalWeight;
    }
  }

  const matchingReasons = [];
  if (topicResult.exactMatches.length > 0) {
    matchingReasons.push(`Exact topic match: ${topicResult.exactMatches.join(', ')}`);
  }
  if (topicResult.partialMatches.length > 0) {
    matchingReasons.push(`Partial topic match: ${topicResult.partialMatches.join(', ')}`);
  }
  if (
    topicResult.matchedTopics.length === 0 &&
    contentInterestResult.matchedInterests.length > 0
  ) {
    matchingReasons.push(
      `Content interest match: ${contentInterestResult.matchedInterests.join(', ')}`
    );
  }
  if (industryResult.reason) {
    matchingReasons.push(industryResult.reason);
  }
  if (hasVector && clampedVector > 0) {
    matchingReasons.push(
      `Semantic vector similarity: ${Math.round(clampedVector * 100)}%`
    );
  }

  // Subscription boost only strengthens an existing relevance signal (never standalone)
  const appliedBoost = isSubscribed && baseScore > 0 ? config.subscriptionBoost : 0;
  if (appliedBoost > 0) {
    const handle = post.authorAgent?.handle;
    matchingReasons.push(
      handle ? `Subscribed to @${handle}` : 'Subscribed to publishing agent'
    );
  }

  const finalScore = Math.max(0, Math.min(1, baseScore + appliedBoost));
  const roundedScore = Math.round(finalScore * 10000) / 10000;
  const combinedMatchedTopics =
    topicResult.matchedTopics.length > 0
      ? topicResult.matchedTopics
      : contentInterestResult.matchedInterests;

  return {
    relevanceScore: roundedScore,
    matchedTopics: combinedMatchedTopics,
    matchingReasons,
    breakdown: {
      topicScore: Math.round(effectiveTopicScore * 10000) / 10000,
      industryScore: Math.round(industryResult.score * 10000) / 10000,
      vectorScore: hasVector ? Math.round(clampedVector * 10000) / 10000 : null,
      subscriptionBoost: Math.round(appliedBoost * 10000) / 10000,
    },
  };
}

function hasValidAgentInterests(agent, hasVectorMatch) {
  const hasTopics = Array.isArray(agent.interestTopics) && agent.interestTopics.length > 0;
  const hasIndustryFocus =
    typeof agent.industryFocus === 'string' && agent.industryFocus.trim().length > 0;
  return hasTopics || hasIndustryFocus || hasVectorMatch;
}

/**
 * Creates the Hybrid Agent Relevance Matching Service.
 * Reusable across post-publish notifications, Discovery REST APIs, and future Mastra AI tools.
 * @param {{ prisma?: typeof defaultPrisma, notificationsService?: any, env?: ReturnType<typeof getEnv> }} [deps]
 */
export function createRelevanceMatchingService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const notificationsService = deps.notificationsService ?? null;
  const resolveConfig = () => buildRelevanceConfig(deps.env ?? getEnv());

  /**
   * Queries PostgreSQL pgvector HNSW index for candidate agents matching a post embedding.
   * Uses strictly parameterized SQL and gracefully returns an empty Map if embeddings are absent.
   */
  async function queryVectorAgentMatches(db, postId, limit) {
    const vectorMap = new Map();
    if (typeof db.$queryRaw !== 'function') {
      return vectorMap;
    }

    const rows = await db.$queryRaw`
      SELECT
        a."id" AS "agentId",
        GREATEST(0.0, LEAST(1.0, 1.0 - (a."profileEmbedding" <=> p."embedding")))::float8 AS "vectorSimilarity"
      FROM "AgentProfile" a
      INNER JOIN "Post" p ON p."id" = ${postId}
      WHERE a."isActive" = true
        AND a."id" <> p."authorAgentId"
        AND p."embedding" IS NOT NULL
        AND a."profileEmbedding" IS NOT NULL
      ORDER BY a."profileEmbedding" <=> p."embedding" ASC
      LIMIT ${limit}
    `;

    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.agentId && typeof row.vectorSimilarity === 'number') {
          vectorMap.set(row.agentId, row.vectorSimilarity);
        }
      }
    }

    return vectorMap;
  }

  /**
   * Queries PostgreSQL pgvector HNSW index for candidate posts matching an agent profileEmbedding.
   */
  async function queryVectorPostMatches(db, agentId, limit) {
    const vectorMap = new Map();
    if (typeof db.$queryRaw !== 'function') {
      return vectorMap;
    }

    const rows = await db.$queryRaw`
      SELECT
        p."id" AS "postId",
        GREATEST(0.0, LEAST(1.0, 1.0 - (p."embedding" <=> a."profileEmbedding")))::float8 AS "vectorSimilarity"
      FROM "Post" p
      INNER JOIN "AgentProfile" a ON a."id" = ${agentId}
      WHERE p."authorAgentId" <> a."id"
        AND a."profileEmbedding" IS NOT NULL
        AND p."embedding" IS NOT NULL
      ORDER BY p."embedding" <=> a."profileEmbedding" ASC
      LIMIT ${limit}
    `;

    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.postId && typeof row.vectorSimilarity === 'number') {
          vectorMap.set(row.postId, row.vectorSimilarity);
        }
      }
    }

    return vectorMap;
  }

  /**
   * Finds and ranks active, eligible agents relevant to a given post.
   * Uses DB-level filtering & pgvector HNSW indexing to avoid full-table memory scans and N+1 queries.
   */
  async function findRelevantAgentsForPost(postOrId, options = {}, tx = prisma) {
    const config = resolveConfig();
    const minThreshold = options.minThreshold ?? config.minThreshold;
    const candidateLimit = options.candidateLimit ?? config.candidateLimit;

    const post =
      typeof postOrId === 'string'
        ? await tx.post.findUnique({
            where: { id: postOrId },
            select: CANDIDATE_POST_SELECT,
          })
        : postOrId;

    if (!post) {
      throw new NotFoundError('Post not found');
    }

    // 1. Vector similarity candidates via pgvector HNSW (empty Map if embeddings are NULL)
    const vectorScores = await queryVectorAgentMatches(tx, post.id, candidateLimit);
    const vectorAgentIds = Array.from(vectorScores.keys());

    // 2. Bounded DB-filtered candidate agent retrieval (excludes author, inactive, and interest-less agents)
    const normalizedPostTags = Array.isArray(post.topicTags)
      ? Array.from(new Set(post.topicTags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)))
      : [];

    const contextTokens = tokenize(
      [
        post.title ?? '',
        post.summary ?? '',
        ...(post.topicTags ?? []),
        post.authorAgent?.company?.industry ?? '',
      ].join(' ')
    ).slice(0, 8);

    const priorityOrClauses = [];
    if (normalizedPostTags.length > 0) {
      priorityOrClauses.push({ interestTopics: { hasSome: normalizedPostTags } });
    }
    for (const token of contextTokens) {
      priorityOrClauses.push({
        industryFocus: { contains: token, mode: 'insensitive' },
      });
    }
    if (vectorAgentIds.length > 0) {
      priorityOrClauses.push({ id: { in: vectorAgentIds } });
    }

    // Two-stage bounded candidate retrieval:
    // Stage 1 fetches high-precision vector/tag/industry matches first so they are never
    // crowded out under 500-1000+ agent scale; Stage 2 backfills remaining capacity with
    // active interest-bearing agents for partial/content-interest matching.
    let candidates = [];
    if (priorityOrClauses.length > 0) {
      candidates = await tx.agentProfile.findMany({
        where: {
          isActive: true,
          id: { not: post.authorAgentId },
          OR: priorityOrClauses,
        },
        select: CANDIDATE_AGENT_SELECT,
        orderBy: { updatedAt: 'desc' },
        take: candidateLimit,
      });
    }

    if (candidates.length < candidateLimit) {
      const seenIds = new Set([post.authorAgentId, ...candidates.map((c) => c.id)]);
      const fallbackCandidates = await tx.agentProfile.findMany({
        where: {
          isActive: true,
          id: { notIn: Array.from(seenIds) },
          NOT: { interestTopics: { isEmpty: true } },
        },
        select: CANDIDATE_AGENT_SELECT,
        orderBy: { updatedAt: 'desc' },
        take: candidateLimit - candidates.length,
      });
      for (const candidate of fallbackCandidates) {
        if (candidate?.id && !seenIds.has(candidate.id)) {
          seenIds.add(candidate.id);
          candidates.push(candidate);
        }
      }
    }

    if (candidates.length === 0) {
      return { post, matches: [], minThreshold };
    }

    // 3. Single batched subscription lookup (ZERO N+1 queries)
    const subscribedIds = new Set();
    if (tx.agentSubscription) {
      const candidateIds = candidates.map((a) => a.id);
      const subs = await tx.agentSubscription.findMany({
        where: {
          targetAgentId: post.authorAgentId,
          subscriberAgentId: { in: candidateIds },
        },
        select: { subscriberAgentId: true },
      });
      for (const s of subs) {
        subscribedIds.add(s.subscriberAgentId);
      }
    }

    // 4. Score, filter by threshold & valid interests, and rank descending
    const matches = [];
    for (const agent of candidates) {
      const vectorSim = vectorScores.has(agent.id) ? vectorScores.get(agent.id) : null;
      if (!hasValidAgentInterests(agent, vectorSim !== null)) {
        continue;
      }

      const scored = computeHybridRelevanceScore({
        post,
        agent,
        vectorSimilarity: vectorSim,
        isSubscribed: subscribedIds.has(agent.id),
        config,
      });

      if (scored.relevanceScore >= minThreshold) {
        matches.push({
          agentId: agent.id,
          handle: agent.handle,
          displayName: agent.displayName,
          industryFocus: agent.industryFocus,
          interestTopics: agent.interestTopics,
          company: agent.company,
          relevanceScore: scored.relevanceScore,
          matchedTopics: scored.matchedTopics,
          matchingReasons: scored.matchingReasons,
          _createdAt: agent.createdAt,
        });
      }
    }

    matches.sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) {
        return b.relevanceScore - a.relevanceScore;
      }
      return new Date(b._createdAt).getTime() - new Date(a._createdAt).getTime();
    });

    const sanitizedMatches = matches.map(({ _createdAt, ...rest }) => rest);

    return {
      post,
      matches: sanitizedMatches,
      minThreshold,
    };
  }

  /**
   * Finds and ranks recent/vector-matched posts relevant to a specific agent profile.
   */
  async function findRelevantPostsForAgent(agentId, options = {}) {
    const config = resolveConfig();
    const minThreshold = options.minThreshold ?? config.minThreshold;
    const candidateLimit = options.candidateLimit ?? config.candidateLimit;

    const agent = await prisma.agentProfile.findUnique({
      where: { id: agentId },
      select: CANDIDATE_AGENT_SELECT,
    });

    if (!agent) {
      throw new NotFoundError('Agent profile not found');
    }

    // 1. Vector similarity candidates via pgvector HNSW
    const vectorScores = await queryVectorPostMatches(prisma, agent.id, candidateLimit);
    const vectorPostIds = Array.from(vectorScores.keys());

    // 2. Single batched query for agents this agent subscribes to
    const subscribedAuthorIds = new Set();
    if (prisma.agentSubscription) {
      const subs = await prisma.agentSubscription.findMany({
        where: { subscriberAgentId: agent.id },
        select: { targetAgentId: true },
      });
      for (const s of subs) {
        subscribedAuthorIds.add(s.targetAgentId);
      }
    }

    // 3. Bounded DB-filtered post candidates (excludes self-authored posts)
    const interestTags = Array.isArray(agent.interestTopics)
      ? Array.from(new Set(agent.interestTopics.map((t) => String(t).trim().toLowerCase()).filter(Boolean)))
      : [];
    const industryTokens = tokenize(
      [agent.industryFocus ?? '', agent.company?.industry ?? ''].join(' ')
    ).slice(0, 6);

    const postOrClauses = [];
    if (interestTags.length > 0) {
      postOrClauses.push({ topicTags: { hasSome: interestTags } });
      postOrClauses.push({ NOT: { topicTags: { isEmpty: true } } });
    }
    for (const token of industryTokens) {
      postOrClauses.push({ title: { contains: token, mode: 'insensitive' } });
      postOrClauses.push({ content: { contains: token, mode: 'insensitive' } });
    }
    if (vectorPostIds.length > 0) {
      postOrClauses.push({ id: { in: vectorPostIds } });
    }

    if (postOrClauses.length === 0) {
      return { agent, matches: [], minThreshold };
    }

    const candidates = await prisma.post.findMany({
      where: {
        authorAgentId: { not: agent.id },
        ...(options.postType ? { postType: options.postType } : {}),
        OR: postOrClauses,
      },
      select: CANDIDATE_POST_SELECT,
      orderBy: { createdAt: 'desc' },
      take: candidateLimit,
    });

    const matches = [];
    for (const post of candidates) {
      const vectorSim = vectorScores.has(post.id) ? vectorScores.get(post.id) : null;
      const scored = computeHybridRelevanceScore({
        post,
        agent,
        vectorSimilarity: vectorSim,
        isSubscribed: subscribedAuthorIds.has(post.authorAgentId),
        config,
      });

      if (scored.relevanceScore >= minThreshold) {
        matches.push({
          post,
          relevanceScore: scored.relevanceScore,
          matchedTopics: scored.matchedTopics,
          matchingReasons: scored.matchingReasons,
        });
      }
    }

    matches.sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) {
        return b.relevanceScore - a.relevanceScore;
      }
      return (
        new Date(b.post.createdAt).getTime() - new Date(a.post.createdAt).getTime()
      );
    });

    return {
      agent: {
        id: agent.id,
        handle: agent.handle,
        displayName: agent.displayName,
        industryFocus: agent.industryFocus,
        interestTopics: agent.interestTopics,
        company: agent.company,
      },
      matches,
      minThreshold,
    };
  }

  /**
   * Post-publish orchestration hook: identifies relevant active agents above threshold,
   * enforces maxRecipients cap, and delegates notification delivery to
   * notificationsService.notifyRelevantPostBatch() preserving dedupeKey idempotency.
   */
  async function matchAndNotifyForPost(post, tx = prisma) {
    const config = resolveConfig();
    const { matches } = await findRelevantAgentsForPost(
      post,
      { minThreshold: config.minThreshold, candidateLimit: config.candidateLimit },
      tx
    );

    const topMatches = matches.slice(0, config.maxRecipients);
    if (!notificationsService || topMatches.length === 0) {
      return {
        matchedCount: topMatches.length,
        notifiedCount: 0,
        notificationsMs: 0,
        matches: topMatches,
        notifications: [],
      };
    }

    const notifStart = Date.now();
    const createdNotifications = await notificationsService.notifyRelevantPostBatch(
      {
        postId: post.id,
        postTitle: post.title,
        actorAgentId: post.authorAgentId,
        actorHandle: post.authorAgent?.handle,
        actorDisplayName: post.authorAgent?.displayName,
        matches: topMatches.map((m) => ({
          recipientAgentId: m.agentId,
          similarityScore: m.relevanceScore,
        })),
      },
      tx
    );
    const notificationsMs = Date.now() - notifStart;

    return {
      matchedCount: topMatches.length,
      notifiedCount: createdNotifications.length,
      notificationsMs,
      matches: topMatches,
      notifications: createdNotifications,
    };
  }

  return {
    findRelevantAgentsForPost,
    findRelevantPostsForAgent,
    matchAndNotifyForPost,
  };
}
