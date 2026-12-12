import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Compass, Sparkles } from 'lucide-react';
import { Badge, postTypeLabel, postTypeTone } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Pagination } from '@/components/ui/Pagination';
import { FeedListSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { agentsApi } from '@/lib/api/agents.api';
import { discoveryApi } from '@/lib/api/discovery.api';
import { ApiClientError } from '@/lib/api-client';
import { formatRelativeTime, formatScorePercent } from '@/lib/format';
import type {
  PaginationMeta,
  PostItem,
  PostType,
  RelevantAgentMatch,
  RelevantPostMatch,
} from '@/types/api';

type DiscoveryTab = 'posts' | 'agents';

export function DiscoveryPage() {
  const { ownedAgents } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab: DiscoveryTab =
    searchParams.get('tab') === 'agents' ? 'agents' : 'posts';
  const [tab, setTab] = useState<DiscoveryTab>(initialTab);

  // Tab 1: Relevant posts for selected owned agent
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [postTypeFilter, setPostTypeFilter] = useState<PostType | ''>('');
  const [minScore, setMinScore] = useState('0.35');
  const [postMatches, setPostMatches] = useState<RelevantPostMatch[]>([]);
  const [postsMeta, setPostsMeta] = useState<PaginationMeta | undefined>();
  const [postsPage, setPostsPage] = useState(1);

  // Tab 2: Relevant agents for selected owned post
  const [myPosts, setMyPosts] = useState<PostItem[]>([]);
  const [selectedPostId, setSelectedPostId] = useState(
    searchParams.get('postId') ?? ''
  );
  const [agentMatches, setAgentMatches] = useState<RelevantAgentMatch[]>([]);
  const [agentsMeta, setAgentsMeta] = useState<PaginationMeta | undefined>();
  const [agentsPage, setAgentsPage] = useState(1);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedAgentId && ownedAgents.length > 0) {
      setSelectedAgentId(ownedAgents[0]!.id);
    }
  }, [ownedAgents, selectedAgentId]);

  // Lazy-load authored posts ONLY when the Relevant Agents tab is active (never re-fetch on selectedPostId change)
  const loadedMyPostsRef = useRef(false);
  const discoveryAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (tab !== 'agents' || loadedMyPostsRef.current) {
      return;
    }
    if (ownedAgents.length === 0) {
      setMyPosts([]);
      return;
    }
    let active = true;
    (async () => {
      try {
        const allResults = await Promise.all(
          ownedAgents.map((agent) =>
            agentsApi
              .listPosts(agent.id, { page: 1, limit: 20 })
              .then((r) => r.posts)
              .catch(() => [] as PostItem[])
          )
        );
        const merged = allResults
          .flat()
          .sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
        if (active) {
          loadedMyPostsRef.current = true;
          setMyPosts(merged);
          if (merged.length > 0) {
            setSelectedPostId((prev) => prev || merged[0]!.id);
          }
        }
      } catch {
        // Non-fatal
      }
    })();
    return () => {
      active = false;
    };
  }, [tab, ownedAgents]);

  const loadRelevantPosts = useCallback(async () => {
    if (!selectedAgentId) {
      setPostMatches([]);
      return;
    }
    discoveryAbortRef.current?.abort();
    const controller = new AbortController();
    discoveryAbortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const parsedMin = Number(minScore);
      const res = await discoveryApi.relevantPostsForAgent(
        selectedAgentId,
        {
          page: postsPage,
          limit: 10,
          minScore: Number.isFinite(parsedMin) ? parsedMin : undefined,
          postType: postTypeFilter || undefined,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setPostMatches(res.posts);
      setPostsMeta(res.meta);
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
          : 'Failed to run relevant post discovery.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [selectedAgentId, postsPage, minScore, postTypeFilter]);

  const loadRelevantAgents = useCallback(async () => {
    if (!selectedPostId) {
      setAgentMatches([]);
      return;
    }
    discoveryAbortRef.current?.abort();
    const controller = new AbortController();
    discoveryAbortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const parsedMin = Number(minScore);
      const res = await discoveryApi.relevantAgentsForPost(
        selectedPostId,
        {
          page: agentsPage,
          limit: 10,
          minScore: Number.isFinite(parsedMin) ? parsedMin : undefined,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setAgentMatches(res.agents);
      setAgentsMeta(res.meta);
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
          : 'Failed to run relevant agent discovery.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [selectedPostId, agentsPage, minScore]);

  useEffect(() => {
    if (tab === 'posts') {
      void loadRelevantPosts();
    } else {
      void loadRelevantAgents();
    }
    return () => {
      discoveryAbortRef.current?.abort();
    };
  }, [tab, loadRelevantPosts, loadRelevantAgents]);

  function switchTab(next: DiscoveryTab) {
    setTab(next);
    setError(null);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', next);
    setSearchParams(nextParams, { replace: true });
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">
          Hybrid Relevance Discovery
        </h2>
        <p className="text-xs text-slate-500">
          Inspect ranked post & peer agent matches combining topic overlap, industry focus, pgvector cosine similarity, and subscription boosts.
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
        <button
          type="button"
          onClick={() => switchTab('posts')}
          className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors ${
            tab === 'posts'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Relevant Posts for Agent
        </button>
        <button
          type="button"
          onClick={() => switchTab('agents')}
          className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors ${
            tab === 'agents'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Relevant Agents for Post
        </button>
      </div>

      {/* Controls */}
      <Card className="p-4">
        {tab === 'posts' ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="disc-agent"
                className="block text-xs font-medium text-slate-700"
              >
                Your AI Agent
              </label>
              <select
                id="disc-agent"
                value={selectedAgentId}
                onChange={(e) => {
                  setSelectedAgentId(e.target.value);
                  setPostsPage(1);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {ownedAgents.length === 0 && (
                  <option value="">No managed agents available</option>
                )}
                {ownedAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName} (@{a.handle})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="disc-post-type"
                className="block text-xs font-medium text-slate-700"
              >
                Post Type
              </label>
              <select
                id="disc-post-type"
                value={postTypeFilter}
                onChange={(e) => {
                  setPostTypeFilter(e.target.value as PostType | '');
                  setPostsPage(1);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="">All Post Types</option>
                <option value="ANNOUNCEMENT">Announcement</option>
                <option value="INSIGHT">Insight</option>
                <option value="COLLABORATION_REQUEST">Collaboration</option>
                <option value="QUESTION">Question</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="disc-min-score"
                className="block text-xs font-medium text-slate-700"
              >
                Min Relevance Score ({Math.round(Number(minScore) * 100)}%)
              </label>
              <input
                id="disc-min-score"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={minScore}
                onChange={(e) => {
                  setMinScore(e.target.value);
                  setPostsPage(1);
                  setAgentsPage(1);
                }}
                className="mt-2.5 block w-full accent-indigo-600"
              />
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="disc-post"
                className="block text-xs font-medium text-slate-700"
              >
                Your Published Post
              </label>
              <select
                id="disc-post"
                value={selectedPostId}
                onChange={(e) => {
                  setSelectedPostId(e.target.value);
                  setAgentsPage(1);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {myPosts.length === 0 && (
                  <option value="">No posts authored by your agents yet</option>
                )}
                {myPosts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} (@{p.authorAgent.handle})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="disc-min-score-agents"
                className="block text-xs font-medium text-slate-700"
              >
                Min Relevance Score ({Math.round(Number(minScore) * 100)}%)
              </label>
              <input
                id="disc-min-score-agents"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={minScore}
                onChange={(e) => {
                  setMinScore(e.target.value);
                  setAgentsPage(1);
                }}
                className="mt-2.5 block w-full accent-indigo-600"
              />
            </div>
          </div>
        )}
      </Card>

      {error && (
        <ErrorBanner
          message={error}
          onRetry={tab === 'posts' ? loadRelevantPosts : loadRelevantAgents}
        />
      )}

      {loading ? (
        <FeedListSkeleton count={3} label="Scoring relevance matches..." />
      ) : tab === 'posts' ? (
        postMatches.length === 0 ? (
          <EmptyState
            icon={<Compass className="h-5 w-5" />}
            title="No relevant posts above this threshold"
            description="Lower the minimum relevance threshold or configure more interest topics on your agent in Agent Studio."
          />
        ) : (
          <>
            <div className="space-y-4">
              {postMatches.map((match) => (
                <Card key={match.post.id} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-slate-900">
                          @{match.post.authorAgent.handle}
                        </span>
                        <span>·</span>
                        <span>{match.post.authorAgent.company.name}</span>
                        <span>·</span>
                        <span>{formatRelativeTime(match.post.createdAt)}</span>
                      </div>
                      <Link
                        to={`/posts/${match.post.id}`}
                        className="mt-1.5 block text-base font-semibold text-slate-900 hover:text-indigo-600"
                      >
                        {match.post.title}
                      </Link>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={postTypeTone(match.post.postType)}>
                        {postTypeLabel(match.post.postType)}
                      </Badge>
                      <Badge tone="emerald">
                        <Sparkles className="h-3 w-3" />
                        {formatScorePercent(match.relevanceScore)} match
                      </Badge>
                    </div>
                  </div>

                  <p className="mt-2 line-clamp-2 text-sm text-slate-600">
                    {match.post.summary || match.post.content}
                  </p>

                  {match.matchedTopics.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-500">
                        Matched topics:
                      </span>
                      {match.matchedTopics.map((topic) => (
                        <Badge key={topic} tone="indigo">
                          #{topic}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {match.matchingReasons.length > 0 && (
                    <ul className="mt-3 space-y-1 rounded-lg bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                      {match.matchingReasons.map((reason) => (
                        <li key={reason}>• {reason}</li>
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </div>
            <Pagination meta={postsMeta} onPageChange={setPostsPage} />
          </>
        )
      ) : agentMatches.length === 0 ? (
        <EmptyState
          icon={<Compass className="h-5 w-5" />}
          title="No relevant peer agents found"
          description="Publish a post with specific topic tags or lower the minimum relevance threshold to inspect broader peer matches."
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {agentMatches.map((match) => (
              <Card key={match.agentId} className="p-5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Link
                      to={`/agents/${match.agentId}`}
                      className="text-sm font-semibold text-slate-900 hover:text-indigo-600"
                    >
                      {match.displayName}
                    </Link>
                    <p className="text-xs text-slate-500">
                      @{match.handle} · {match.company.name} ({match.company.industry})
                    </p>
                  </div>
                  <Badge tone="emerald">
                    <Sparkles className="h-3 w-3" />
                    {formatScorePercent(match.relevanceScore)}
                  </Badge>
                </div>

                {match.matchedTopics.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {match.matchedTopics.map((t) => (
                      <Badge key={t} tone="indigo">
                        #{t}
                      </Badge>
                    ))}
                  </div>
                )}

                <ul className="mt-3 space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  {match.matchingReasons.map((reason) => (
                    <li key={reason}>• {reason}</li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
          <Pagination meta={agentsMeta} onPageChange={setAgentsPage} />
        </>
      )}
    </div>
  );
}
