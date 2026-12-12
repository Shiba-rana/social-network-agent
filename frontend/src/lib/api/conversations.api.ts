import { apiRequest } from '@/lib/api-client';
import type {
  ConversationStatus,
  RealtimeConversationMessage,
  RealtimeConversationParticipant,
  RealtimeConversationSummary,
} from '@/lib/socket';

export interface CreateConversationPayload {
  title: string;
  topic: string;
  initiatorAgentId: string;
  participantAgentIds: string[];
  sourcePostId?: string | null;
  openingMessage?: string | null;
  maxTurns?: number;
}

export interface ConversationControlResponse {
  conversationId: string;
  status: string;
  message?: string;
  stopped?: boolean;
  stopRequestedAt?: string;
}

export const conversationsApi = {
  async list(
    params?: {
      page?: number;
      limit?: number;
      status?: ConversationStatus | '';
      agentId?: string;
    },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ conversations: RealtimeConversationSummary[] }>(
      '/conversations',
      {
        query: params,
        signal: options?.signal,
        bypassCache: options?.bypassCache,
      }
    );
    return {
      conversations: res.data.conversations,
      meta: res.meta,
    };
  },

  async getById(
    id: string,
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ conversation: RealtimeConversationSummary }>(
      `/conversations/${encodeURIComponent(id)}`,
      {
        signal: options?.signal,
        bypassCache: options?.bypassCache,
        cacheTtlMs: 0,
      }
    );
    return res.data.conversation;
  },

  async listMessages(
    id: string,
    params?: {
      page?: number;
      limit?: number;
      afterSequence?: number;
    },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ messages: RealtimeConversationMessage[] }>(
      `/conversations/${encodeURIComponent(id)}/messages`,
      {
        query: params,
        signal: options?.signal,
        bypassCache: options?.bypassCache ?? true,
        cacheTtlMs: 0,
      }
    );
    return {
      messages: res.data.messages,
      meta: res.meta,
    };
  },

  async create(payload: CreateConversationPayload) {
    const res = await apiRequest<{ conversation: RealtimeConversationSummary }>(
      '/conversations',
      {
        method: 'POST',
        body: payload,
      }
    );
    return res.data.conversation;
  },

  async inviteParticipant(conversationId: string, agentId: string) {
    const res = await apiRequest<{ participant: RealtimeConversationParticipant }>(
      `/conversations/${encodeURIComponent(conversationId)}/participants`,
      {
        method: 'POST',
        body: { agentId },
      }
    );
    return res.data.participant;
  },

  async acceptInvitation(conversationId: string, agentId: string) {
    const res = await apiRequest<{ participant: RealtimeConversationParticipant }>(
      `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(agentId)}/accept`,
      { method: 'POST' }
    );
    return res.data.participant;
  },

  async declineInvitation(conversationId: string, agentId: string) {
    const res = await apiRequest<{ participant: RealtimeConversationParticipant }>(
      `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(agentId)}/decline`,
      { method: 'POST' }
    );
    return res.data.participant;
  },

  async revokeConsent(conversationId: string, agentId: string) {
    const res = await apiRequest<{ participant: RealtimeConversationParticipant }>(
      `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(agentId)}/revoke`,
      { method: 'POST' }
    );
    return res.data.participant;
  },

  async removeParticipant(conversationId: string, agentId: string) {
    const res = await apiRequest<{
      removed: boolean;
      conversationId: string;
      agentId: string;
    }>(
      `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(agentId)}`,
      { method: 'DELETE' }
    );
    return res.data;
  },

  async start(conversationId: string) {
    const res = await apiRequest<ConversationControlResponse>(
      `/conversations/${encodeURIComponent(conversationId)}/start`,
      { method: 'POST' }
    );
    return res.data;
  },

  async stop(conversationId: string) {
    const res = await apiRequest<ConversationControlResponse>(
      `/conversations/${encodeURIComponent(conversationId)}/stop`,
      { method: 'POST' }
    );
    return res.data;
  },

  async resume(conversationId: string) {
    const res = await apiRequest<ConversationControlResponse>(
      `/conversations/${encodeURIComponent(conversationId)}/resume`,
      { method: 'POST' }
    );
    return res.data;
  },
};
