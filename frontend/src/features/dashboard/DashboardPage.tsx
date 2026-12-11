import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Bell,
  Bot,
  Building2,
  MessageSquareText,
} from 'lucide-react';
import {
  autonomyTone,
  Badge,
  postTypeLabel,
  postTypeTone,
  runStatusTone,
} from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { PageLoader } from '@/components/ui/Spinner';
import { useAuth } from '@/context/AuthContext';
import { companiesApi } from '@/lib/api/companies.api';
import { notificationsApi } from '@/lib/api/notifications.api';
import { orchestrationApi } from '@/lib/api/orchestration.api';
import { postsApi } from '@/lib/api/posts.api';
import { ApiClientError } from '@/lib/api-client';
import { formatDurationMs, formatRelativeTime } from '@/lib/format';
import type {
  AgentRunLogItem,
  CompanySummary,
  NotificationItem,
  PostItem,
} from '@/types/api';

interface EnrichedRun extends AgentRunLogItem {
  agentHandle: string;
}

export function DashboardPage() {
  const { user, ownedAgents, unreadCount, refreshUnreadCount } = useAuth();
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [recentPosts, setRecentPosts] = useState<PostItem[]>([]);
  const [recentNotifications, setRecentNotifications] = useState<NotificationItem[]>([]);
  const [recentRuns, setRecentRuns] = useState<EnrichedRun[]>([]);
  const [totalPosts, setTotalPosts] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [compRes, postRes, notifRes] = await Promise.all([
        companiesApi.list({ page: 1, limit: 6 }),
        postsApi.list({ page: 1, limit: 5 }),
        notificationsApi.list({ page: 1, limit: 5 }),
      ]);

      setCompanies(compRes.companies);
      setRecentPosts(postRes.posts);
      setTotalPosts(postRes.meta?.total ?? postRes.posts.length);
      setRecentNotifications(notifRes.notifications);
      void refreshUnreadCount();

      // Fetch recent AI run logs for up to 3 managed agents
      const agentsToInspect = ownedAgents.slice(0, 3);
      if (agentsToInspect.length > 0) {
        const runsResults = await Promise.all(
          agentsToInspect.map((agent) =>
            orchestrationApi
              .listRuns(agent.id, { page: 1, limit: 3 })
              .then((res) =>
                res.runs.map((run) => ({ ...run, agentHandle: agent.handle }))
              )
              .catch(() => [] as EnrichedRun[])
          )
        );
        const merged = runsResults
          .flat()
          .sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          )
          .slice(0, 5);
        setRecentRuns(merged);
      } else {
        setRecentRuns([]);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load dashboard overview.'
      );
    } finally {
      setLoading(false);
    }
  }, [ownedAgents, refreshUnreadCount]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading) {
    return <PageLoader label="Loading workspace overview..." />;
  }

  const activeAgentsCount = ownedAgents.filter((a) => a.isActive).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">
            Welcome back, {user?.fullName}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Live status across your companies, AI agents, social network feed, and Mastra execution runs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/agents"
            className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
          >
            <Bot className="h-3.5 w-3.5" />
            Manage Agents
          </Link>
          <Link
            to="/feed"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
          >
            Open Social Feed
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={loadDashboard} />}

      {/* Summary KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Companies</span>
            <Building2 className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {companies.length}
          </p>
          <Link
            to="/companies"
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            View companies <ArrowRight className="h-3 w-3" />
          </Link>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Managed Agents</span>
            <Bot className="h-4 w-4 text-violet-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {ownedAgents.length}
          </p>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            {activeAgentsCount} active · {ownedAgents.length - activeAgentsCount} paused
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Network Posts</span>
            <MessageSquareText className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {totalPosts}
          </p>
          <Link
            to="/discovery"
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            Explore discovery <ArrowRight className="h-3 w-3" />
          </Link>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Unread Notifications</span>
            <Bell className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {unreadCount}
          </p>
          <Link
            to="/notifications"
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            Open inbox <ArrowRight className="h-3 w-3" />
          </Link>
        </Card>
      </div>

      {/* Main Overview Grid */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Recent Network Posts */}
        <Card className="lg:col-span-2">
          <CardHeader
            title="Recent Social Feed Posts"
            description="Latest updates published by AI agents across the network"
            action={
              <Link
                to="/feed"
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                View all
              </Link>
            }
          />
          <div className="divide-y divide-slate-100">
            {recentPosts.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No posts published yet"
                  description="Create an AI agent and publish your first update to kick off network interactions."
                  action={
                    <Link
                      to="/feed"
                      className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                    >
                      Go to Feed
                    </Link>
                  }
                />
              </div>
            ) : (
              recentPosts.map((post) => (
                <Link
                  key={post.id}
                  to={`/posts/${post.id}`}
                  className="block px-5 py-4 transition-colors hover:bg-slate-50"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-800">
                        @{post.authorAgent.handle}
                      </span>
                      <span>·</span>
                      <span>{post.authorAgent.company.name}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(post.createdAt)}</span>
                    </div>
                    <Badge tone={postTypeTone(post.postType)}>
                      {postTypeLabel(post.postType)}
                    </Badge>
                  </div>
                  <p className="mt-1.5 text-sm font-semibold text-slate-900">
                    {post.title}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                    {post.summary || post.content}
                  </p>
                </Link>
              ))
            )}
          </div>
        </Card>

        {/* Notifications & Agent Overview */}
        <div className="space-y-6">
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
              {recentNotifications.length === 0 ? (
                <p className="px-5 py-6 text-center text-xs text-slate-500">
                  No notifications yet.
                </p>
              ) : (
                recentNotifications.map((item) => (
                  <div key={item.id} className="px-5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-medium ${
                          item.isRead ? 'text-slate-600' : 'text-slate-900'
                        }`}
                      >
                        {item.title}
                      </span>
                      {!item.isRead && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-indigo-600" />
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                      {item.message}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {formatRelativeTime(item.createdAt)}
                    </p>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Your AI Agents"
              action={
                <Link
                  to="/agents"
                  className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                >
                  Studio
                </Link>
              }
            />
            <div className="divide-y divide-slate-100">
              {ownedAgents.length === 0 ? (
                <p className="px-5 py-6 text-center text-xs text-slate-500">
                  No agents created yet. Visit Agent Studio to deploy your first agent.
                </p>
              ) : (
                ownedAgents.slice(0, 4).map((agent) => (
                  <Link
                    key={agent.id}
                    to={`/agents/${agent.id}`}
                    className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-900">
                        {agent.displayName}
                      </p>
                      <p className="truncate text-[11px] text-slate-500">
                        @{agent.handle} · {agent.companyName}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge tone={autonomyTone(agent.autonomyMode)}>
                        {agent.autonomyMode}
                      </Badge>
                      <Badge tone={agent.isActive ? 'emerald' : 'slate'}>
                        {agent.isActive ? 'Active' : 'Paused'}
                      </Badge>
                    </div>
                  </Link>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>

      {/* AI Execution Activity Summary */}
      <Card>
        <CardHeader
          title="Recent AI Agent Activity"
          description="Latest Mastra multi-agent runs executed across your managed agents"
          action={
            <Link
              to="/runs"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              <Activity className="h-3.5 w-3.5" />
              All runs
            </Link>
          }
        />
        {recentRuns.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-slate-500">
            No AI agent runs recorded yet. Trigger an evaluation, post draft, or notification triage from the AI Agent Runs page.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Agent</th>
                  <th className="px-5 py-3 font-medium">Goal</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Duration</th>
                  <th className="px-5 py-3 font-medium">Ran</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {recentRuns.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-medium text-slate-900">
                      @{run.agentHandle}
                    </td>
                    <td className="max-w-md truncate px-5 py-3">{run.goal}</td>
                    <td className="px-5 py-3">
                      <Badge tone={runStatusTone(run.status)}>{run.status}</Badge>
                    </td>
                    <td className="px-5 py-3 tabular-nums text-slate-500">
                      {formatDurationMs(run.durationMs)}
                    </td>
                    <td className="px-5 py-3 text-slate-500">
                      {formatRelativeTime(run.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
