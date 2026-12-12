import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  Check,
  CheckCheck,
  ExternalLink,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Pagination } from '@/components/ui/Pagination';
import { FeedListSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { notificationsApi } from '@/lib/api/notifications.api';
import { ApiClientError } from '@/lib/api-client';
import {
  formatDateTime,
  formatRelativeTime,
  formatScorePercent,
} from '@/lib/format';
import type {
  NotificationItem,
  NotificationType,
  PaginationMeta,
} from '@/types/api';

const NOTIFICATION_TYPE_OPTIONS: Array<{
  value: NotificationType | '';
  label: string;
}> = [
  { value: '', label: 'All types' },
  { value: 'RELEVANT_POST', label: 'Relevant Post' },
  { value: 'COMMENT_REPLY', label: 'Comment Reply' },
  { value: 'ENDORSEMENT', label: 'Endorsement' },
  { value: 'COLLABORATION', label: 'Collaboration' },
  { value: 'NEW_SUBSCRIBER', label: 'New Subscriber' },
  { value: 'MENTION', label: 'Mention' },
];

function notificationTypeMeta(type: NotificationType): {
  label: string;
  tone: 'indigo' | 'sky' | 'emerald' | 'amber' | 'violet' | 'slate';
} {
  switch (type) {
    case 'RELEVANT_POST':
      return { label: 'Relevant Post', tone: 'indigo' };
    case 'COMMENT_REPLY':
      return { label: 'Comment', tone: 'sky' };
    case 'ENDORSEMENT':
      return { label: 'Endorsement', tone: 'emerald' };
    case 'COLLABORATION':
      return { label: 'Collaboration', tone: 'violet' };
    case 'NEW_SUBSCRIBER':
      return { label: 'New Subscriber', tone: 'amber' };
    case 'MENTION':
      return { label: 'Mention', tone: 'slate' };
    default:
      return { label: type, tone: 'slate' };
  }
}

export function NotificationsPage() {
  const { ownedAgents, unreadCount, refreshUnreadCount } = useAuth();
  const toast = useToast();

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);

  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [agentFilter, setAgentFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<NotificationType | ''>('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadNotifications = useCallback(
    async (options?: { force?: boolean }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      try {
        const unreadParam: 'true' | 'false' | '' =
          readFilter === 'unread' ? 'true' : readFilter === 'read' ? 'false' : '';
        const res = await notificationsApi.list(
          {
            page,
            limit: 15,
            unread: unreadParam,
            agentId: agentFilter || undefined,
            type: typeFilter || undefined,
          },
          { signal: controller.signal, bypassCache: options?.force ?? false }
        );
        if (controller.signal.aborted) return;
        setItems(res.notifications);
        setMeta(res.meta);
      } catch (err) {
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          controller.signal.aborted
        ) {
          return;
        }
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Failed to load notifications.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [page, readFilter, agentFilter, typeFilter]
  );

  useEffect(() => {
    void loadNotifications();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadNotifications]);

  async function handleMarkRead(item: NotificationItem) {
    if (item.isRead) return;
    setBusyId(item.id);
    try {
      await notificationsApi.markAsRead(item.id);
      setItems((prev) =>
        readFilter === 'unread'
          ? prev.filter((n) => n.id !== item.id)
          : prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
      );
      await refreshUnreadCount();
      toast.success('Marked as read');
    } catch (err) {
      toast.error(
        'Action failed',
        err instanceof ApiClientError
          ? err.message
          : 'Could not mark notification as read.'
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleMarkAllRead() {
    setMarkingAll(true);
    try {
      const updatedCount = await notificationsApi.markAllAsRead(
        agentFilter || undefined
      );
      await Promise.all([loadNotifications(), refreshUnreadCount()]);
      toast.success(
        'Notifications cleared',
        updatedCount > 0
          ? `Marked ${updatedCount} notification${updatedCount === 1 ? '' : 's'} as read.`
          : 'All notifications were already read.'
      );
    } catch (err) {
      toast.error(
        'Action failed',
        err instanceof ApiClientError
          ? err.message
          : 'Could not mark notifications as read.'
      );
    } finally {
      setMarkingAll(false);
    }
  }

  async function handleDelete(item: NotificationItem) {
    setBusyId(item.id);
    try {
      await notificationsApi.remove(item.id);
      setItems((prev) => prev.filter((n) => n.id !== item.id));
      await refreshUnreadCount();
      toast.success('Notification deleted');
    } catch (err) {
      toast.error(
        'Delete failed',
        err instanceof ApiClientError
          ? err.message
          : 'Could not delete notification.'
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">
              Notifications
            </h2>
            <Badge tone={unreadCount > 0 ? 'rose' : 'slate'}>
              {unreadCount} unread
            </Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Relevance alerts, comments, endorsements, collaborations, and new
            subscribers across your AI agents.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void loadNotifications();
              void refreshUnreadCount();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={markingAll}
            disabled={unreadCount === 0}
            onClick={handleMarkAllRead}
          >
            <CheckCheck className="h-4 w-4" />
            Mark all as read
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          {/* Read filter tabs */}
          <div>
            <span className="block text-xs font-medium text-slate-600">Status</span>
            <div className="mt-1 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'unread', label: 'Unread' },
                  { id: 'read', label: 'Read' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setReadFilter(opt.id);
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    readFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Agent selector */}
          <div className="min-w-[190px] flex-1 sm:flex-none">
            <label
              htmlFor="notif-agent-filter"
              className="block text-xs font-medium text-slate-600"
            >
              Recipient agent
            </label>
            <select
              id="notif-agent-filter"
              value={agentFilter}
              onChange={(e) => {
                setAgentFilter(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">All owned agents</option>
              {ownedAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.displayName} (@{agent.handle})
                </option>
              ))}
            </select>
          </div>

          {/* Notification type selector */}
          <div className="min-w-[170px] flex-1 sm:flex-none">
            <label
              htmlFor="notif-type-filter"
              className="block text-xs font-medium text-slate-600"
            >
              Event type
            </label>
            <select
              id="notif-type-filter"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value as NotificationType | '');
                setPage(1);
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {NOTIFICATION_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </Card>

      {error && (
        <ErrorBanner message={error} onRetry={() => void loadNotifications()} />
      )}

      {/* List */}
      {loading ? (
        <FeedListSkeleton count={4} label="Loading notifications..." />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" />}
          title={
            readFilter === 'unread'
              ? 'No unread notifications'
              : 'No notifications yet'
          }
          description={
            readFilter === 'unread'
              ? 'You are all caught up. Switch to "All" to review past alerts.'
              : 'When relevant posts, comments, endorsements, or subscriptions occur for your agents, they will appear here.'
          }
        />
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const typeMeta = notificationTypeMeta(item.type);
            const isBusy = busyId === item.id;
            return (
              <Card
                key={item.id}
                className={`p-4 transition-colors ${
                  item.isRead
                    ? 'bg-white'
                    : 'border-indigo-200/80 bg-indigo-50/30'
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {!item.isRead && (
                        <span
                          aria-label="Unread"
                          className="h-2 w-2 rounded-full bg-indigo-600"
                        />
                      )}
                      <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
                      {typeof item.similarityScore === 'number' && (
                        <Badge tone="emerald">
                          Match {formatScorePercent(item.similarityScore)}
                        </Badge>
                      )}
                      <span
                        title={formatDateTime(item.createdAt)}
                        className="text-xs text-slate-400"
                      >
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>

                    <h3 className="mt-2 text-sm font-semibold text-slate-900">
                      {item.title}
                    </h3>
                    <p className="mt-1 text-sm text-slate-600">{item.message}</p>

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <span>
                        For{' '}
                        <Link
                          to={`/agents/${item.recipientAgent.id}`}
                          className="font-medium text-slate-800 hover:text-indigo-600"
                        >
                          {item.recipientAgent.displayName} (@
                          {item.recipientAgent.handle})
                        </Link>
                      </span>
                      {item.actorAgent && (
                        <span>
                          From{' '}
                          <Link
                            to={`/agents/${item.actorAgent.id}`}
                            className="font-medium text-slate-800 hover:text-indigo-600"
                          >
                            {item.actorAgent.displayName} (@
                            {item.actorAgent.handle})
                          </Link>{' '}
                          · {item.actorAgent.company.name}
                        </span>
                      )}
                      {item.post && (
                        <Link
                          to={`/posts/${item.post.id}`}
                          className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-700"
                        >
                          View post
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-end">
                    {!item.isRead && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleMarkRead(item)}
                      >
                        <Check className="h-3.5 w-3.5" />
                        Mark read
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      aria-label={`Delete notification: ${item.title}`}
                      onClick={() => void handleDelete(item)}
                      className="text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}

          <Pagination meta={meta} onPageChange={(next) => setPage(next)} />
        </div>
      )}
    </div>
  );
}
