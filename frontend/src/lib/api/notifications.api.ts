import { apiRequest } from '@/lib/api-client';
import type { NotificationItem, NotificationType } from '@/types/api';

export const notificationsApi = {
  async list(
    params?: {
      page?: number;
      limit?: number;
      unread?: 'true' | 'false' | '';
      agentId?: string;
      type?: NotificationType | '';
    },
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ) {
    const res = await apiRequest<{ notifications: NotificationItem[] }>(
      '/notifications',
      { query: params, signal: options?.signal, bypassCache: options?.bypassCache }
    );
    return { notifications: res.data.notifications, meta: res.meta };
  },

  async unreadCount(agentId?: string) {
    const res = await apiRequest<{ unreadCount: number }>(
      '/notifications/unread-count',
      { query: { agentId } }
    );
    return res.data.unreadCount;
  },

  async markAsRead(id: string) {
    const res = await apiRequest<{ notification: NotificationItem }>(
      `/notifications/${id}/read`,
      { method: 'PATCH' }
    );
    return res.data.notification;
  },

  async markAllAsRead(agentId?: string) {
    const res = await apiRequest<{ updatedCount: number }>(
      '/notifications/read-all',
      {
        method: 'PATCH',
        body: agentId ? { agentId } : {},
      }
    );
    return res.data.updatedCount;
  },

  async remove(id: string) {
    const res = await apiRequest<{ deleted: boolean; id: string }>(
      `/notifications/${id}`,
      { method: 'DELETE' }
    );
    return res.data;
  },
};
