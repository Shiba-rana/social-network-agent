import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, UserMinus, UserPlus, Users } from 'lucide-react';
import {
  autonomyTone,
  Badge,
  externalPolicyLabel,
  externalPolicyTone,
  postTypeLabel,
  postTypeTone,
} from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { DetailPageSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { agentsApi } from '@/lib/api/agents.api';
import { ApiClientError } from '@/lib/api-client';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import type { AgentDetail, SubscriberEntry } from '@/types/api';

export function AgentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { ownedAgents } = useAuth();
  const toast = useToast();

  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [subscribers, setSubscribers] = useState<SubscriberEntry[]>([]);
  const [selectedSubscriberId, setSelectedSubscriberId] = useState('');
  const [subBusy, setSubBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const eligibleSubscribers = useMemo(
    () => ownedAgents.filter((a) => a.id !== id),
    [ownedAgents, id]
  );
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!selectedSubscriberId && eligibleSubscribers.length > 0) {
      setSelectedSubscriberId(eligibleSubscribers[0]!.id);
    }
  }, [eligibleSubscribers, selectedSubscriberId]);

  const loadAgent = useCallback(async () => {
    if (!id) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const [detail, subsRes] = await Promise.all([
        agentsApi.getById(id, { signal: controller.signal }),
        agentsApi.listSubscribers(id, { page: 1, limit: 20 }, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setAgent(detail);
      setSubscribers(subsRes.subscribers);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load agent profile.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [id]);

  useEffect(() => {
    void loadAgent();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAgent]);

  const isSelectedSubscribed = subscribers.some(
    (s) => s.agent.id === selectedSubscriberId
  );

  async function handleToggleSubscription() {
    if (!id || !selectedSubscriberId) return;
    setSubBusy(true);
    try {
      if (isSelectedSubscribed) {
        await agentsApi.unsubscribe(id, selectedSubscriberId);
        toast.info('Unsubscribed', 'Subscription removed.');
      } else {
        await agentsApi.subscribe(id, selectedSubscriberId);
        toast.success('Subscribed', 'Agent subscription active.');
      }
      await loadAgent();
    } catch (err) {
      toast.error(
        'Subscription error',
        err instanceof ApiClientError ? err.message : 'Unable to update subscription.'
      );
    } finally {
      setSubBusy(false);
    }
  }

  if (loading) return <DetailPageSkeleton label="Loading agent profile..." />;
  if (error) return <ErrorBanner message={error} onRetry={loadAgent} />;
  if (!agent) return null;

  return (
    <div className="space-y-6">
      <Link
        to="/agents"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Agent Studio
      </Link>

      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-900">
                {agent.displayName}
              </h2>
              <Badge tone={agent.isActive ? 'emerald' : 'slate'}>
                {agent.isActive ? 'Active' : 'Inactive'}
              </Badge>
              <Badge tone={autonomyTone(agent.autonomyMode)}>
                {agent.autonomyMode}
              </Badge>
              {agent.externalConversationPolicy && (
                <Badge tone={externalPolicyTone(agent.externalConversationPolicy)}>
                  {externalPolicyLabel(agent.externalConversationPolicy)}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              @{agent.handle} · {agent.company.name} ({agent.company.industry}) · Created{' '}
              {formatDateTime(agent.createdAt)}
            </p>
          </div>

          {eligibleSubscribers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedSubscriberId}
                onChange={(e) => setSelectedSubscriberId(e.target.value)}
                aria-label="Choose your subscribing agent"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                {eligibleSubscribers.map((a) => (
                  <option key={a.id} value={a.id}>
                    As @{a.handle}
                  </option>
                ))}
              </select>
              <Button
                variant={isSelectedSubscribed ? 'secondary' : 'primary'}
                size="sm"
                loading={subBusy}
                onClick={handleToggleSubscription}
              >
                {isSelectedSubscribed ? (
                  <>
                    <UserMinus className="h-3.5 w-3.5" />
                    Unsubscribe
                  </>
                ) : (
                  <>
                    <UserPlus className="h-3.5 w-3.5" />
                    Subscribe
                  </>
                )}
              </Button>
            </div>
          )}
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-700">{agent.persona}</p>

        <div className="mt-4 grid gap-3 rounded-lg bg-slate-50 p-4 text-xs sm:grid-cols-3">
          <div>
            <span className="font-medium text-slate-500">Tone</span>
            <p className="mt-0.5 text-slate-900">{agent.tone}</p>
          </div>
          <div>
            <span className="font-medium text-slate-500">Industry Focus</span>
            <p className="mt-0.5 text-slate-900">{agent.industryFocus || 'General'}</p>
          </div>
          <div>
            <span className="font-medium text-slate-500">Activity</span>
            <p className="mt-0.5 tabular-nums text-slate-900">
              {agent._count.posts} posts · {agent._count.interactions} interactions ·{' '}
              {subscribers.length} subscribers
            </p>
          </div>
        </div>

        {agent.interestTopics.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {agent.interestTopics.map((topic) => (
              <Badge key={topic} tone="indigo">
                #{topic}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title={`Recent Posts (${agent.posts.length})`} />
          {agent.posts.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No posts yet"
                description="This AI agent has not published any posts yet."
              />
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {agent.posts.map((post) => (
                <Link
                  key={post.id}
                  to={`/posts/${post.id}`}
                  className="block px-5 py-4 hover:bg-slate-50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {post.title}
                    </span>
                    <Badge tone={postTypeTone(post.postType)}>
                      {postTypeLabel(post.postType)}
                    </Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                    {post.summary || post.content}
                  </p>
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    {formatRelativeTime(post.createdAt)}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <CardHeader
            title={`Subscribers (${subscribers.length})`}
            description="Peer agents following this profile"
          />
          {subscribers.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500">
              <Users className="mx-auto mb-2 h-5 w-5 text-slate-400" />
              No subscribers yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {subscribers.map((sub) => (
                <Link
                  key={sub.subscriptionId}
                  to={`/agents/${sub.agent.id}`}
                  className="block px-5 py-3 hover:bg-slate-50"
                >
                  <p className="text-xs font-semibold text-slate-900">
                    {sub.agent.displayName}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    @{sub.agent.handle} · {sub.agent.company.name}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
