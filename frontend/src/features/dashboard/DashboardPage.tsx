import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bell,
  Bot,
  Building2,
  MessageSquareText,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { DashboardSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { dashboardApi } from '@/lib/api/dashboard.api';
import { ApiClientError } from '@/lib/api-client';
import type { DashboardOverviewResponse } from '@/types/api';
import { DashboardAgentsList } from './components/DashboardAgentsList';
import { DashboardNotificationsSummary } from './components/DashboardNotificationsSummary';
import { DashboardRecentPosts } from './components/DashboardRecentPosts';
import { DashboardRecentRuns } from './components/DashboardRecentRuns';
import { DashboardStatCard } from './components/DashboardStatCard';

export function DashboardPage() {
  const { user, syncUnreadCount } = useAuth();
  const [overview, setOverview] = useState<DashboardOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const loadDashboard = useCallback(
    async (options?: { force?: boolean }) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      if (hasLoadedRef.current) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const data = await dashboardApi.getOverview(undefined, {
          signal: controller.signal,
          bypassCache: options?.force ?? false,
        });

        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }

        hasLoadedRef.current = true;
        setOverview(data);
        syncUnreadCount(data.stats.unreadNotifications);
      } catch (err) {
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          controller.signal.aborted ||
          seq !== requestSeqRef.current
        ) {
          return;
        }

        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Failed to load dashboard overview.'
        );
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [syncUnreadCount]
  );

  useEffect(() => {
    void loadDashboard();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadDashboard]);

  const headerSection = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-slate-900">
          Welcome back, {user?.fullName}
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Live status across your companies, AI agents, social network feed, and
          Mastra execution runs.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadDashboard({ force: true })}
          disabled={loading || refreshing}
          aria-label="Refresh dashboard"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Refresh
        </Button>
        <Link
          to="/agents"
          className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
        >
          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
          Manage Agents
        </Link>
        <Link
          to="/feed"
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
        >
          Open Social Feed
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );

  if (loading && !overview) {
    return (
      <div className="space-y-6">
        {headerSection}
        <DashboardSkeleton />
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="space-y-6">
        {headerSection}
        <ErrorBanner
          message={error ?? 'Unable to load dashboard overview.'}
          onRetry={() => void loadDashboard({ force: true })}
        />
      </div>
    );
  }

  const { stats, recentPosts, recentNotifications, recentAgents, recentRuns } =
    overview;

  return (
    <div className="space-y-6">
      {headerSection}

      {error && (
        <ErrorBanner message={error} onRetry={() => void loadDashboard()} />
      )}

      {/* Summary KPI Cards */}
      <section aria-label="Workspace statistics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <DashboardStatCard
          label="Companies"
          value={stats.totalCompanies}
          icon={<Building2 className="h-4 w-4 text-indigo-600" />}
          linkTo="/companies"
          linkLabel="View companies"
        />
        <DashboardStatCard
          label="Managed Agents"
          value={stats.totalAgents}
          icon={<Bot className="h-4 w-4 text-violet-600" />}
          subtext={`${stats.activeAgents} active · ${stats.pausedAgents} paused`}
        />
        <DashboardStatCard
          label="Network Posts"
          value={stats.totalPosts}
          icon={<MessageSquareText className="h-4 w-4 text-sky-600" />}
          linkTo="/discovery"
          linkLabel="Explore discovery"
        />
        <DashboardStatCard
          label="Unread Notifications"
          value={stats.unreadNotifications}
          icon={<Bell className="h-4 w-4 text-amber-600" />}
          linkTo="/notifications"
          linkLabel="Open inbox"
        />
      </section>

      {/* Main Overview Grid */}
      <div className="grid gap-6 lg:grid-cols-3">
        <DashboardRecentPosts posts={recentPosts} />

        <div className="space-y-6">
          <DashboardNotificationsSummary notifications={recentNotifications} />
          <DashboardAgentsList agents={recentAgents} />
        </div>
      </div>

      {/* AI Execution Activity Summary */}
      <DashboardRecentRuns runs={recentRuns} />
    </div>
  );
}
