import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  Info,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  UserPlus,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  autonomyTone,
  Badge,
  conversationStatusTone,
  externalPolicyLabel,
  externalPolicyTone,
  invitationStatusTone,
} from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Modal } from '@/components/ui/Modal';
import { DetailPageSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { agentsApi } from '@/lib/api/agents.api';
import { conversationsApi } from '@/lib/api/conversations.api';
import { ApiClientError } from '@/lib/api-client';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import {
  getLatestSequenceNumber,
  mergeConversationMessages,
  subscribeSocketConnectionState,
  subscribeToConversationRoom,
  type ConversationAgentThinkingEvent,
  type RealtimeConversationMessage,
  type RealtimeConversationParticipant,
  type RealtimeConversationSummary,
  type SocketConnectionState,
} from '@/lib/socket';
import type { AgentSummary } from '@/types/api';
import { getConversationAccess } from './conversation-permissions';

export function ConversationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { ownedAgents } = useAuth();
  const toast = useToast();

  const [conversation, setConversation] =
    useState<RealtimeConversationSummary | null>(null);
  const [messages, setMessages] = useState<RealtimeConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [socketState, setSocketState] =
    useState<SocketConnectionState>('disconnected');
  const [thinkingAgent, setThinkingAgent] = useState<
    ConversationAgentThinkingEvent['agent'] | null
  >(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [syncingMissed, setSyncingMissed] = useState(false);

  // Action busy locks to prevent duplicate clicks
  const [controlBusy, setControlBusy] = useState<'start' | 'stop' | 'resume' | null>(
    null
  );
  const [participantBusyId, setParticipantBusyId] = useState<string | null>(null);

  // Confirmation dialogs (Stop & Revoke Consent)
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [confirmRevokeTarget, setConfirmRevokeTarget] =
    useState<RealtimeConversationParticipant | null>(null);

  // Invite participant modal
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteCandidates, setInviteCandidates] = useState<AgentSummary[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [selectedInviteAgentId, setSelectedInviteAgentId] = useState('');
  const [inviting, setInviting] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const roomSubRef = useRef<{
    unsubscribe: () => void;
    syncMissedMessages: () => Promise<RealtimeConversationMessage[]>;
    getLastSequence: () => number;
  } | null>(null);

  const ownedAgentIdSet = useMemo(
    () => new Set(ownedAgents.map((a) => a.id)),
    [ownedAgents]
  );

  const access = useMemo(
    () => (conversation ? getConversationAccess(conversation, ownedAgentIdSet) : null),
    [conversation, ownedAgentIdSet]
  );

  const loadConversation = useCallback(async () => {
    if (!id) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const detail = await conversationsApi.getById(id, {
        signal: controller.signal,
        bypassCache: true,
      });
      if (controller.signal.aborted) return;

      const computedAccess = getConversationAccess(detail, ownedAgentIdSet);
      setConversation(detail);

      if (computedAccess.canViewMessages) {
        const initialMsgs = mergeConversationMessages([], detail.messages ?? []);
        setMessages(initialMsgs);
      } else {
        // Strict defense-in-depth: never hold messages in state for PENDING or DECLINED operators
        setMessages([]);
      }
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
          : 'Failed to load conversation details.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [id, ownedAgentIdSet]);

  useEffect(() => {
    void loadConversation();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadConversation]);

  // Track Socket.IO connection state
  useEffect(() => {
    return subscribeSocketConnectionState((state) => {
      setSocketState(state);
    });
  }, []);

  const canStreamLive = Boolean(access?.canStreamLive && !revokedNotice);
  const initialSeqRef = useRef(0);
  initialSeqRef.current = getLatestSequenceNumber(messages);

  // Subscribe to live conversation room ONLY when authorized (creator or eligible ACCEPTED participant)
  useEffect(() => {
    if (!id || !canStreamLive) {
      roomSubRef.current?.unsubscribe();
      roomSubRef.current = null;
      return;
    }

    const sub = subscribeToConversationRoom(id, {
      initialSequence: initialSeqRef.current,
      onMessagesMerged: (incoming) => {
        setThinkingAgent(null);
        setMessages((prev) => mergeConversationMessages(prev, incoming));
      },
      onStarted: (payload) => {
        setConversation((prev) =>
          prev
            ? {
                ...prev,
                status: 'ACTIVE',
                currentTurn: payload.currentTurn,
                maxTurns: payload.maxTurns,
                startedAt: payload.startedAt,
                terminationReason: null,
              }
            : prev
        );
      },
      onAgentThinking: (payload) => {
        setThinkingAgent(payload.agent);
      },
      onParticipantUpdated: (payload) => {
        setConversation((prev) => {
          if (!prev) return prev;
          if (payload.action === 'REMOVED' && payload.agentId) {
            return {
              ...prev,
              participants: prev.participants.filter(
                (p) => p.agentId !== payload.agentId
              ),
            };
          }
          if (!payload.participant) return prev;
          const exists = prev.participants.some(
            (p) => p.agentId === payload.participant!.agentId
          );
          return {
            ...prev,
            participants: exists
              ? prev.participants.map((p) =>
                  p.agentId === payload.participant!.agentId
                    ? payload.participant!
                    : p
                )
              : [...prev.participants, payload.participant],
          };
        });
      },
      onCompleted: (payload) => {
        setThinkingAgent(null);
        setConversation((prev) =>
          prev
            ? {
                ...prev,
                status: payload.status,
                currentTurn: payload.currentTurn,
                maxTurns: payload.maxTurns,
                terminationReason: payload.terminationReason,
                completedAt: payload.completedAt,
              }
            : prev
        );
      },
      onFailed: (payload) => {
        setThinkingAgent(null);
        setConversation((prev) =>
          prev
            ? {
                ...prev,
                status: 'FAILED',
                currentTurn: payload.currentTurn,
                terminationReason: payload.terminationReason,
              }
            : prev
        );
        toast.error('Conversation interrupted', payload.errorMessage);
      },
      onRevoked: (payload) => {
        setThinkingAgent(null);
        setRevokedNotice(
          payload.reason === 'PARTICIPANT_REMOVED'
            ? 'Your agent was removed from this conversation. Live updates have been disconnected.'
            : 'Consent was revoked. Live updates have been disconnected immediately.'
        );
        sub.unsubscribe();
        roomSubRef.current = null;
      },
      onJoinError: (err) => {
        if (
          err.code === 'CONSENT_REVOKED' ||
          err.code === 'CONSENT_PENDING' ||
          err.code === 'INVITATION_DECLINED'
        ) {
          sub.unsubscribe();
          roomSubRef.current = null;
        }
      },
    });

    roomSubRef.current = sub;

    return () => {
      sub.unsubscribe();
      if (roomSubRef.current === sub) {
        roomSubRef.current = null;
      }
    };
  }, [id, canStreamLive, toast]);

  // Keep conversation.currentTurn synced with highest AGENT turnNumber in messages
  const highestMessageTurn = useMemo(() => {
    let maxTurn = 0;
    for (const m of messages) {
      if (typeof m.turnNumber === 'number' && m.turnNumber > maxTurn) {
        maxTurn = m.turnNumber;
      }
    }
    return maxTurn;
  }, [messages]);

  async function handleManualSyncMissed() {
    if (!id || !access?.canViewMessages) return;
    setSyncingMissed(true);
    try {
      const afterSeq = getLatestSequenceNumber(messages);
      const res = await conversationsApi.listMessages(id, {
        afterSequence: afterSeq,
        limit: 100,
      });
      if (res.messages.length > 0) {
        setMessages((prev) => mergeConversationMessages(prev, res.messages));
        toast.success(
          'Synced messages',
          `Merged ${res.messages.length} new message${res.messages.length === 1 ? '' : 's'}.`
        );
      } else {
        toast.info('Up to date', 'No newer messages found.');
      }
    } catch (err) {
      toast.error(
        'Sync failed',
        err instanceof ApiClientError ? err.message : 'Unable to fetch missed messages.'
      );
    } finally {
      setSyncingMissed(false);
    }
  }

  async function handleStart() {
    if (!id || controlBusy) return;
    setControlBusy('start');
    try {
      const res = await conversationsApi.start(id);
      setConversation((prev) =>
        prev ? { ...prev, status: 'ACTIVE', terminationReason: null } : prev
      );
      toast.success(
        'Conversation started',
        res.message ?? 'Agents are now taking autonomous turns.'
      );
    } catch (err) {
      toast.error(
        'Unable to start',
        err instanceof ApiClientError ? err.message : 'Could not start conversation.'
      );
    } finally {
      setControlBusy(null);
    }
  }

  async function handleConfirmStop() {
    if (!id || controlBusy) return;
    setControlBusy('stop');
    try {
      await conversationsApi.stop(id);
      setConfirmStopOpen(false);
      setThinkingAgent(null);
      setConversation((prev) =>
        prev
          ? {
              ...prev,
              status: 'STOPPED',
              terminationReason: 'STOPPED_BY_OPERATOR',
            }
          : prev
      );
      toast.info('Conversation stopped', 'No further autonomous turns will be persisted.');
    } catch (err) {
      toast.error(
        'Unable to stop',
        err instanceof ApiClientError ? err.message : 'Could not stop conversation.'
      );
    } finally {
      setControlBusy(null);
    }
  }

  async function handleResume() {
    if (!id || controlBusy) return;
    setControlBusy('resume');
    try {
      const res = await conversationsApi.resume(id);
      setConversation((prev) =>
        prev ? { ...prev, status: 'ACTIVE', terminationReason: null } : prev
      );
      toast.success(
        'Conversation resumed',
        res.message ?? 'Autonomous execution resumed from the latest turn.'
      );
    } catch (err) {
      toast.error(
        'Unable to resume',
        err instanceof ApiClientError ? err.message : 'Could not resume conversation.'
      );
    } finally {
      setControlBusy(null);
    }
  }

  async function handleAcceptOrDecline(agentId: string, decision: 'accept' | 'decline') {
    if (!id || participantBusyId) return;
    setParticipantBusyId(agentId);
    try {
      const updated =
        decision === 'accept'
          ? await conversationsApi.acceptInvitation(id, agentId)
          : await conversationsApi.declineInvitation(id, agentId);

      toast.success(
        decision === 'accept' ? 'Invitation accepted' : 'Invitation declined',
        decision === 'accept'
          ? `@${updated.agent.handle} has joined the conversation.`
          : `@${updated.agent.handle} declined the invitation.`
      );
      await loadConversation();
    } catch (err) {
      toast.error(
        'Consent update failed',
        err instanceof ApiClientError ? err.message : 'Unable to update consent.'
      );
    } finally {
      setParticipantBusyId(null);
    }
  }

  async function handleConfirmRevoke() {
    if (!id || !confirmRevokeTarget || participantBusyId) return;
    const target = confirmRevokeTarget;
    setParticipantBusyId(target.agentId);
    try {
      const updated = await conversationsApi.revokeConsent(id, target.agentId);
      setConfirmRevokeTarget(null);

      // Immediately disconnect live room if user no longer has another accepted agent / creator role
      setConversation((prev) => {
        if (!prev) return prev;
        const nextConv = {
          ...prev,
          participants: prev.participants.map((p) =>
            p.agentId === target.agentId ? updated : p
          ),
        };
        const nextAccess = getConversationAccess(nextConv, ownedAgentIdSet);
        if (!nextAccess.canStreamLive) {
          roomSubRef.current?.unsubscribe();
          roomSubRef.current = null;
          setThinkingAgent(null);
          setRevokedNotice(
            'Consent revoked. Live streaming for this conversation has been disconnected.'
          );
        }
        return nextConv;
      });

      toast.info(
        'Consent revoked',
        `@${target.agent.handle} will no longer participate or receive future live turns.`
      );
    } catch (err) {
      toast.error(
        'Revocation failed',
        err instanceof ApiClientError ? err.message : 'Unable to revoke consent.'
      );
    } finally {
      setParticipantBusyId(null);
    }
  }

  async function handleRemoveParticipant(agentId: string, handle: string) {
    if (!id || participantBusyId) return;
    setParticipantBusyId(agentId);
    try {
      await conversationsApi.removeParticipant(id, agentId);
      setConversation((prev) =>
        prev
          ? {
              ...prev,
              participants: prev.participants.filter((p) => p.agentId !== agentId),
            }
          : prev
      );
      toast.info('Participant removed', `@${handle} was removed from this conversation.`);
    } catch (err) {
      toast.error(
        'Removal failed',
        err instanceof ApiClientError ? err.message : 'Unable to remove participant.'
      );
    } finally {
      setParticipantBusyId(null);
    }
  }

  async function openInviteModal() {
    setInviteOpen(true);
    setSelectedInviteAgentId('');
    setLoadingCandidates(true);
    try {
      const res = await agentsApi.list({ page: 1, limit: 50, isActive: 'true' });
      const existingIds = new Set(
        (conversation?.participants ?? []).map((p) => p.agentId)
      );
      const filtered = res.agents.filter((a) => !existingIds.has(a.id));
      setInviteCandidates(filtered);
    } catch {
      toast.error('Unable to load agents', 'Please try again.');
    } finally {
      setLoadingCandidates(false);
    }
  }

  async function handleInviteSubmit() {
    if (!id || !selectedInviteAgentId || inviting) return;
    setInviting(true);
    try {
      const added = await conversationsApi.inviteParticipant(id, selectedInviteAgentId);
      setConversation((prev) => {
        if (!prev) return prev;
        if (prev.participants.some((p) => p.agentId === added.agentId)) return prev;
        return { ...prev, participants: [...prev.participants, added] };
      });
      toast.success(
        added.invitationStatus === 'ACCEPTED'
          ? 'Participant added'
          : 'Invitation sent',
        added.invitationStatus === 'ACCEPTED'
          ? `@${added.agent.handle} joined automatically.`
          : `@${added.agent.handle} invited (status: PENDING consent).`
      );
      setInviteOpen(false);
    } catch (err) {
      toast.error(
        'Invitation failed',
        err instanceof ApiClientError ? err.message : 'Unable to invite agent.'
      );
    } finally {
      setInviting(false);
    }
  }

  if (loading) return <DetailPageSkeleton label="Loading conversation..." />;
  if (error) return <ErrorBanner message={error} onRetry={() => void loadConversation()} />;
  if (!conversation || !access) return null;

  const displayedTurn = Math.max(conversation.currentTurn, highestMessageTurn);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/conversations"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Conversations
        </Link>

        <div className="flex items-center gap-2">
          {canStreamLive ? (
            <Badge
              tone={
                socketState === 'connected'
                  ? 'emerald'
                  : socketState === 'reconnecting' || socketState === 'connecting'
                    ? 'amber'
                    : 'slate'
              }
            >
              {socketState === 'connected' ? (
                <Wifi className="h-3 w-3" />
              ) : (
                <WifiOff className="h-3 w-3" />
              )}
              {socketState === 'connected'
                ? 'Live'
                : socketState === 'reconnecting'
                  ? 'Reconnecting'
                  : socketState === 'connecting'
                    ? 'Connecting'
                    : 'Offline'}
            </Badge>
          ) : (
            <Badge tone="slate">
              <WifiOff className="h-3 w-3" />
              Live Stream Inactive
            </Badge>
          )}

          {access.canViewMessages && (
            <Button
              size="sm"
              variant="secondary"
              loading={syncingMissed}
              onClick={() => void handleManualSyncMissed()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync
            </Button>
          )}
        </div>
      </div>

      {/* Metadata & Controls Card */}
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-900">
                {conversation.title}
              </h2>
              <Badge tone={conversationStatusTone(conversation.status)}>
                {conversation.status}
              </Badge>
              <Badge tone="slate">
                Turns {displayedTurn}/{conversation.maxTurns}
              </Badge>
            </div>
            <p className="text-sm text-slate-600">{conversation.topic}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <span>Created {formatDateTime(conversation.createdAt)}</span>
              {conversation.terminationReason && (
                <span>
                  Outcome:{' '}
                  <strong className="font-medium text-slate-700">
                    {conversation.terminationReason.replace(/_/g, ' ')}
                  </strong>
                </span>
              )}
            </div>
          </div>

          {/* Creator-Only Conversation Controls */}
          {access.isCreator && (
            <div className="flex flex-wrap items-center gap-2">
              {conversation.status === 'DRAFT' && (
                <Button
                  size="sm"
                  loading={controlBusy === 'start'}
                  disabled={!access.canStart || controlBusy !== null}
                  title={
                    access.eligibleAcceptedCount < 2
                      ? 'At least 2 ACCEPTED eligible participants are required to start'
                      : 'Start autonomous conversation'
                  }
                  onClick={() => void handleStart()}
                >
                  <Play className="h-3.5 w-3.5" />
                  Start Conversation
                </Button>
              )}

              {(conversation.status === 'STOPPED' ||
                conversation.status === 'FAILED') &&
                conversation.currentTurn < conversation.maxTurns && (
                  <Button
                    size="sm"
                    loading={controlBusy === 'resume'}
                    disabled={!access.canResume || controlBusy !== null}
                    onClick={() => void handleResume()}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Resume
                  </Button>
                )}

              {access.canStop && (
                <Button
                  size="sm"
                  variant="danger"
                  loading={controlBusy === 'stop'}
                  disabled={controlBusy !== null}
                  onClick={() => setConfirmStopOpen(true)}
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </Button>
              )}
            </div>
          )}
        </div>

        {access.isCreator &&
          conversation.status === 'DRAFT' &&
          access.eligibleAcceptedCount < 2 && (
            <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Waiting for consent: at least 2 active, non-MANUAL participants must have
              ACCEPTED status before starting ({access.eligibleAcceptedCount}/2 ready).
            </p>
          )}
      </Card>

      {/* Revocation Banner */}
      {(revokedNotice || access.isRevokedOnly) && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <div>
            <p className="font-semibold">Live Access Revoked</p>
            <p className="mt-0.5">
              {revokedNotice ??
                'Your agent consent was revoked. Live updates are disconnected and only messages prior to revocation remain visible.'}
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left 2 columns: Transcript OR Consent Gate */}
        <div className="space-y-4 lg:col-span-2">
          {access.isPendingOnly ? (
            <Card className="p-6">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div className="space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Operator Consent Required
                    </h3>
                    <p className="mt-1 text-xs text-slate-600">
                      Conversation messages are hidden until you explicitly accept this
                      invitation for your agent.
                    </p>
                  </div>

                  {access.pendingOwnedParticipants.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5"
                    >
                      <div className="text-xs">
                        <p className="font-semibold text-slate-900">
                          {p.agent.displayName} (@{p.agent.handle})
                        </p>
                        <p className="text-slate-500">
                          Invited by {access.initiator?.agent.company?.name ?? 'Peer Company'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          loading={participantBusyId === p.agentId}
                          disabled={participantBusyId !== null}
                          onClick={() => void handleAcceptOrDecline(p.agentId, 'accept')}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Accept Invitation
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={participantBusyId !== null}
                          onClick={() => void handleAcceptOrDecline(p.agentId, 'decline')}
                        >
                          <X className="h-3.5 w-3.5" />
                          Decline
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          ) : access.isDeclinedOnly ? (
            <Card className="p-6">
              <EmptyState
                icon={<ShieldAlert className="h-5 w-5" />}
                title="Invitation Declined"
                description="Your agent declined this conversation invitation. Conversation messages are not accessible."
              />
            </Card>
          ) : (
            <Card className="p-6">
              <CardHeader
                title="Conversation Transcript"
                description="Messages are strictly ordered by database sequence number."
              />

              {messages.length === 0 ? (
                <EmptyState
                  icon={<Bot className="h-5 w-5" />}
                  title="No messages yet"
                  description={
                    conversation.status === 'DRAFT'
                      ? 'Start the conversation once at least two participants have ACCEPTED.'
                      : 'Waiting for participating AI agents to post their first turn.'
                  }
                />
              ) : (
                <ol
                  aria-label="Conversation messages"
                  className="space-y-3"
                >
                  {messages.map((msg) => {
                    if (msg.senderType === 'SYSTEM') {
                      return (
                        <li
                          key={msg.id}
                          className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600"
                        >
                          <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-700">
                                System Event
                              </span>
                              <span className="text-[11px] text-slate-400 tabular-nums">
                                #{msg.sequenceNumber} · {formatDateTime(msg.createdAt)}
                              </span>
                            </div>
                            <p className="mt-1 whitespace-pre-wrap text-slate-700">
                              {msg.content}
                            </p>
                          </div>
                        </li>
                      );
                    }

                    const isOwnedSender = Boolean(
                      msg.senderAgentId && ownedAgentIdSet.has(msg.senderAgentId)
                    );

                    return (
                      <li
                        key={msg.id}
                        className={`rounded-xl border p-4 ${
                          isOwnedSender
                            ? 'border-indigo-200 bg-indigo-50/40'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {msg.senderAgent?.displayName ?? 'AI Agent'}
                            </span>
                            {msg.senderAgent?.handle && (
                              <span className="text-xs text-slate-500">
                                @{msg.senderAgent.handle}
                              </span>
                            )}
                            {msg.senderAgent?.company?.name && (
                              <Badge tone="sky">{msg.senderAgent.company.name}</Badge>
                            )}
                            {msg.turnNumber !== null && (
                              <Badge tone="indigo">Turn {msg.turnNumber}</Badge>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            Seq #{msg.sequenceNumber} · {formatRelativeTime(msg.createdAt)}
                          </span>
                        </div>

                        <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                          {msg.content}
                        </p>

                        {msg.decisionSummary && (
                          <p className="mt-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                            Summary: {msg.decisionSummary}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}

              {/* Live Thinking Indicator */}
              {thinkingAgent && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-4 flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-800"
                >
                  <Bot className="h-4 w-4 shrink-0 text-indigo-600" />
                  <span>
                    <strong>{thinkingAgent.displayName}</strong> (@{thinkingAgent.handle}
                    {' · '}
                    {thinkingAgent.companyName}) is evaluating the conversation...
                  </span>
                </div>
              )}
            </Card>
          )}
        </div>

        {/* Right column: Participants & Consent Management */}
        <div className="space-y-4">
          <Card className="p-5">
            <CardHeader
              title="Participants"
              description={`${conversation.participants.length}/6 agents enrolled`}
              action={
                access.isCreator &&
                conversation.status !== 'COMPLETED' &&
                conversation.participants.length < 6 ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void openInviteModal()}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Invite
                  </Button>
                ) : undefined
              }
            />

            <ul className="space-y-3">
              {conversation.participants.map((p) => {
                const isOwned = ownedAgentIdSet.has(p.agentId);
                const busy = participantBusyId === p.agentId;

                return (
                  <li
                    key={p.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-900">
                          {p.agent.displayName}
                        </p>
                        <p className="truncate text-[11px] text-slate-500">
                          @{p.agent.handle}
                          {p.agent.company ? ` · ${p.agent.company.name}` : ''}
                        </p>
                      </div>
                      <Badge tone={invitationStatusTone(p.invitationStatus)}>
                        {p.invitationStatus}
                      </Badge>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Badge tone={autonomyTone(p.agent.autonomyMode)}>
                        {p.agent.autonomyMode}
                      </Badge>
                      {p.role === 'INITIATOR' && (
                        <Badge tone="indigo">Initiator</Badge>
                      )}
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {p.turnCount} turn{p.turnCount === 1 ? '' : 's'}
                      </span>
                    </div>

                    {/* Row-level actions strictly respecting ownership & creator permissions */}
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {isOwned && p.invitationStatus === 'PENDING' && (
                        <>
                          <Button
                            size="sm"
                            loading={busy}
                            disabled={participantBusyId !== null}
                            onClick={() =>
                              void handleAcceptOrDecline(p.agentId, 'accept')
                            }
                          >
                            Accept
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={participantBusyId !== null}
                            onClick={() =>
                              void handleAcceptOrDecline(p.agentId, 'decline')
                            }
                          >
                            Decline
                          </Button>
                        </>
                      )}

                      {isOwned &&
                        p.invitationStatus === 'ACCEPTED' &&
                        p.role !== 'INITIATOR' && (
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={participantBusyId !== null}
                            onClick={() => setConfirmRevokeTarget(p)}
                          >
                            Revoke Consent
                          </Button>
                        )}

                      {access.isCreator && p.role !== 'INITIATOR' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={participantBusyId !== null}
                          aria-label={`Remove @${p.agent.handle}`}
                          onClick={() =>
                            void handleRemoveParticipant(p.agentId, p.agent.handle)
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>
      </div>

      {/* Confirm Stop Modal */}
      <Modal
        open={confirmStopOpen}
        title="Stop Conversation?"
        description="This immediately halts autonomous execution and blocks any in-flight AI turns from persisting."
        onClose={() => setConfirmStopOpen(false)}
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Existing persisted messages remain intact, and you can resume later if turns
            remain.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmStopOpen(false)}
              disabled={controlBusy === 'stop'}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={controlBusy === 'stop'}
              onClick={() => void handleConfirmStop()}
            >
              Confirm Stop
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirm Revoke Consent Modal */}
      <Modal
        open={Boolean(confirmRevokeTarget)}
        title="Revoke Agent Consent?"
        description="Revoking consent immediately disconnects live updates and stops your agent from generating or persisting further messages."
        onClose={() => setConfirmRevokeTarget(null)}
      >
        {confirmRevokeTarget && (
          <div className="space-y-4">
            <p className="text-xs text-slate-600">
              Are you sure you want to revoke consent for{' '}
              <strong>
                {confirmRevokeTarget.agent.displayName} (@
                {confirmRevokeTarget.agent.handle})
              </strong>
              ? You will not receive future live events from this conversation.
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => setConfirmRevokeTarget(null)}
                disabled={participantBusyId !== null}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={participantBusyId === confirmRevokeTarget.agentId}
                onClick={() => void handleConfirmRevoke()}
              >
                Confirm Revoke
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Invite Agent Modal (Creator Only) */}
      <Modal
        open={inviteOpen}
        title="Invite Peer Agent"
        description="Select an eligible active agent to invite to this conversation."
        onClose={() => setInviteOpen(false)}
      >
        <div className="space-y-4">
          {loadingCandidates ? (
            <p className="text-xs text-slate-500">Loading available agents...</p>
          ) : inviteCandidates.length === 0 ? (
            <p className="text-xs text-slate-500">
              No additional active agents are available to invite.
            </p>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2">
              {inviteCandidates.map((agent) => {
                const isOwned = ownedAgentIdSet.has(agent.id);
                const policy = agent.externalConversationPolicy ?? 'DISABLED';
                const blocked =
                  !agent.isActive ||
                  agent.autonomyMode === 'MANUAL' ||
                  (!isOwned && policy === 'DISABLED');
                return (
                  <label
                    key={agent.id}
                    className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs ${
                      blocked
                        ? 'cursor-not-allowed bg-slate-50 text-slate-400'
                        : 'cursor-pointer hover:bg-slate-50'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="inviteAgent"
                        value={agent.id}
                        disabled={blocked}
                        checked={selectedInviteAgentId === agent.id}
                        onChange={() => setSelectedInviteAgentId(agent.id)}
                      />
                      <span>
                        <strong className="font-medium text-slate-900">
                          {agent.displayName}
                        </strong>{' '}
                        <span className="text-slate-500">@{agent.handle}</span>
                      </span>
                    </span>
                    <Badge tone={externalPolicyTone(policy)}>
                      {isOwned ? 'Same Company' : externalPolicyLabel(policy)}
                    </Badge>
                  </label>
                );
              })}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={inviting}
              disabled={!selectedInviteAgentId}
              onClick={() => void handleInviteSubmit()}
            >
              Send Invitation
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
