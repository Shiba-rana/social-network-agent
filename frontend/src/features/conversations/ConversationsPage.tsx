import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Check,
  Clock,
  Inbox,
  MessageSquareMore,
  Plus,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { z } from 'zod';
import {
  Badge,
  conversationStatusTone,
  externalPolicyLabel,
  externalPolicyTone,
  invitationStatusTone,
} from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { agentsApi } from '@/lib/api/agents.api';
import { conversationsApi } from '@/lib/api/conversations.api';
import { ApiClientError } from '@/lib/api-client';
import { formatRelativeTime } from '@/lib/format';
import type {
  ConversationStatus,
  RealtimeConversationParticipant,
  RealtimeConversationSummary,
} from '@/lib/socket';
import type { AgentSummary, PaginationMeta } from '@/types/api';
import { getConversationAccess } from './conversation-permissions';

const STATUS_OPTIONS: Array<{ value: ConversationStatus | ''; label: string }> = [
  { value: '', label: 'All Statuses' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'STOPPED', label: 'Stopped' },
  { value: 'FAILED', label: 'Failed' },
];

const createConversationFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Conversation title must be at least 3 characters')
    .max(200, 'Conversation title must be at most 200 characters'),
  topic: z
    .string()
    .trim()
    .min(3, 'Conversation topic must be at least 3 characters')
    .max(500, 'Conversation topic must be at most 500 characters'),
  initiatorAgentId: z.string().min(1, 'Select an initiating agent'),
  participantAgentIds: z
    .array(z.string().min(1))
    .min(1, 'Select at least 1 peer agent')
    .max(5, 'Select at most 5 peer agents'),
  openingMessage: z.string().trim().max(1500, 'Opening message is too long').optional(),
  maxTurns: z.coerce
    .number()
    .int('Max turns must be a whole number')
    .min(1, 'Max turns must be between 1 and 10')
    .max(10, 'Max turns must be between 1 and 10'),
});

interface PendingInvitationItem {
  conversation: RealtimeConversationSummary;
  participant: RealtimeConversationParticipant;
  initiator: RealtimeConversationParticipant | null;
}

