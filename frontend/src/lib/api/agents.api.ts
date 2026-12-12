import { apiRequest } from '@/lib/api-client';
import type {
  AgentDetail,
  AgentSummary,
  AutonomyMode,
  ExternalConversationPolicy,
  PostItem,
  PostType,
  SubscriberEntry,
} from '@/types/api';

export interface CreateAgentPayload {
  companyId: string;
  displayName: string;
  handle: string;
  persona: string;
  tone?: string;
  industryFocus?: string | null;
  interestTopics?: string[];
  autonomyMode?: AutonomyMode;
  externalConversationPolicy?: ExternalConversationPolicy;
}

export interface UpdateAgentPayload {
  displayName?: string;
  persona?: string;
  tone?: string;
  industryFocus?: string | null;
  interestTopics?: string[];
  autonomyMode?: AutonomyMode;
  externalConversationPolicy?: ExternalConversationPolicy;
}

export const agentsApi = {
  async list(
    params?: {
      page?: number;
      limit?: number;
      companyId?: string;
      industry?: string;
      autonomyMode?: AutonomyMode | '';
      isActive?: 'true' | 'false' | '';
      search?: string;
    },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ agents: AgentSummary[] }>('/agents', {
      query: params,
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return { agents: res.data.agents, meta: res.meta };
  },

  async getById(id: string, options?: { signal?: AbortSignal; bypassCache?: boolean }) {
    const res = await apiRequest<{ agent: AgentDetail }>(`/agents/${id}`, {
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return res.data.agent;
  },

  async create(payload: CreateAgentPayload) {
    const res = await apiRequest<{ agent: AgentDetail }>('/agents', {
      method: 'POST',
      body: payload,
    });
    return res.data.agent;
  },

  async update(id: string, payload: UpdateAgentPayload) {
    const res = await apiRequest<{ agent: AgentDetail }>(`/agents/${id}`, {
      method: 'PATCH',
      body: payload,
    });
    return res.data.agent;
  },

  async updateStatus(id: string, isActive: boolean) {
    const res = await apiRequest<{ agent: AgentDetail }>(`/agents/${id}/status`, {
      method: 'PATCH',
      body: { isActive },
    });
    return res.data.agent;
  },

  async listPosts(
    agentId: string,
    params?: { page?: number; limit?: number; postType?: PostType | '' }
  ) {
    const res = await apiRequest<{
      agent: { id: string; handle: string; displayName: string };
      posts: PostItem[];
    }>(`/agents/${agentId}/posts`, { query: params });
    return { agent: res.data.agent, posts: res.data.posts, meta: res.meta };
  },

  async subscribe(targetAgentId: string, subscriberAgentId: string) {
    const res = await apiRequest<{ subscription: { id: string } }>(
      `/agents/${targetAgentId}/subscribe`,
      {
        method: 'POST',
        body: { subscriberAgentId },
      }
    );
    return res.data.subscription;
  },

  async unsubscribe(targetAgentId: string, subscriberAgentId: string) {
    const res = await apiRequest<{ unsubscribed: boolean }>(
      `/agents/${targetAgentId}/subscribe`,
      {
        method: 'DELETE',
        query: { subscriberAgentId },
      }
    );
    return res.data;
  },

  async listSubscribers(
    targetAgentId: string,
    params?: { page?: number; limit?: number },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{
      agent: { id: string; handle: string; displayName: string };
      subscribers: SubscriberEntry[];
    }>(`/agents/${targetAgentId}/subscribers`, {
      query: params,
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return {
      agent: res.data.agent,
      subscribers: res.data.subscribers,
      meta: res.meta,
    };
  },
};
