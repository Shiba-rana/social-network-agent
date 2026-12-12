const FORBIDDEN_KEYS = new Set([
  'systemPrompt',
  'profileEmbedding',
  'ownerId',
  'activeRunId',
  'leaseOwner',
  'leaseExpiresAt',
  'passwordHash',
  'apiKey',
  'chainOfThought',
  'hiddenReasoning',
  'stack',
]);

/**
 * Recursively strips any internal or sensitive keys from outbound realtime payloads
 * as a defense-in-depth guardrail before Socket.IO broadcast.
 *
 * @param {unknown} value
 * @returns {any}
 */
export function sanitizeRealtimePayload(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRealtimePayload(item));
  }
  if (typeof value !== 'object') {
    return value;
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue;
    }
    out[key] = sanitizeRealtimePayload(val);
  }
  return out;
}

/**
 * Decoupled realtime event emitter interface.
 * Keeps conversations.service.js and conversation-manager.service.js completely
 * independent of Socket.IO while allowing attachSocketServer() to bind live delivery.
 */
export function createRealtimeEmitter() {
  let sink = null;

  return {
    /**
     * Attaches a transport sink (e.g., Socket.IO server adapter).
     * @param {{
     *   emitToConversation: (conversationId: string, event: string, payload: Record<string, any>) => void,
     *   emitToUsers?: (userIds: string[], event: string, payload: Record<string, any>) => void,
     *   evictUserFromConversation?: (conversationId: string, userId: string, reason?: string) => Promise<number>,
     * } | null} nextSink
     */
    attachSink(nextSink) {
      sink = nextSink;
    },

    hasSink() {
      return sink !== null;
    },

    /**
     * Emits a sanitized conversation lifecycle event to the authorized conversation room.
     */
    emitConversationEvent(conversationId, event, payload) {
      if (!sink || !conversationId || !event) return;
      const safePayload = sanitizeRealtimePayload({
        ...payload,
        conversationId,
      });
      sink.emitToConversation(conversationId, event, safePayload);
    },

    /**
     * Emits a sanitized event to specific authorized user rooms (e.g. conversation:created).
     */
    emitToUsers(userIds, event, payload) {
      if (!sink?.emitToUsers || !Array.isArray(userIds) || userIds.length === 0) return;
      const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
      if (uniqueIds.length === 0) return;
      const safePayload = sanitizeRealtimePayload(payload);
      sink.emitToUsers(uniqueIds, event, safePayload);
    },

    /**
     * Immediately evicts a user's sockets from a conversation room (e.g., after consent revocation).
     */
    async evictUserFromConversation(conversationId, userId, reason = 'CONSENT_REVOKED') {
      if (!sink?.evictUserFromConversation || !conversationId || !userId) {
        return 0;
      }
      return sink.evictUserFromConversation(conversationId, userId, reason);
    },

    /**
     * Immediately disconnects all active sockets belonging to a user whose session was revoked.
     */
    async disconnectUserSockets(userId, reason = 'SESSION_REVOKED') {
      if (!sink?.disconnectUserSockets || !userId) {
        return 0;
      }
      return sink.disconnectUserSockets(userId, reason);
    },
  };
}
