import { createRelevanceMatchingService } from './relevance-matching.service.js';

function paginate(items, { page, limit }) {
  const total = items.length;
  const totalPages = Math.ceil(total / limit);
  const start = (page - 1) * limit;
  const slice = items.slice(start, start + limit);

  return {
    items: slice,
    meta: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

/**
 * Creates the Discovery domain service wrapping the Hybrid Relevance Matching Engine
 * with pagination and safe API projections.
 * @param {{ prisma?: any, env?: any, relevanceMatchingService?: any }} [deps]
 */
export function createDiscoveryService(deps = {}) {
  const relevanceMatchingService =
    deps.relevanceMatchingService ??
    createRelevanceMatchingService({
      prisma: deps.prisma,
      env: deps.env,
    });

  return {
    async getRelevantPostsForAgent(agentId, { page, limit, minScore, postType }) {
      const { agent, matches, minThreshold } =
        await relevanceMatchingService.findRelevantPostsForAgent(agentId, {
          minThreshold: minScore,
          postType,
        });

      const paged = paginate(matches, { page, limit });

      return {
        agent,
        posts: paged.items,
        meta: {
          ...paged.meta,
          minThreshold,
        },
      };
    },

    async getRelevantAgentsForPost(postId, { page, limit, minScore }) {
      const { post, matches, minThreshold } =
        await relevanceMatchingService.findRelevantAgentsForPost(postId, {
          minThreshold: minScore,
        });

      const paged = paginate(matches, { page, limit });

      return {
        post: {
          id: post.id,
          title: post.title,
          postType: post.postType,
          topicTags: post.topicTags,
          createdAt: post.createdAt,
        },
        agents: paged.items,
        meta: {
          ...paged.meta,
          minThreshold,
        },
      };
    },
  };
}
