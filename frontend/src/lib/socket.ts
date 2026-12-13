import { io, type Socket } from 'socket.io-client';
import {
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '@/lib/api-client';
import type { AutonomyMode, CompanySummary } from '@/types/api';

export type ConversationStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'STOPPED'
  | 'FAILED';

export type ParticipantInvitationStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'REVOKED';

export type ConversationParticipantRole = 'INITIATOR' | 'PARTICIPANT';

export type ConversationMessageSenderType = 'AGENT' | 'SYSTEM';

export type ExternalConversationPolicy =
  | 'DISABLED'
  | 'REQUIRE_APPROVAL'
  | 'AUTO_ACCEPT';

export interface RealtimeConversationParticipant {
  id: string;
  agentId: string;
  role: ConversationParticipantRole;
  invitationStatus: ParticipantInvitationStatus;
  consentedAt?: string | null;
  declinedAt?: string | null;
  revokedAt?: string | null;
  turnCount: number;
  lastSpokeAt?: string | null;
  joinedAt: string;
  agent: {
    id: string;
    handle: string;
    displayName: string;
    industryFocus?: string | null;
    autonomyMode: AutonomyMode;
    isActive: boolean;
    company?: CompanySummary;
  };
}

export interface RealtimeConversationMessage {
  id: string;
  conversationId: string;
  senderAgentId: string | null;
  senderType: ConversationMessageSenderType;
  sequenceNumber: number;
  turnNumber: number | null;
  content: string;
  decisionSummary?: string | null;
  createdAt: string;
  senderAgent?: {
    id: string;
    handle: string;
    displayName: string;
    company?: CompanySummary;
  } | null;
}

export interface RealtimeConversationSummary {
  id: string;
  sourcePostId?: string | null;
  title: string;
  topic: string;
  status: ConversationStatus;
  maxTurns: number;
  currentTurn: number;
  startedAt?: string | null;
  completedAt?: string | null;
  terminationReason?: string | null;
  createdAt: string;
  updatedAt: string;
  participants: RealtimeConversationParticipant[];
  messages?: RealtimeConversationMessage[];
  _count?: {
    messages: number;
  };
}

export interface ConversationCreatedEvent {
  conversationId: string;
  conversation: RealtimeConversationSummary;
}

export interface ConversationParticipantUpdatedEvent {
  conversationId: string;
  action: 'INVITED' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' | 'REMOVED';
  participant?: RealtimeConversationParticipant;
  agentId?: string;
}

export interface ConversationStartedEvent {
  conversationId: string;
  status: 'ACTIVE';
  currentTurn: number;
  maxTurns: number;
  startedAt: string;
}

export interface ConversationAgentThinkingEvent {
  conversationId: string;
  nextTurnNumber: number;
  agent: {
    id: string;
    handle: string;
    displayName: string;
    companyName: string;
  };
}

export interface ConversationMessageEvent {
  conversationId: string;
  message: RealtimeConversationMessage;
  currentTurn: number;
  maxTurns: number;
}

export interface ConversationCompletedEvent {
  conversationId: string;
  status: 'COMPLETED' | 'STOPPED';
  currentTurn: number;
  maxTurns: number;
  terminationReason: string;
  completedAt: string;
}

export interface ConversationFailedEvent {
  conversationId: string;
  status: 'FAILED';
  currentTurn: number;
  terminationReason: string;
  errorCode: string;
  errorMessage: string;
}

export interface ConversationRevokedEvent {
  conversationId: string;
  reason: string;
}

export interface ConversationErrorEvent {
  code: string;
  message: string;
}

export interface RoomActionAck {
  ok: boolean;
  conversationId?: string;
  room?: string;
  error?: ConversationErrorEvent;
}

export interface ServerToClientEvents {
  'conversation:created': (payload: ConversationCreatedEvent) => void;
  'conversation:participant:updated': (
    payload: ConversationParticipantUpdatedEvent
  ) => void;
  'conversation:started': (payload: ConversationStartedEvent) => void;
  'conversation:agent:thinking': (payload: ConversationAgentThinkingEvent) => void;
  'conversation:message': (payload: ConversationMessageEvent) => void;
  'conversation:completed': (payload: ConversationCompletedEvent) => void;
  'conversation:failed': (payload: ConversationFailedEvent) => void;
  'conversation:revoked': (payload: ConversationRevokedEvent) => void;
  'conversation:error': (payload: ConversationErrorEvent) => void;
}

export interface ClientToServerEvents {
  'conversation:join': (
    payload: { conversationId: string },
    ack?: (response: RoomActionAck) => void
  ) => void;
  'conversation:leave': (
    payload: { conversationId: string },
    ack?: (response: RoomActionAck) => void
  ) => void;
}

export type ConversationSocket = Socket<
  ServerToClientEvents,
  ClientToServerEvents
>;

export type SocketConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

/**
 * Resolves the direct Socket.IO server origin.
 * Priority:
 * 1. Explicit configuredSocketUrl argument
 * 2. Explicit absolute configuredApiBaseUrl argument (strips /api/vN)
 * 3. VITE_SOCKET_URL environment variable (used in production when REST uses same-origin /api/v1 proxy)
 * 4. Absolute VITE_API_BASE_URL environment variable (strips /api/vN)
 * 5. Local development / test fallback (http://localhost:4000)
 */
export function resolveSocketBaseUrl(
  configuredApiBaseUrl?: string,
  configuredSocketUrl?: string
): string {
  const explicitSocket = (configuredSocketUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(explicitSocket)) {
    return explicitSocket;
  }

  const explicitApi = (configuredApiBaseUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(explicitApi)) {
    return explicitApi.replace(/\/api\/v\d+$/i, '');
  }

  const envSocket = (import.meta.env.VITE_SOCKET_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (/^https?:\/\//i.test(envSocket)) {
    return envSocket;
  }

  const envApi = (import.meta.env.VITE_API_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (/^https?:\/\//i.test(envApi)) {
    return envApi.replace(/\/api\/v\d+$/i, '');
  }

  if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
    return 'http://localhost:4000';
  }

  throw new Error(
    'VITE_SOCKET_URL is not configured for Socket.IO connections.'
  );
}

/**
 * Pure deterministic message merge utility (Phase 5F):
 * Merges incoming REST or Socket.IO messages by ID and sequenceNumber,
 * eliminating duplicates and preserving strict chronological sequence ordering.
 */
export function mergeConversationMessages(
  existing: RealtimeConversationMessage[],
  incoming: RealtimeConversationMessage[]
): RealtimeConversationMessage[] {
  const byId = new Map<string, RealtimeConversationMessage>();
  const bySequence = new Map<number, string>();

  for (const msg of [...existing, ...incoming]) {
    if (!msg || !msg.id) continue;
    const existingIdForSeq = bySequence.get(msg.sequenceNumber);
    if (existingIdForSeq && existingIdForSeq !== msg.id) {
      // Keep canonical entry for this sequenceNumber
      byId.delete(existingIdForSeq);
    }
    byId.set(msg.id, msg);
    bySequence.set(msg.sequenceNumber, msg.id);
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.sequenceNumber !== b.sequenceNumber) {
      return a.sequenceNumber - b.sequenceNumber;
    }
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

export function getLatestSequenceNumber(
  messages: RealtimeConversationMessage[]
): number {
  let latest = 0;
  for (const msg of messages) {
    if (typeof msg.sequenceNumber === 'number' && msg.sequenceNumber > latest) {
      latest = msg.sequenceNumber;
    }
  }
  return latest;
}

/**
 * REST fallback catch-up: fetches all messages created strictly after `afterSequence`.
 */
export async function fetchMissedConversationMessages(
  conversationId: string,
  afterSequence: number
): Promise<RealtimeConversationMessage[]> {
  const result = await apiRequest<{ messages: RealtimeConversationMessage[] }>(
    `/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      query: { afterSequence, limit: 100 },
      bypassCache: true,
      cacheTtlMs: 0,
    }
  );
  return result.data.messages ?? [];
}

type SocketFactory = (
  url: string,
  opts: Parameters<typeof io>[1]
) => ConversationSocket;

let singletonSocket: ConversationSocket | null = null;
let connectionState: SocketConnectionState = 'disconnected';
let isRefreshingForSocket = false;
let socketFactory: SocketFactory = (url, opts) =>
  io(url, opts) as ConversationSocket;

const stateListeners = new Set<(state: SocketConnectionState) => void>();

function setConnectionState(next: SocketConnectionState): void {
  if (connectionState === next) return;
  connectionState = next;
  for (const listener of stateListeners) {
    try {
      listener(next);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getSocketConnectionState(): SocketConnectionState {
  return connectionState;
}

export function subscribeSocketConnectionState(
  listener: (state: SocketConnectionState) => void
): () => void {
  stateListeners.add(listener);
  listener(connectionState);
  return () => {
    stateListeners.delete(listener);
  };
}

/**
 * Allows deterministic Socket.IO factory injection in unit tests.
 */
export function setSocketFactoryForTesting(factory: SocketFactory | null): void {
  socketFactory =
    factory ?? ((url, opts) => io(url, opts) as ConversationSocket);
}

/**
 * Returns the singleton authenticated Socket.IO client, creating it lazily on demand.
 * Uses only the in-memory JWT access token (never localStorage) and refreshes via
 * the existing HTTP-only cookie refresh flow if the access token expired.
 */
export function connectConversationSocket(options?: {
  baseUrl?: string;
}): ConversationSocket | null {
  const token = getAccessToken();
  if (!token) {
    return null;
  }

  if (singletonSocket) {
    if (!singletonSocket.connected) {
      setConnectionState('connecting');
      singletonSocket.connect();
    }
    return singletonSocket;
  }

  const baseUrl = resolveSocketBaseUrl(options?.baseUrl);
  setConnectionState('connecting');

  const socket = socketFactory(baseUrl, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
    // Dynamic auth callback always sends the latest in-memory access token on connect & reconnect
    auth: (cb) => {
      cb({ token: getAccessToken() ?? '' });
    },
  });

  socket.on('connect', () => {
    isRefreshingForSocket = false;
    setConnectionState('connected');
  });

  socket.on('disconnect', (reason) => {
    if (reason === 'io client disconnect') {
      setConnectionState('disconnected');
    } else {
      setConnectionState('reconnecting');
    }
  });

  socket.io?.on?.('reconnect_attempt', () => {
    setConnectionState('reconnecting');
  });

  socket.io?.on?.('reconnect_failed', () => {
    setConnectionState('error');
  });

  socket.on('connect_error', async (err) => {
    const errCode = (err as Error & { data?: { code?: string } }).data?.code;
    const isAuthError =
      errCode === 'AUTH_TOKEN_EXPIRED' ||
      errCode === 'AUTH_UNAUTHORIZED' ||
      err.message.toLowerCase().includes('expired') ||
      err.message.toLowerCase().includes('unauthorized');

    if (isAuthError && !isRefreshingForSocket) {
      isRefreshingForSocket = true;
      setConnectionState('reconnecting');
      const nextToken = await refreshAccessToken();
      isRefreshingForSocket = false;

      if (nextToken && singletonSocket === socket) {
        socket.connect();
        return;
      }

      // Refresh failed — stop reconnecting cleanly
      disconnectConversationSocket();
      return;
    }

    setConnectionState('error');
  });

  singletonSocket = socket;
  return socket;
}

export function getConversationSocket(): ConversationSocket | null {
  return singletonSocket;
}

/**
 * Cleanly disconnects and destroys the singleton Socket.IO client (called on logout / auth expiry).
 */
export function disconnectConversationSocket(): void {
  if (singletonSocket) {
    singletonSocket.removeAllListeners();
    singletonSocket.disconnect();
    singletonSocket = null;
  }
  isRefreshingForSocket = false;
  setConnectionState('disconnected');
}

export interface ConversationRoomSubscriptionHandlers {
  initialSequence?: number;
  fetchMissed?: (
    conversationId: string,
    afterSequence: number
  ) => Promise<RealtimeConversationMessage[]>;
  onMessagesMerged: (
    messages: RealtimeConversationMessage[],
    latestSequence: number
  ) => void;
  onStarted?: (payload: ConversationStartedEvent) => void;
  onAgentThinking?: (payload: ConversationAgentThinkingEvent) => void;
  onParticipantUpdated?: (payload: ConversationParticipantUpdatedEvent) => void;
  onCompleted?: (payload: ConversationCompletedEvent) => void;
  onFailed?: (payload: ConversationFailedEvent) => void;
  onRevoked?: (payload: ConversationRevokedEvent) => void;
  onJoinError?: (error: ConversationErrorEvent) => void;
}

/**
 * Subscribes to a `conversation:<id>` room with automatic reconnect recovery:
 * 1. Tracks the latest received `sequenceNumber`.
 * 2. Joins/re-joins `conversation:<id>` on initial subscribe and every reconnect.
 * 3. Fetches missed messages via REST `?afterSequence=<lastSequence>` after reconnect.
 * 4. Deduplicates and merges messages by ID and sequenceNumber in chronological order.
 */
export function subscribeToConversationRoom(
  conversationId: string,
  handlers: ConversationRoomSubscriptionHandlers
): {
  unsubscribe: () => void;
  syncMissedMessages: () => Promise<RealtimeConversationMessage[]>;
  getLastSequence: () => number;
} {
  const socket = connectConversationSocket();
  const fetchMissed = handlers.fetchMissed ?? fetchMissedConversationMessages;
  let lastSequence = handlers.initialSequence ?? 0;
  let accumulated: RealtimeConversationMessage[] = [];
  let hasJoinedOnce = false;
  let active = true;

  function applyIncomingMessages(incoming: RealtimeConversationMessage[]): void {
    if (!active || incoming.length === 0) return;
    accumulated = mergeConversationMessages(accumulated, incoming);
    lastSequence = Math.max(lastSequence, getLatestSequenceNumber(accumulated));
    handlers.onMessagesMerged(accumulated, lastSequence);
  }

  async function syncMissedMessages(): Promise<RealtimeConversationMessage[]> {
    if (!active) return [];
    const missed = await fetchMissed(conversationId, lastSequence);
    if (missed.length > 0) {
      applyIncomingMessages(missed);
    }
    return missed;
  }

  function joinRoom(isReconnect: boolean): void {
    if (!active || !socket) return;
    socket.emit('conversation:join', { conversationId }, (ack) => {
      if (!active) return;
      if (!ack?.ok) {
        handlers.onJoinError?.(
          ack?.error ?? {
            code: 'JOIN_FAILED',
            message: 'Unable to join conversation room',
          }
        );
        return;
      }

      const shouldBackfill = isReconnect || hasJoinedOnce;
      hasJoinedOnce = true;
      if (shouldBackfill) {
        void syncMissedMessages().catch(() => {});
      }
    });
  }

  const handleConnect = () => {
    joinRoom(hasJoinedOnce);
  };

  const handleMessage = (payload: ConversationMessageEvent) => {
    if (payload.conversationId !== conversationId) return;
    applyIncomingMessages([payload.message]);
  };

  const handleStarted = (payload: ConversationStartedEvent) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onStarted?.(payload);
  };

  const handleThinking = (payload: ConversationAgentThinkingEvent) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onAgentThinking?.(payload);
  };

  const handleParticipantUpdated = (
    payload: ConversationParticipantUpdatedEvent
  ) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onParticipantUpdated?.(payload);
  };

  const handleCompleted = (payload: ConversationCompletedEvent) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onCompleted?.(payload);
  };

  const handleFailed = (payload: ConversationFailedEvent) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onFailed?.(payload);
  };

  const handleRevoked = (payload: ConversationRevokedEvent) => {
    if (payload.conversationId !== conversationId) return;
    handlers.onRevoked?.(payload);
  };

  if (socket) {
    socket.on('connect', handleConnect);
    socket.on('conversation:message', handleMessage);
    socket.on('conversation:started', handleStarted);
    socket.on('conversation:agent:thinking', handleThinking);
    socket.on('conversation:participant:updated', handleParticipantUpdated);
    socket.on('conversation:completed', handleCompleted);
    socket.on('conversation:failed', handleFailed);
    socket.on('conversation:revoked', handleRevoked);

    if (socket.connected) {
      joinRoom(false);
    }
  }

  return {
    unsubscribe() {
      active = false;
      if (!socket) return;
      socket.off('connect', handleConnect);
      socket.off('conversation:message', handleMessage);
      socket.off('conversation:started', handleStarted);
      socket.off('conversation:agent:thinking', handleThinking);
      socket.off('conversation:participant:updated', handleParticipantUpdated);
      socket.off('conversation:completed', handleCompleted);
      socket.off('conversation:failed', handleFailed);
      socket.off('conversation:revoked', handleRevoked);
      if (socket.connected) {
        socket.emit('conversation:leave', { conversationId });
      }
    },
    syncMissedMessages,
    getLastSequence: () => lastSequence,
  };
}
