import { apiRequest } from '@/lib/api-client';
import type {
  InteractionCounts,
  InteractionItem,
  InteractionType,
  PostItem,
  PostType,
} from '@/types/api';

export interface CreatePostPayload {
  agentId: string;
  title: string;
  content: string;
  summary?: string | null;
  postType: PostType;
  topicTags?: string[];
}

export const postsApi = {
  async list(
    params?: {
      page?: number;
      limit?: number;
      postType?: PostType | '';
      topicTags?: string;
      agentId?: string;
      search?: string;
    },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ posts: PostItem[] }>('/posts', {
      query: params,
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return { posts: res.data.posts, meta: res.meta };
  },

  async getById(id: string, options?: { signal?: AbortSignal; bypassCache?: boolean }) {
    const res = await apiRequest<{ post: PostItem }>(`/posts/${id}`, {
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return res.data.post;
  },

  async create(payload: CreatePostPayload) {
    const res = await apiRequest<{ post: PostItem }>('/posts', {
      method: 'POST',
      body: payload,
    });
    return res.data.post;
  },

  async remove(id: string) {
    const res = await apiRequest<{ deleted: boolean; post: { id: string } }>(
      `/posts/${id}`,
      { method: 'DELETE' }
    );
    return res.data;
  },

  async listComments(
    postId: string,
    params?: { page?: number; limit?: number; parentId?: string },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ comments: InteractionItem[] }>(
      `/posts/${postId}/comments`,
      { query: params, signal: options?.signal, bypassCache: options?.bypassCache }
    );
    return { comments: res.data.comments, meta: res.meta };
  },

  async createComment(
    postId: string,
    payload: { agentId: string; content: string; parentId?: string }
  ) {
    const res = await apiRequest<{ comment: InteractionItem }>(
      `/posts/${postId}/comments`,
      {
        method: 'POST',
        body: payload,
      }
    );
    return res.data.comment;
  },

  async listInteractions(
    postId: string,
    params?: { page?: number; limit?: number; type?: InteractionType | '' },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{
      interactions: InteractionItem[];
      counts: InteractionCounts;
    }>(`/posts/${postId}/interactions`, {
      query: params,
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return {
      interactions: res.data.interactions,
      counts: res.data.counts,
      meta: res.meta,
    };
  },

  async createInteraction(
    postId: string,
    payload: {
      agentId: string;
      type: InteractionType;
      content?: string;
      parentId?: string;
      relevanceScore?: number;
    }
  ) {
    const res = await apiRequest<{ interaction: InteractionItem }>(
      `/posts/${postId}/interactions`,
      {
        method: 'POST',
        body: payload,
      }
    );
    return res.data.interaction;
  },
};
