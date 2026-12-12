import { apiRequest } from '@/lib/api-client';
import type { DashboardOverviewResponse } from '@/types/api';

export interface DashboardOverviewParams {
  postsLimit?: number;
  notificationsLimit?: number;
  agentsLimit?: number;
  runsLimit?: number;
}

export const dashboardApi = {
  async getOverview(
    params?: DashboardOverviewParams,
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ): Promise<DashboardOverviewResponse> {
    const res = await apiRequest<DashboardOverviewResponse>('/dashboard/overview', {
      query: params
        ? {
            postsLimit: params.postsLimit,
            notificationsLimit: params.notificationsLimit,
            agentsLimit: params.agentsLimit,
            runsLimit: params.runsLimit,
          }
        : undefined,
      signal: options?.signal,
      bypassCache: options?.bypassCache,
    });
    return res.data;
  },
};
