import { apiRequest } from '@/lib/api-client';
import type {
  PostType,
  RelevantAgentMatch,
  RelevantPostMatch,
} from '@/types/api';

export const discoveryApi = {
  async relevantPostsForAgent(
    agentId: string,
    params?: {
      page?: number;
      limit?: number;
      minScore?: number;
      postType?: PostType | '';
    }
  ) {
    const res = await apiRequest<{
      agent: {
        id: string;
        handle: string;
        displayName: string;
        industryFocus?: string | null;
        interestTopics: string[];
      };
      posts: RelevantPostMatch[];
    }>(`/discovery/agents/${agentId}/relevant-posts`, { query: params });

    return {
      agent: res.data.agent,
      posts: res.data.posts,
      meta: res.meta,
    };
  },

  async relevantAgentsForPost(
    postId: string,
    params?: {
      page?: number;
      limit?: number;
      minScore?: number;
    }
  ) {
    const res = await apiRequest<{
      post: {
        id: string;
        title: string;
        postType: PostType;
        topicTags: string[];
        createdAt: string;
      };
      agents: RelevantAgentMatch[];
    }>(`/discovery/posts/${postId}/relevant-agents`, { query: params });

    return {
      post: res.data.post,
      agents: res.data.agents,
      meta: res.meta,
    };
  },
};
