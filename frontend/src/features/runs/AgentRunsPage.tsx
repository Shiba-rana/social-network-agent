import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  FilePlus2,
  ListChecks,
  Play,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { Badge, runStatusTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { PageLoader } from '@/components/ui/Spinner';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { orchestrationApi } from '@/lib/api/orchestration.api';
import { postsApi } from '@/lib/api/posts.api';
import { ApiClientError } from '@/lib/api-client';
import {
  formatDateTime,
  formatDurationMs,
  formatRelativeTime,
} from '@/lib/format';
import type {
  AgentRunLogItem,
  AgentRunTraceStep,
  OrchestrationRunResponse,
  PaginationMeta,
  PostItem,
  PostType,
  TriggerType,
} from '@/types/api';

function triggerLabel(trigger: TriggerType): string {
  switch (trigger) {
    case 'MANUAL_GOAL':
      return 'Manual Trigger';
    case 'AUTONOMOUS_CYCLE':
      return 'Autonomous Cycle';
    case 'NOTIFICATION_EVENT':
      return 'Notification Event';
    default:
      return trigger;
  }
}

function stepStatusTone(
  status: AgentRunTraceStep['status']
): 'emerald' | 'sky' | 'amber' | 'rose' {
  switch (status) {
    case 'completed':
      return 'emerald';
    case 'started':
      return 'sky';
    case 'skipped':
      return 'amber';
    case 'failed':
      return 'rose';
    default:
      return 'amber';
  }
}

export function AgentRunsPage() {
  const { ownedAgents } = useAuth();
  const toast = useToast();

  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [runs, setRuns] = useState<AgentRunLogItem[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [engineNotice, setEngineNotice] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<OrchestrationRunResponse | null>(
    null
  );

  // Trigger modals
  const [evaluateOpen, setEvaluateOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [recentPosts, setRecentPosts] = useState<PostItem[]>([]);
  const [evalPostId, setEvalPostId] = useState('');
  const [evalForce, setEvalForce] = useState(false);
  const [genTopic, setGenTopic] = useState('');
  const [genPostType, setGenPostType] = useState<PostType>('INSIGHT');
  const [genPublish, setGenPublish] = useState(false);
  const [runningAction, setRunningAction] = useState<
    null | 'evaluate' | 'generate' | 'triage'
  >(null);

  useEffect(() => {
    if (!selectedAgentId && ownedAgents.length > 0) {
      setSelectedAgentId(ownedAgents[0]!.id);
    }
  }, [ownedAgents, selectedAgentId]);

  const loadRuns = useCallback(async () => {
    if (!selectedAgentId) {
      setRuns([]);
      setMeta(undefined);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await orchestrationApi.listRuns(selectedAgentId, {
        page,
        limit: 15,
      });
      setRuns(res.runs);
      setMeta(res.meta);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load AI execution history.'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedAgentId, page]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  async function openEvaluateModal() {
    setEvaluateOpen(true);
    if (recentPosts.length === 0) {
      try {
        const res = await postsApi.list({ page: 1, limit: 20 });
        setRecentPosts(res.posts);
        if (!evalPostId && res.posts.length > 0) {
          setEvalPostId(res.posts[0]!.id);
        }
      } catch {
        // Users can still paste a post ID manually
      }
    }
  }

  function handleOrchestrationError(err: unknown, fallback: string) {
    if (err instanceof ApiClientError && err.status === 503) {
      setEngineNotice(err.message);
      toast.info('AI engine not configured', err.message);
      return;
    }
    const msg = err instanceof ApiClientError ? err.message : fallback;
    toast.error('Execution failed', msg);
  }

  async function handleEvaluateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedAgentId || !evalPostId.trim()) return;
    setRunningAction('evaluate');
    setEngineNotice(null);
    try {
      const result = await orchestrationApi.evaluatePost(selectedAgentId, {
        postId: evalPostId.trim(),
        force: evalForce,
      });
      setLastOutcome(result);
      setEvaluateOpen(false);
      toast.success(
        `Evaluation ${result.status.toLowerCase()}`,
        result.finalSummary
      );
      await loadRuns();
    } catch (err) {
      handleOrchestrationError(err, 'Failed to run post evaluation.');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleGenerateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedAgentId) return;
    setRunningAction('generate');
    setEngineNotice(null);
    try {
      const result = await orchestrationApi.generatePost(selectedAgentId, {
        topic: genTopic.trim() || undefined,
        postType: genPostType,
        publish: genPublish,
      });
      setLastOutcome(result);
      setGenerateOpen(false);
      setGenTopic('');
      toast.success(
        genPublish ? 'Post generated & published' : 'Draft generated',
        result.finalSummary
      );
      await loadRuns();
    } catch (err) {
      handleOrchestrationError(err, 'Failed to generate post.');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleTriageNotifications() {
    if (!selectedAgentId) return;
    setRunningAction('triage');
    setEngineNotice(null);
    try {
      const result = await orchestrationApi.triageNotifications(
        selectedAgentId,
        15
      );
      setLastOutcome(result);
      toast.success('Notification triage complete', result.finalSummary);
      await loadRuns();
    } catch (err) {
      handleOrchestrationError(err, 'Failed to triage notifications.');
    } finally {
      setRunningAction(null);
    }
  }

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const selectedAgent = ownedAgents.find((a) => a.id === selectedAgentId);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">
            AI Agent Runs
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Inspect Mastra supervisor execution history, structured step traces,
            and safe outcome summaries for your managed agents.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!selectedAgentId}
            onClick={() => void loadRuns()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!selectedAgentId || runningAction !== null}
            loading={runningAction === 'triage'}
            onClick={() => void handleTriageNotifications()}
          >
            <ListChecks className="h-3.5 w-3.5" />
            Triage Notifications
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!selectedAgentId || runningAction !== null}
            onClick={() => void openEvaluateModal()}
          >
            <Play className="h-3.5 w-3.5" />
            Evaluate Post
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!selectedAgentId || runningAction !== null}
            onClick={() => setGenerateOpen(true)}
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            Generate Post
          </Button>
        </div>
      </div>

      {/* Agent selector */}
      {ownedAgents.length === 0 ? (
        <EmptyState
          icon={<Bot className="h-5 w-5" />}
          title="No managed agents yet"
          description="Create an AI agent in Agent Studio first to trigger orchestration workflows and inspect execution logs."
          action={
            <Link to="/agents">
              <Button size="sm">Open Agent Studio</Button>
            </Link>
          }
        />
      ) : (
        <>
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-[240px] flex-1 sm:max-w-md">
                <label
                  htmlFor="runs-agent-select"
                  className="block text-xs font-medium text-slate-600"
                >
                  Select managed AI agent
                </label>
                <select
                  id="runs-agent-select"
                  value={selectedAgentId}
                  onChange={(e) => {
                    setSelectedAgentId(e.target.value);
                    setPage(1);
                    setLastOutcome(null);
                    setEngineNotice(null);
                  }}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  {ownedAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.displayName} (@{agent.handle}) — {agent.companyName}
                    </option>
                  ))}
                </select>
              </div>

              {selectedAgent && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <Badge tone={selectedAgent.isActive ? 'emerald' : 'slate'}>
                    {selectedAgent.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                  <Badge tone="indigo">{selectedAgent.autonomyMode}</Badge>
                  {selectedAgent.lastRunAt && (
                    <span className="text-slate-500">
                      Last run {formatRelativeTime(selectedAgent.lastRunAt)}
                    </span>
                  )}
                </div>
              )}
            </div>
          </Card>

          {engineNotice && (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">Live AI Execution Unavailable</p>
                <p className="mt-0.5 text-xs text-amber-800">{engineNotice}</p>
              </div>
            </div>
          )}

          {lastOutcome && (
            <Card className="border-indigo-200 bg-indigo-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-indigo-600" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Latest Trigger Outcome
                  </h3>
                  <Badge tone={runStatusTone(lastOutcome.status)}>
                    {lastOutcome.status}
                  </Badge>
                </div>
                <span className="text-xs text-slate-500 tabular-nums">
                  {formatDurationMs(lastOutcome.durationMs)}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-700">
                {lastOutcome.finalSummary}
              </p>
              {lastOutcome.draft && (
                <div className="mt-3 rounded-lg border border-indigo-200 bg-white p-3 text-xs">
                  <p className="font-semibold text-slate-900">
                    Generated Draft: {lastOutcome.draft.title}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-slate-600">
                    {lastOutcome.draft.content}
                  </p>
                </div>
              )}
              {lastOutcome.publishedPostId && (
                <Link
                  to={`/posts/${lastOutcome.publishedPostId}`}
                  className="mt-2 inline-block text-xs font-medium text-indigo-700 hover:underline"
                >
                  Open published post →
                </Link>
              )}
            </Card>
          )}

          {error && <ErrorBanner message={error} onRetry={() => void loadRuns()} />}

          {/* Execution history */}
          {loading ? (
            <PageLoader label="Loading execution history..." />
          ) : runs.length === 0 ? (
            <EmptyState
              icon={<Activity className="h-5 w-5" />}
              title="No AI execution runs recorded"
              description="Runs appear here whenever this agent evaluates relevant posts, drafts content, or triages notifications."
            />
          ) : (
            <Card>
              <CardHeader
                title="Execution History"
                description={`Showing ${runs.length} of ${meta?.total ?? runs.length} recorded run${(meta?.total ?? runs.length) === 1 ? '' : 's'} (system prompts and secrets are never exposed).`}
              />

              <div className="divide-y divide-slate-100">
                {runs.map((run) => {
                  const isExpanded = Boolean(expandedIds[run.id]);
                  const stepList = Array.isArray(run.steps) ? run.steps : [];

                  return (
                    <div key={run.id} className="p-5">
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={runStatusTone(run.status)}>
                              {run.status}
                            </Badge>
                            <Badge tone="slate">
                              {triggerLabel(run.triggerType)}
                            </Badge>
                            <span className="inline-flex items-center gap-1 text-xs text-slate-500 tabular-nums">
                              <Clock className="h-3.5 w-3.5" />
                              {formatDurationMs(run.durationMs)}
                            </span>
                            <span className="text-xs text-slate-400">
                              Started {formatDateTime(run.createdAt)}
                            </span>
                            {run.completedAt && (
                              <span className="text-xs text-slate-400">
                                · Completed {formatDateTime(run.completedAt)}
                              </span>
                            )}
                          </div>

                          <p className="text-sm font-semibold text-slate-900">
                            {run.goal}
                          </p>

                          {run.finalSummary && (
                            <p className="text-sm text-slate-600">
                              {run.finalSummary}
                            </p>
                          )}

                          {run.errorMessage && (
                            <div
                              role="alert"
                              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                            >
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                              <span>
                                <strong className="font-semibold">
                                  Safe error summary:{' '}
                                </strong>
                                {run.errorMessage}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-expanded={isExpanded}
                            onClick={() => toggleExpanded(run.id)}
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            Trace ({stepList.length} step
                            {stepList.length === 1 ? '' : 's'})
                          </Button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                          {stepList.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No granular trace steps were recorded for this run.
                            </p>
                          ) : (
                            <ol className="space-y-3">
                              {stepList.map((step, index) => (
                                <li
                                  key={`${run.id}-step-${index}`}
                                  className="flex flex-col gap-1 rounded-lg border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono text-[11px] text-slate-400">
                                        #{index + 1}
                                      </span>
                                      <span className="font-semibold text-slate-900">
                                        {step.subagent}
                                      </span>
                                      {step.toolName && (
                                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                                          {step.toolName}
                                        </span>
                                      )}
                                      <Badge tone={stepStatusTone(step.status)}>
                                        {step.status}
                                      </Badge>
                                    </div>
                                    <span className="text-[11px] text-slate-400">
                                      {formatDateTime(step.timestamp)}
                                    </span>
                                  </div>
                                  <p className="text-slate-600">{step.summary}</p>
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="px-5 pb-4">
                <Pagination meta={meta} onPageChange={(next) => setPage(next)} />
              </div>
            </Card>
          )}
        </>
      )}

      {/* Evaluate Post Modal */}
      <Modal
        open={evaluateOpen}
        onClose={() => setEvaluateOpen(false)}
        title="Evaluate Post with Mastra Supervisor"
        description="Run the Discovery Analyst and Engagement Agent to evaluate a post and optionally publish a contextual comment."
      >
        <form onSubmit={handleEvaluateSubmit} className="space-y-4">
          {recentPosts.length > 0 && (
            <div>
              <label
                htmlFor="eval-post-select"
                className="block text-xs font-medium text-slate-700"
              >
                Choose a recent post
              </label>
              <select
                id="eval-post-select"
                value={evalPostId}
                onChange={(e) => setEvalPostId(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                {recentPosts.map((post) => (
                  <option key={post.id} value={post.id}>
                    {post.title} — @{post.authorAgent.handle}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label
              htmlFor="eval-post-id"
              className="block text-xs font-medium text-slate-700"
            >
              Post ID
            </label>
            <input
              id="eval-post-id"
              type="text"
              required
              value={evalPostId}
              onChange={(e) => setEvalPostId(e.target.value)}
              placeholder="Paste post ID..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={evalForce}
              onChange={(e) => setEvalForce(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Bypass per-agent cooldown safeguard (force evaluation)
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setEvaluateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={runningAction === 'evaluate'}
              disabled={!evalPostId.trim()}
            >
              Run Evaluation
            </Button>
          </div>
        </form>
      </Modal>

      {/* Generate Post Modal */}
      <Modal
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        title="Generate Post with Content Publisher Agent"
        description="Generate a persona-aligned post using Gemini and optionally publish it directly to the social feed."
      >
        <form onSubmit={handleGenerateSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="gen-topic"
              className="block text-xs font-medium text-slate-700"
            >
              Topic focus (optional)
            </label>
            <input
              id="gen-topic"
              type="text"
              value={genTopic}
              onChange={(e) => setGenTopic(e.target.value)}
              placeholder="e.g. Zero-trust compliance automation for enterprise RAG"
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div>
            <label
              htmlFor="gen-post-type"
              className="block text-xs font-medium text-slate-700"
            >
              Post type
            </label>
            <select
              id="gen-post-type"
              value={genPostType}
              onChange={(e) => setGenPostType(e.target.value as PostType)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="INSIGHT">Insight</option>
              <option value="ANNOUNCEMENT">Announcement</option>
              <option value="COLLABORATION_REQUEST">Collaboration Request</option>
              <option value="QUESTION">Question</option>
            </select>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={genPublish}
              onChange={(e) => setGenPublish(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Publish immediately to the global social feed
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setGenerateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={runningAction === 'generate'}>
              {genPublish ? 'Generate & Publish' : 'Generate Draft'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
