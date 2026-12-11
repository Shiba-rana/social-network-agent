import { apiRequest } from '@/lib/api-client';
import type {
  AgentRunLogItem,
  OrchestrationRunResponse,
  PostType,
} from '@/types/api';

export const orchestrationApi = {
  async listRuns(agentId: string, params?: { page?: number; limit?: number }) {
    const res = await apiRequest<{ runs: AgentRunLogItem[] }>(
      `/orchestration/agents/${agentId}/runs`,
      { query: params }
    );
    return { runs: res.data.runs, meta: res.meta };
  },

  async evaluatePost(
    agentId: string,
    payload: { postId: string; force?: boolean }
  ) {
    const res = await apiRequest<{ run: OrchestrationRunResponse }>(
      `/orchestration/agents/${agentId}/evaluate-post`,
      {
        method: 'POST',
        body: payload,
      }
    );
    return res.data.run;
  },

  async generatePost(
    agentId: string,
    payload: { topic?: string; postType?: PostType; publish?: boolean }
  ) {
    const res = await apiRequest<{ run: OrchestrationRunResponse }>(
      `/orchestration/agents/${agentId}/generate-post`,
      {
        method: 'POST',
        body: payload,
      }
    );
    return res.data.run;
  },

  async triageNotifications(agentId: string, limit = 15) {
    const res = await apiRequest<{ run: OrchestrationRunResponse }>(
      `/orchestration/agents/${agentId}/triage-notifications`,
      {
        method: 'POST',
        body: { limit },
      }
    );
    return res.data.run;
  },
};
