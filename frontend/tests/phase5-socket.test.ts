import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api-client';
import {
  connectConversationSocket,
  disconnectConversationSocket,
  getConversationSocket,
  getLatestSequenceNumber,
  getSocketConnectionState,
  mergeConversationMessages,
  resolveSocketBaseUrl,
  setSocketFactoryForTesting,
  subscribeSocketConnectionState,
  subscribeToConversationRoom,
  type ConversationSocket,
  type RealtimeConversationMessage,
} from '@/lib/socket';

function createFakeSocket() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const ioListeners = new Map<string, Set<(...args: any[]) => void>>();
  const emitted: Array<{ event: string; payload: any; ack?: (...args: any[]) => void }> = [];

  const fake = {
    connected: false,
    connectCalls: 0,
    disconnectCalls: 0,
    emitted,
    io: {
      on(event: string, cb: (...args: any[]) => void) {
        if (!ioListeners.has(event)) ioListeners.set(event, new Set());
        ioListeners.get(event)!.add(cb);
      },
      trigger(event: string, ...args: any[]) {
        for (const cb of ioListeners.get(event) ?? []) cb(...args);
      },
    },
    on(event: string, cb: (...args: any[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
      return fake;
    },
    off(event: string, cb: (...args: any[]) => void) {
      listeners.get(event)?.delete(cb);
      return fake;
    },
    removeAllListeners() {
      listeners.clear();
      return fake;
    },
    emit(event: string, payload: any, ack?: (...args: any[]) => void) {
      emitted.push({ event, payload, ack });
      if (event === 'conversation:join' && typeof ack === 'function') {
        ack({
          ok: true,
          conversationId: payload.conversationId,
          room: `conversation:${payload.conversationId}`,
        });
      }
      return fake;
    },
    connect() {
      fake.connectCalls += 1;
      return fake;
    },
    disconnect() {
      fake.disconnectCalls += 1;
      fake.connected = false;
      return fake;
    },
    trigger(event: string, ...args: any[]) {
      if (event === 'connect') fake.connected = true;
      if (event === 'disconnect') fake.connected = false;
      for (const cb of [...(listeners.get(event) ?? [])]) {
        cb(...args);
      }
    },
  };

  return fake;
}

function makeMsg(
  id: string,
  sequenceNumber: number,
  content: string,
  turnNumber: number | null = sequenceNumber
): RealtimeConversationMessage {
  return {
    id,
    conversationId: 'cnv_diwali',
    senderAgentId: turnNumber === null ? null : 'agt_swiggy',
    senderType: turnNumber === null ? 'SYSTEM' : 'AGENT',
    sequenceNumber,
    turnNumber,
    content,
    decisionSummary: 'Summary',
    createdAt: new Date(1_700_000_000_000 + sequenceNumber * 1000).toISOString(),
  };
}

describe('Phase 5 — Frontend Socket.IO Client, Auth Refresh & REST Reconnect Recovery', () => {
  beforeEach(() => {
    disconnectConversationSocket();
    setSocketFactoryForTesting(null);
    setAccessToken(null);
  });

  afterEach(() => {
    disconnectConversationSocket();
    setSocketFactoryForTesting(null);
    setAccessToken(null);
    vi.restoreAllMocks();
  });

  it('resolves Socket.IO origin from VITE_API_BASE_URL without storing tokens in localStorage', () => {
    expect(resolveSocketBaseUrl('https://social-network-agent.onrender.com/api/v1')).toBe(
      'https://social-network-agent.onrender.com'
    );
    expect(resolveSocketBaseUrl('http://localhost:4000/api/v1/')).toBe(
      'http://localhost:4000'
    );

    const fake = createFakeSocket();
    const captured: {
      authFn?: (cb: (data: { token: string }) => void) => void;
    } = {};
    setSocketFactoryForTesting((_url, opts) => {
      captured.authFn = opts?.auth as typeof captured.authFn;
      return fake as unknown as ConversationSocket;
    });

    // Without access token, refuses to connect
    expect(connectConversationSocket()).toBeNull();

    setAccessToken('in_memory_jwt_v1');
    const sock1 = connectConversationSocket();
    const sock2 = connectConversationSocket();
    // Singleton: never creates duplicate sockets
    expect(sock1).toBe(sock2);
    expect(getConversationSocket()).toBe(sock1);
    expect(window.localStorage.length).toBe(0);

    // Dynamic auth callback returns latest in-memory JWT
    let authPayload: { token: string } | null = null;
    captured.authFn?.((d) => {
      authPayload = d;
    });
    expect(authPayload).toEqual({ token: 'in_memory_jwt_v1' });

    // Disconnect on logout tears down singleton cleanly
    disconnectConversationSocket();
    expect(getConversationSocket()).toBeNull();
    expect(getSocketConnectionState()).toBe('disconnected');
    expect(fake.disconnectCalls).toBe(1);
  });

  it('refreshes expired JWT via HTTP-only cookie refresh flow on AUTH_TOKEN_EXPIRED connect_error and tracks connection states', async () => {
    const fake = createFakeSocket();
    setSocketFactoryForTesting(() => fake as unknown as ConversationSocket);

    const states: string[] = [];
    const unsubState = subscribeSocketConnectionState((s) => states.push(s));

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { accessToken: 'fresh_rotated_jwt_v2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    setAccessToken('expired_jwt_v1');
    connectConversationSocket();
    expect(states).toContain('connecting');

    const authErr = Object.assign(new Error('Access token has expired'), {
      data: { code: 'AUTH_TOKEN_EXPIRED' },
    });
    fake.trigger('connect_error', authErr);

    await vi.waitFor(() => {
      expect(fake.connectCalls).toBe(1);
    });

    fake.trigger('connect');
    expect(getSocketConnectionState()).toBe('connected');
    unsubState();
  });

  it('Scenarios 15 & 16: merges messages by ID and sequenceNumber without duplicates and backfills missed messages on reconnect', async () => {
    // Pure merge utility check: deduplicates & preserves chronological ordering
    const merged = mergeConversationMessages(
      [makeMsg('m1', 1, 'First'), makeMsg('m3', 3, 'Third')],
      [
        makeMsg('m2', 2, 'Second (backfilled)'),
        makeMsg('m3', 3, 'Third'),
        makeMsg('m1', 1, 'First'),
      ]
    );
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(merged.map((m) => m.sequenceNumber)).toEqual([1, 2, 3]);
    expect(getLatestSequenceNumber(merged)).toBe(3);

    // Live subscription + reconnect catch-up test
    const fake = createFakeSocket();
    setSocketFactoryForTesting(() => fake as unknown as ConversationSocket);
    setAccessToken('valid_jwt_token');

    const receivedSnapshots: RealtimeConversationMessage[][] = [];
    const fetchMissed = vi.fn(async (_convId: string, afterSeq: number) => {
      expect(afterSeq).toBe(1);
      return [
        makeMsg('m2', 2, 'Missed during disconnect'),
        makeMsg('m3', 3, 'Also missed'),
      ];
    });

    const sub = subscribeToConversationRoom('cnv_diwali', {
      fetchMissed,
      onMessagesMerged: (msgs) => receivedSnapshots.push(msgs),
    });

    // Initial connect -> joins room (no missed fetch yet)
    fake.trigger('connect');
    expect(fetchMissed).not.toHaveBeenCalled();

    // Receive live message #1 (and duplicate delivery of #1)
    fake.trigger('conversation:message', {
      conversationId: 'cnv_diwali',
      message: makeMsg('m1', 1, 'Live turn 1'),
      currentTurn: 1,
      maxTurns: 4,
    });
    fake.trigger('conversation:message', {
      conversationId: 'cnv_diwali',
      message: makeMsg('m1', 1, 'Live turn 1'),
      currentTurn: 1,
      maxTurns: 4,
    });
    expect(sub.getLastSequence()).toBe(1);
    expect(receivedSnapshots[receivedSnapshots.length - 1]).toHaveLength(1);

    // Simulate drop & reconnect -> re-joins room & fetches missed messages afterSequence=1!
    fake.trigger('disconnect', 'transport close');
    fake.trigger('connect');

    await vi.waitFor(() => {
      expect(fetchMissed).toHaveBeenCalledWith('cnv_diwali', 1);
      expect(sub.getLastSequence()).toBe(3);
    });

    const latest = receivedSnapshots[receivedSnapshots.length - 1];
    expect(latest.map((m) => m.sequenceNumber)).toEqual([1, 2, 3]);

    // Late duplicate socket delivery of m2 does not create duplicate entries
    fake.trigger('conversation:message', {
      conversationId: 'cnv_diwali',
      message: makeMsg('m2', 2, 'Missed during disconnect'),
      currentTurn: 2,
      maxTurns: 4,
    });
    expect(receivedSnapshots[receivedSnapshots.length - 1]).toHaveLength(3);

    // Unsubscribe emits conversation:leave cleanly
    sub.unsubscribe();
    expect(
      fake.emitted.some(
        (e) =>
          e.event === 'conversation:leave' &&
          e.payload?.conversationId === 'cnv_diwali'
      )
    ).toBe(true);
  });
});
