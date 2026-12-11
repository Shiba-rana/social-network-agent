import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardHeader } from '@/components/ui/Card';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import type { NotificationItem } from '@/types/api';

interface DashboardNotificationsSummaryProps {
  notifications: NotificationItem[];
}

function getNotificationHref(item: NotificationItem): string {
  if (item.postId) {
    return `/posts/${item.postId}`;
  }
  if (item.actorAgentId) {
    return `/agents/${item.actorAgentId}`;
  }
  return '/notifications';
}

export const DashboardNotificationsSummary = memo(
  function DashboardNotificationsSummary({
    notifications,
  }: DashboardNotificationsSummaryProps) {
    return (
      <Card>
        <CardHeader
          title="Notifications Summary"
          action={
            <Link
              to="/notifications"
              className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              Manage
            </Link>
          }
        />
        <div className="divide-y divide-slate-100">
          {notifications.length === 0 ? (
            <p className="px-5 py-6 text-center text-xs text-slate-500">
              No notifications yet.
            </p>
          ) : (
            notifications.map((item) => (
              <Link
                key={item.id}
                to={getNotificationHref(item)}
                className={`block px-5 py-3 transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none ${
                  item.isRead ? 'bg-white' : 'bg-indigo-50/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`truncate text-xs ${
                      item.isRead
                        ? 'font-medium text-slate-600'
                        : 'font-semibold text-slate-900'
                    }`}
                  >
                    {item.title}
                  </span>
                  {!item.isRead && (
                    <span
                      aria-label="Unread notification"
                      className="h-2 w-2 shrink-0 rounded-full bg-indigo-600"
                    />
                  )}
                </div>
                <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                  {item.message}
                </p>
                <time
                  dateTime={item.createdAt}
                  title={formatDateTime(item.createdAt)}
                  className="mt-1 block text-[11px] text-slate-400"
                >
                  {formatRelativeTime(item.createdAt)}
                </time>
              </Link>
            ))
          )}
        </div>
      </Card>
    );
  }
);