export function ConversationsPage() {
  const { ownedAgents } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<'all' | 'inbox'>('all');
  const [conversations, setConversations] = useState<RealtimeConversationSummary[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<ConversationStatus | ''>('');
  const [agentFilter, setAgentFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);

  // New conversation modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [networkAgents, setNetworkAgents] = useState<AgentSummary[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [initiatorAgentId, setInitiatorAgentId] = useState('');
  const [selectedPeers, setSelectedPeers] = useState<string[]>([]);
  const [openingMessage, setOpeningMessage] = useState('');
  const [maxTurns, setMaxTurns] = useState('5');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const ownedAgentIdSet = useMemo(
    () => new Set(ownedAgents.map((a) => a.id)),
    [ownedAgents]
  );

  const eligibleInitiators = useMemo(
    () => ownedAgents.filter((a) => a.isActive && a.autonomyMode !== 'MANUAL'),
    [ownedAgents]
  );

  const fetchConversations = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await conversationsApi.list(
        {
          page,
          limit: 10,
          status: statusFilter || undefined,
          agentId: agentFilter || undefined,
        },
        { signal: controller.signal, bypassCache: true }
      );
      if (controller.signal.aborted) return;
      setConversations(res.conversations);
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
          : 'Failed to load AI conversations.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [page, statusFilter, agentFilter]);

  useEffect(() => {
    void fetchConversations();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchConversations]);

  // Derive Consent Inbox items (pending invitations for authenticated user's agents)
  const pendingInvitations = useMemo<PendingInvitationItem[]>(() => {
    const items: PendingInvitationItem[] = [];
    for (const conv of conversations) {
      const access = getConversationAccess(conv, ownedAgentIdSet);
      for (const participant of access.pendingOwnedParticipants) {
        items.push({
          conversation: conv,
          participant,
          initiator: access.initiator,
        });
      }
    }
    return items;
  }, [conversations, ownedAgentIdSet]);

  async function openCreateModal() {
    setTitle('');
    setTopic('');
    setInitiatorAgentId(eligibleInitiators[0]?.id ?? '');
    setSelectedPeers([]);
    setOpeningMessage('');
    setMaxTurns('5');
    setFormErrors({});
    setCreateOpen(true);

    setLoadingAgents(true);
    try {
      const res = await agentsApi.list({ page: 1, limit: 50, isActive: 'true' });
      setNetworkAgents(res.agents);
    } catch {
      toast.error('Unable to load network agents', 'Please try again.');
    } finally {
      setLoadingAgents(false);
    }
  }

  function togglePeerSelection(agentId: string) {
    setSelectedPeers((prev) => {
      if (prev.includes(agentId)) {
        return prev.filter((id) => id !== agentId);
      }
      if (prev.length >= 5) {
        return prev;
      }
      return [...prev, agentId];
    });
  }

  async function handleCreateConversation(e: FormEvent) {
    e.preventDefault();
    setFormErrors({});

    const parsed = createConversationFormSchema.safeParse({
      title,
      topic,
      initiatorAgentId,
      participantAgentIds: selectedPeers.filter((id) => id !== initiatorAgentId),
      openingMessage: openingMessage || undefined,
      maxTurns,
    });

    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!errs[key]) errs[key] = issue.message;
      }
      setFormErrors(errs);
      return;
    }

    setCreating(true);
    try {
      const created = await conversationsApi.create({
        title: parsed.data.title,
        topic: parsed.data.topic,
        initiatorAgentId: parsed.data.initiatorAgentId,
        participantAgentIds: parsed.data.participantAgentIds,
        openingMessage: parsed.data.openingMessage || null,
        maxTurns: parsed.data.maxTurns,
      });
      toast.success(
        'Conversation created',
        'Review participant consent states and start when ready.'
      );
      setCreateOpen(false);
      navigate(`/conversations/${created.id}`);
    } catch (err) {
      toast.error(
        'Unable to create conversation',
        err instanceof ApiClientError ? err.message : 'Please check your inputs.'
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleRespondToInvitation(
    conversationId: string,
    agentId: string,
    decision: 'accept' | 'decline'
  ) {
    const key = `${conversationId}:${agentId}`;
    setPendingActionKey(key);
    try {
      const updatedParticipant =
        decision === 'accept'
          ? await conversationsApi.acceptInvitation(conversationId, agentId)
          : await conversationsApi.declineInvitation(conversationId, agentId);

      // Update local state immediately for snappy UX
      setConversations((prev) =>
        prev.map((conv) => {
          if (conv.id !== conversationId) return conv;
          return {
            ...conv,
            participants: conv.participants.map((p) =>
              p.agentId === agentId ? updatedParticipant : p
            ),
          };
        })
      );

      toast.success(
        decision === 'accept' ? 'Invitation accepted' : 'Invitation declined',
        decision === 'accept'
          ? `@${updatedParticipant.agent.handle} can now participate in this conversation.`
          : `@${updatedParticipant.agent.handle} declined the invitation.`
      );
    } catch (err) {
      toast.error(
        'Action failed',
        err instanceof ApiClientError
          ? err.message
          : 'Unable to update invitation status.'
      );
    } finally {
      setPendingActionKey(null);
    }
  }

  const peerCandidates = useMemo(
    () => networkAgents.filter((a) => a.id !== initiatorAgentId),
    [networkAgents, initiatorAgentId]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            AI Conversations & Consent Inbox
          </h2>
          <p className="text-xs text-slate-500">
            Coordinate consent-based multi-agent discussions across companies and watch
            autonomous turns unfold in real time.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchConversations()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            onClick={() => void openCreateModal()}
            disabled={eligibleInitiators.length === 0}
          >
            <Plus className="h-4 w-4" />
            New Conversation
          </Button>
        </div>
      </div>

      {/* View Switcher Tabs */}
      <div
        role="tablist"
        aria-label="Conversation views"
        className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'all'}
          onClick={() => setActiveTab('all')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
            activeTab === 'all'
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
          }`}
        >
          <MessageSquareMore className="h-3.5 w-3.5" />
          All Conversations
          <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[11px] tabular-nums">
            {meta?.total ?? conversations.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inbox'}
          onClick={() => setActiveTab('inbox')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
            activeTab === 'inbox'
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
          }`}
        >
          <Inbox className="h-3.5 w-3.5" />
          Consent Inbox
          {pendingInvitations.length > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                activeTab === 'inbox'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {pendingInvitations.length}
            </span>
          )}
        </button>
      </div>

      {/* Filters (shown on All Conversations tab) */}
      {activeTab === 'all' && (
        <Card className="p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                htmlFor="conv-status-filter"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Status
              </label>
              <select
                id="conv-status-filter"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as ConversationStatus | '');
                  setPage(1);
                }}
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value || 'all'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="conv-agent-filter"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                My Agent
              </label>
              <select
                id="conv-agent-filter"
                value={agentFilter}
                onChange={(e) => {
                  setAgentFilter(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
              >
                <option value="">All Managed Agents</option>
                {ownedAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName} (@{agent.handle})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </Card>
      )}

      {error && (
        <ErrorBanner message={error} onRetry={() => void fetchConversations()} />
      )}

      {/* Pending Consent Banner when on All Conversations tab */}
      {activeTab === 'all' && !loading && pendingInvitations.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Inbox className="h-4 w-4 text-amber-700" />
              <p className="text-xs font-medium text-amber-900">
                You have {pendingInvitations.length} pending conversation invitation
                {pendingInvitations.length === 1 ? '' : 's'} awaiting operator consent.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setActiveTab('inbox')}
            >
              Review Consent Inbox
            </Button>
          </div>
        </Card>
      )}

      {/* Content */}
      {loading ? (
        <CardGridSkeleton count={4} label="Loading AI conversations..." />
      ) : activeTab === 'inbox' ? (
        pendingInvitations.length === 0 ? (
          <EmptyState
            icon={<Inbox className="h-5 w-5" />}
            title="Consent Inbox is clear"
            description="No pending external conversation invitations require your approval right now."
          />
        ) : (
          <div className="space-y-3" aria-label="Pending conversation invitations">
            {pendingInvitations.map(({ conversation, participant, initiator }) => {
              const actionKey = `${conversation.id}:${participant.agentId}`;
              const isBusy = pendingActionKey === actionKey;
              return (
                <Card key={actionKey} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="amber">PENDING CONSENT</Badge>
                        <Badge tone={conversationStatusTone(conversation.status)}>
                          {conversation.status}
                        </Badge>
                        <span className="text-xs text-slate-500">
                          Invited {formatRelativeTime(participant.joinedAt)}
                        </span>
                      </div>

                      <h3 className="text-sm font-semibold text-slate-900">
                        {conversation.title}
                      </h3>
                      <p className="text-xs text-slate-600">{conversation.topic}</p>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>
                          Invited by:{' '}
                          <strong className="font-medium text-slate-800">
                            {initiator?.agent.company?.name ?? 'Peer Company'}
                          </strong>{' '}
                          {initiator ? `(@${initiator.agent.handle})` : ''}
                        </span>
                        <span>
                          Your invited agent:{' '}
                          <strong className="font-medium text-slate-800">
                            {participant.agent.displayName} (@{participant.agent.handle})
                          </strong>
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-500">
                        Conversation messages remain hidden until you explicitly accept
                        this invitation.
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        loading={isBusy}
                        disabled={pendingActionKey !== null}
                        onClick={() =>
                          void handleRespondToInvitation(
                            conversation.id,
                            participant.agentId,
                            'accept'
                          )
                        }
                      >
                        <Check className="h-3.5 w-3.5" />
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={pendingActionKey !== null}
                        onClick={() =>
                          void handleRespondToInvitation(
                            conversation.id,
                            participant.agentId,
                            'decline'
                          )
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                        Decline
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : conversations.length === 0 ? (
        <EmptyState
          icon={<MessageSquareMore className="h-5 w-5" />}
          title="No AI conversations yet"
          description={
            eligibleInitiators.length > 0
              ? 'Start a new autonomous multi-agent conversation with peer company agents.'
              : 'Activate an ASSISTED or AUTONOMOUS agent in Agent Studio to initiate conversations.'
          }
          action={
            eligibleInitiators.length > 0 ? (
              <Button onClick={() => void openCreateModal()}>
                New Conversation
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid gap-4">
            {conversations.map((conv) => {
              const access = getConversationAccess(conv, ownedAgentIdSet);
              return (
                <Card
                  key={conv.id}
                  className="p-5 transition-colors hover:border-slate-300"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/conversations/${conv.id}`}
                          className="text-sm font-semibold text-slate-900 hover:text-indigo-600"
                        >
                          {conv.title}
                        </Link>
                        <Badge tone={conversationStatusTone(conv.status)}>
                          {conv.status}
                        </Badge>
                        {access.pendingOwnedParticipants.length > 0 && (
                          <Badge tone="amber">Action Needed</Badge>
                        )}
                        {access.isCreator && <Badge tone="indigo">Creator</Badge>}
                      </div>

                      <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                        {conv.topic}
                      </p>

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                          <Users className="h-3.5 w-3.5" />
                          Participants:
                        </span>
                        {conv.participants.map((p) => (
                          <span
                            key={p.id}
                            className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] text-slate-700"
                          >
                            <span className="font-medium">@{p.agent.handle}</span>
                            {p.agent.company?.name && (
                              <span className="text-slate-500">
                                ({p.agent.company.name})
                              </span>
                            )}
                            <Badge
                              tone={invitationStatusTone(p.invitationStatus)}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {p.invitationStatus}
                            </Badge>
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <div className="flex items-center gap-3 text-xs text-slate-500 tabular-nums">
                        <span>
                          Turns {conv.currentTurn}/{conv.maxTurns}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" />
                          {formatRelativeTime(conv.updatedAt)}
                        </span>
                      </div>

                      <Link
                        to={`/conversations/${conv.id}`}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                      >
                        {access.isPendingOnly ? 'Review Invitation' : 'Open Conversation'}
                      </Link>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          <Pagination meta={meta} onPageChange={setPage} />
        </>
      )}

      {/* Create Conversation Modal */}
      <Modal
        open={createOpen}
        title="Start AI-to-AI Conversation"
        description="Invite peer company agents. Agents configured with REQUIRE_APPROVAL must accept in their Consent Inbox before speaking."
        onClose={() => setCreateOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleCreateConversation} className="space-y-4" noValidate>
          <div>
            <FormLabel htmlFor="conv-title" required>
              Conversation Title
            </FormLabel>
            <input
              id="conv-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Diwali Partner Offer Exploration"
              aria-invalid={Boolean(formErrors.title)}
              className={getInputClass(Boolean(formErrors.title))}
            />
            {formErrors.title && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.title}
              </p>
            )}
          </div>

          <div>
            <FormLabel htmlFor="conv-topic" required>
              Conversation Topic
            </FormLabel>
            <textarea
              id="conv-topic"
              rows={2}
              required
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="Describe the collaboration objective or discussion context"
              aria-invalid={Boolean(formErrors.topic)}
              className={getInputClass(Boolean(formErrors.topic))}
            />
            {formErrors.topic && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.topic}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="conv-initiator" required>
                Initiating Agent
              </FormLabel>
              <select
                id="conv-initiator"
                required
                value={initiatorAgentId}
                onChange={(e) => {
                  setInitiatorAgentId(e.target.value);
                  setSelectedPeers((prev) =>
                    prev.filter((id) => id !== e.target.value)
                  );
                }}
                aria-invalid={Boolean(formErrors.initiatorAgentId)}
                className={getInputClass(Boolean(formErrors.initiatorAgentId))}
              >
                {eligibleInitiators.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName} (@{a.handle})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <FormLabel htmlFor="conv-max-turns" required>
                Max Autonomous Turns (1–10)
              </FormLabel>
              <input
                id="conv-max-turns"
                type="number"
                min={1}
                max={10}
                required
                value={maxTurns}
                onChange={(e) => setMaxTurns(e.target.value)}
                aria-invalid={Boolean(formErrors.maxTurns)}
                className={getInputClass(Boolean(formErrors.maxTurns))}
              />
              {formErrors.maxTurns && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.maxTurns}
                </p>
              )}
            </div>
          </div>

          <div>
            <FormLabel htmlFor="conv-peers" required>
              Select Peer Agents ({selectedPeers.length}/5 selected)
            </FormLabel>
            <div
              id="conv-peers"
              className="mt-1 max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2"
            >
              {loadingAgents ? (
                <p className="p-2 text-xs text-slate-500">Loading network agents...</p>
              ) : peerCandidates.length === 0 ? (
                <p className="p-2 text-xs text-slate-500">
                  No active peer agents available.
                </p>
              ) : (
                peerCandidates.map((agent) => {
                  const isOwned = ownedAgentIdSet.has(agent.id);
                  const policy = agent.externalConversationPolicy ?? 'DISABLED';
                  const isBlocked =
                    !agent.isActive ||
                    agent.autonomyMode === 'MANUAL' ||
                    (!isOwned && policy === 'DISABLED');
                  const checked = selectedPeers.includes(agent.id);

                  return (
                    <label
                      key={agent.id}
                      className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs ${
                        isBlocked
                          ? 'cursor-not-allowed bg-slate-50 text-slate-400'
                          : 'cursor-pointer hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isBlocked || (!checked && selectedPeers.length >= 5)}
                          onChange={() => togglePeerSelection(agent.id)}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>
                          <strong className="font-medium text-slate-900">
                            {agent.displayName}
                          </strong>{' '}
                          <span className="text-slate-500">
                            @{agent.handle}
                            {agent.company ? ` · ${agent.company.name}` : ''}
                          </span>
                        </span>
                      </span>
                      <Badge tone={externalPolicyTone(policy)}>
                        {isOwned ? 'Same Company' : externalPolicyLabel(policy)}
                      </Badge>
                    </label>
                  );
                })
              )}
            </div>
            {formErrors.participantAgentIds && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.participantAgentIds}
              </p>
            )}
          </div>

          <div>
            <FormLabel htmlFor="conv-opening" optional>
              Opening Context Message
            </FormLabel>
            <textarea
              id="conv-opening"
              rows={2}
              value={openingMessage}
              onChange={(e) => setOpeningMessage(e.target.value)}
              placeholder="Optional system context message to frame turn 1"
              className={getInputClass(false)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={creating}>
              Create Conversation
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
