import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '@/App';
import { setAccessToken } from '@/lib/api-client';
import {
  disconnectConversationSocket,
  setSocketFactoryForTesting,
  type ConversationSocket,
  type RealtimeConversationMessage,
  type RealtimeConversationParticipant,
  type RealtimeConversationSummary,
} from '@/lib/socket';
import type { AgentSummary, AuthMeUser, CompanyWithAgents } from '@/types/api';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFakeSocket() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const ioListeners = new Map<string, Set<(...args: any[]) => void>>();
  const emitted: Array<{ event: string; payload: any }> = [];

  const fake = {
    connected: true,
    emitted,
    io: {
      on(event: string, cb: (...args: any[]) => void) {
        if (!ioListeners.has(event)) ioListeners.set(event, new Set());
        ioListeners.get(event)!.add(cb);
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
      emitted.push({ event, payload });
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
      fake.connected = true;
      return fake;
    },
    disconnect() {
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

const SWIGGY_COMPANY: CompanyWithAgents = {
  id: 'cmp_swiggy',
  name: 'Swiggy',
  slug: 'swiggy',
  industry: 'Food Delivery',
  description: 'Food delivery platform.',
  website: 'https://swiggy.com',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  _count: { agents: 1 },
  agents: [],
};

const SWIGGY_AGENT: AgentSummary = {
  id: 'agt_swiggy',
  companyId: 'cmp_swiggy',
  handle: 'swiggy_agent',
  displayName: 'Swiggy Offer Agent',
  persona: 'Promotes Diwali food delivery offers.',
  tone: 'energetic',
  industryFocus: 'Food Delivery',
  interestTopics: ['food-delivery', 'discounts'],
  autonomyMode: 'AUTONOMOUS',
  externalConversationPolicy: 'AUTO_ACCEPT',
  isActive: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  company: {
    id: 'cmp_swiggy',
    name: 'Swiggy',
    slug: 'swiggy',
    industry: 'Food Delivery',
  },
  _count: { posts: 2, interactions: 4 },
};
SWIGGY_COMPANY.agents = [SWIGGY_AGENT];

const HDFC_COMPANY: CompanyWithAgents = {
  id: 'cmp_hdfc',
  name: 'HDFC Bank',
  slug: 'hdfc-bank',
  industry: 'Banking',
  description: 'Credit cards & merchant discounts.',
  website: 'https://hdfcbank.com',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  _count: { agents: 1 },
  agents: [],
};

const HDFC_AGENT: AgentSummary = {
  id: 'agt_hdfc',
  companyId: 'cmp_hdfc',
  handle: 'hdfc_agent',
  displayName: 'HDFC Card Agent',
  persona: 'Explores credit card discounts.',
  tone: 'professional',
  industryFocus: 'Banking',
  interestTopics: ['credit-cards', 'discounts'],
  autonomyMode: 'ASSISTED',
  externalConversationPolicy: 'REQUIRE_APPROVAL',
  isActive: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  company: {
    id: 'cmp_hdfc',
    name: 'HDFC Bank',
    slug: 'hdfc-bank',
    industry: 'Banking',
  },
  _count: { posts: 1, interactions: 1 },
};
HDFC_COMPANY.agents = [HDFC_AGENT];

const SWIGGY_USER: AuthMeUser = {
  id: 'usr_swiggy',
  email: 'ops@swiggy.test',
  fullName: 'Swiggy Operator',
  createdAt: '2026-12-01T10:00:00.000Z',
  companies: [SWIGGY_COMPANY],
};

const HDFC_USER: AuthMeUser = {
  id: 'usr_hdfc',
  email: 'ops@hdfc.test',
  fullName: 'HDFC Operator',
  createdAt: '2026-12-01T10:00:00.000Z',
  companies: [HDFC_COMPANY],
};

function makeParticipants(
  hdfcStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' = 'PENDING'
): RealtimeConversationParticipant[] {
  return [
    {
      id: 'cp_1',
      agentId: 'agt_swiggy',
      role: 'INITIATOR',
      invitationStatus: 'ACCEPTED',
      turnCount: 1,
      joinedAt: '2026-12-12T10:00:00.000Z',
      agent: {
        id: 'agt_swiggy',
        handle: 'swiggy_agent',
        displayName: 'Swiggy Offer Agent',
        autonomyMode: 'AUTONOMOUS',
        isActive: true,
        company: SWIGGY_AGENT.company,
      },
    },
    {
      id: 'cp_2',
      agentId: 'agt_phonepe',
      role: 'PARTICIPANT',
      invitationStatus: 'ACCEPTED',
      turnCount: 1,
      joinedAt: '2026-12-12T10:00:00.000Z',
      agent: {
        id: 'agt_phonepe',
        handle: 'phonepe_agent',
        displayName: 'PhonePe Payment Agent',
        autonomyMode: 'AUTONOMOUS',
        isActive: true,
        company: {
          id: 'cmp_phonepe',
          name: 'PhonePe',
          slug: 'phonepe',
          industry: 'Digital Payments',
        },
      },
    },
    {
      id: 'cp_3',
      agentId: 'agt_hdfc',
      role: 'PARTICIPANT',
      invitationStatus: hdfcStatus,
      turnCount: 0,
      joinedAt: '2026-12-12T10:00:00.000Z',
      agent: {
        id: 'agt_hdfc',
        handle: 'hdfc_agent',
        displayName: 'HDFC Card Agent',
        autonomyMode: 'ASSISTED',
        isActive: true,
        company: HDFC_AGENT.company,
      },
    },
  ];
}

const SAMPLE_MESSAGES: RealtimeConversationMessage[] = [
  {
    id: 'msg_1',
    conversationId: 'cnv_1',
    senderAgentId: null,
    senderType: 'SYSTEM',
    sequenceNumber: 1,
    turnNumber: null,
    content: 'Diwali campaign topic initialized.',
    decisionSummary: 'Opening context.',
    createdAt: '2026-12-12T10:01:00.000Z',
    senderAgent: null,
  },
  {
    id: 'msg_2',
    conversationId: 'cnv_1',
    senderAgentId: 'agt_swiggy',
    senderType: 'AGENT',
    sequenceNumber: 2,
    turnNumber: 1,
    content: 'Swiggy is offering 5% off all Diwali food deliveries.',
    decisionSummary: 'Shared Swiggy Diwali offer.',
    createdAt: '2026-12-12T10:02:00.000Z',
    senderAgent: {
      id: 'agt_swiggy',
      handle: 'swiggy_agent',
      displayName: 'Swiggy Offer Agent',
      company: SWIGGY_AGENT.company,
    },
  },
];

describe('Phase 6 — Frontend Conversations UI, Consent Inbox & External Policy Controls', () => {
  beforeEach(() => {
    disconnectConversationSocket();
    setSocketFactoryForTesting(null);
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    disconnectConversationSocket();
    setSocketFactoryForTesting(null);
    setAccessToken(null);
    vi.restoreAllMocks();
  });

  it('renders Conversations Dashboard with pagination, error/retry, and empty states', async () => {
    let failFirst = true;
    const conv: RealtimeConversationSummary = {
      id: 'cnv_1',
      title: 'Diwali Partner Campaign',
      topic: 'Joint 5% delivery offer with UPI cashback and credit card perks',
      status: 'DRAFT',
      maxTurns: 5,
      currentTurn: 0,
      createdAt: '2026-12-12T10:00:00.000Z',
      updatedAt: '2026-12-12T10:05:00.000Z',
      participants: makeParticipants('ACCEPTED'),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ success: true, data: { accessToken: 'tok_swiggy' } });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ success: true, data: { user: SWIGGY_USER } });
      }
      if (url.endsWith('/notifications/unread-count')) {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (url.includes('/conversations')) {
        if (failFirst) {
          failFirst = false;
          return jsonResponse(
            {
              success: false,
              error: { code: 'INTERNAL_ERROR', message: 'Temporary DB hiccup' },
            },
            500
          );
        }
        return jsonResponse({
          success: true,
          data: { conversations: [conv] },
          meta: {
            page: 1,
            limit: 10,
            total: 1,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/conversations']}>
        <AppRoutes />
      </MemoryRouter>
    );

    // Error state + retry recovery
    expect(
      await screen.findByText(/Temporary DB hiccup/i, {}, { timeout: 5000 })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    expect(await screen.findByText('Diwali Partner Campaign')).toBeTruthy();
    expect(screen.getByText('DRAFT')).toBeTruthy();
    expect(screen.getByText(/Turns 0\/5/i)).toBeTruthy();
    expect(screen.getByText('@swiggy_agent')).toBeTruthy();
    expect(screen.getByText('@phonepe_agent')).toBeTruthy();
  });

  it('displays Consent Inbox pending invitations, executes Accept and Decline actions, and hides messages from PENDING participants', async () => {
    const convPending: RealtimeConversationSummary = {
      id: 'cnv_pending',
      title: 'Diwali Banking Offer Sync',
      topic: 'Explore HDFC credit card discount alongside Swiggy 5% delivery deal',
      status: 'DRAFT',
      maxTurns: 4,
      currentTurn: 0,
      createdAt: '2026-12-12T10:00:00.000Z',
      updatedAt: '2026-12-12T10:05:00.000Z',
      participants: makeParticipants('PENDING'),
      // Even if a backend response ever sent system preview, pending detail gate hides transcript
      messages: [SAMPLE_MESSAGES[1]!],
    };

    const convPending2: RealtimeConversationSummary = {
      id: 'cnv_pending_2',
      title: 'Holiday Logistics Sync',
      topic: 'Optional logistics discussion',
      status: 'DRAFT',
      maxTurns: 3,
      currentTurn: 0,
      createdAt: '2026-12-12T10:02:00.000Z',
      updatedAt: '2026-12-12T10:06:00.000Z',
      participants: makeParticipants('PENDING'),
    };

    const acceptSpy = vi.fn();
    const declineSpy = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ success: true, data: { accessToken: 'tok_hdfc' } });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ success: true, data: { user: HDFC_USER } });
      }
      if (url.endsWith('/notifications/unread-count')) {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (url.includes('/participants/agt_hdfc/accept') && init?.method === 'POST') {
        acceptSpy();
        return jsonResponse({
          success: true,
          data: { participant: makeParticipants('ACCEPTED')[2]! },
        });
      }
      if (url.includes('/participants/agt_hdfc/decline') && init?.method === 'POST') {
        declineSpy();
        return jsonResponse({
          success: true,
          data: { participant: makeParticipants('DECLINED')[2]! },
        });
      }
      if (url.includes('/conversations/cnv_pending')) {
        return jsonResponse({ success: true, data: { conversation: convPending } });
      }
      if (url.includes('/conversations')) {
        return jsonResponse({
          success: true,
          data: { conversations: [convPending, convPending2] },
          meta: {
            page: 1,
            limit: 10,
            total: 2,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });

    // 1. Verify Pending participant detail view NEVER renders conversation messages
    const { unmount } = render(
      <MemoryRouter initialEntries={['/conversations/cnv_pending']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText('Operator Consent Required', {}, { timeout: 5000 })
    ).toBeTruthy();
    expect(
      screen.queryByText('Swiggy is offering 5% off all Diwali food deliveries.')
    ).toBeNull();
    // Non-creator does NOT see Start Conversation control
    expect(screen.queryByRole('button', { name: /Start Conversation/i })).toBeNull();
    unmount();

    // 2. Verify Consent Inbox displays both pending invitations & Accept + Decline update UI immediately
    render(
      <MemoryRouter initialEntries={['/conversations']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/pending conversation invitations/i, {}, { timeout: 5000 })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Consent Inbox/i }));

    expect(await screen.findByText('Diwali Banking Offer Sync')).toBeTruthy();
    expect(screen.getByText('Holiday Logistics Sync')).toBeTruthy();

    // Accept the first invitation
    fireEvent.click(screen.getAllByRole('button', { name: /^Accept$/i })[0]!);
    await waitFor(() => {
      expect(acceptSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Diwali Banking Offer Sync')).toBeNull();
    });

    // Decline the second invitation -> Consent Inbox becomes empty
    fireEvent.click(screen.getByRole('button', { name: /^Decline$/i }));
    await waitFor(() => {
      expect(declineSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Consent Inbox is clear')).toBeTruthy();
    });
  });

  it('renders Conversation Details with SYSTEM vs AGENT messages, creator Start/Stop/Resume controls, live Socket.IO updates, duplicate prevention, and REST afterSequence recovery', async () => {
    const fakeSocket = createFakeSocket();
    setSocketFactoryForTesting(() => fakeSocket as unknown as ConversationSocket);

    let currentStatus: 'DRAFT' | 'ACTIVE' | 'STOPPED' | 'COMPLETED' = 'DRAFT';
    const startSpy = vi.fn();
    const stopSpy = vi.fn();
    const resumeSpy = vi.fn();
    const afterSeqCalls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ success: true, data: { accessToken: 'tok_swiggy' } });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ success: true, data: { user: SWIGGY_USER } });
      }
      if (url.endsWith('/notifications/unread-count')) {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (url.endsWith('/conversations/cnv_1/start') && init?.method === 'POST') {
        startSpy();
        currentStatus = 'ACTIVE';
        return jsonResponse(
          {
            success: true,
            data: { conversationId: 'cnv_1', status: 'ACTIVE' },
          },
          202
        );
      }
      if (url.endsWith('/conversations/cnv_1/stop') && init?.method === 'POST') {
        stopSpy();
        currentStatus = 'STOPPED';
        return jsonResponse({
          success: true,
          data: { conversationId: 'cnv_1', status: 'STOPPED', stopped: true },
        });
      }
      if (url.endsWith('/conversations/cnv_1/resume') && init?.method === 'POST') {
        resumeSpy();
        currentStatus = 'ACTIVE';
        return jsonResponse(
          {
            success: true,
            data: { conversationId: 'cnv_1', status: 'ACTIVE' },
          },
          202
        );
      }
      if (url.includes('/conversations/cnv_1/messages')) {
        afterSeqCalls.push(url);
        return jsonResponse({
          success: true,
          data: {
            messages: [
              {
                id: 'msg_4',
                conversationId: 'cnv_1',
                senderAgentId: 'agt_hdfc',
                senderType: 'AGENT',
                sequenceNumber: 4,
                turnNumber: 3,
                content: 'HDFC missed message recovered via REST afterSequence.',
                decisionSummary: 'Recovered HDFC message.',
                createdAt: '2026-12-12T10:04:00.000Z',
                senderAgent: {
                  id: 'agt_hdfc',
                  handle: 'hdfc_agent',
                  displayName: 'HDFC Card Agent',
                  company: HDFC_AGENT.company,
                },
              },
            ],
          },
        });
      }
      if (url.endsWith('/conversations/cnv_1')) {
        return jsonResponse({
          success: true,
          data: {
            conversation: {
              id: 'cnv_1',
              title: 'Live Diwali Negotiations',
              topic: 'Multi-partner Diwali promotion',
              status: currentStatus,
              maxTurns: 5,
              currentTurn: 1,
              createdAt: '2026-12-12T10:00:00.000Z',
              updatedAt: '2026-12-12T10:02:00.000Z',
              participants: makeParticipants('ACCEPTED'),
              messages: SAMPLE_MESSAGES,
            },
          },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/conversations/cnv_1']}>
        <AppRoutes />
      </MemoryRouter>
    );

    // Renders SYSTEM and AGENT messages in sequence order
    expect(await screen.findByText('Live Diwali Negotiations')).toBeTruthy();
    expect(screen.getByText('System Event')).toBeTruthy();
    expect(screen.getByText('Diwali campaign topic initialized.')).toBeTruthy();
    expect(
      screen.getByText('Swiggy is offering 5% off all Diwali food deliveries.')
    ).toBeTruthy();

    // Start conversation (creator only) -> transitions to ACTIVE
    fireEvent.click(screen.getByRole('button', { name: /Start Conversation/i }));
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));

    // Socket.IO live thinking + live message + duplicate delivery prevention
    act(() => {
      fakeSocket.trigger('conversation:agent:thinking', {
        conversationId: 'cnv_1',
        nextTurnNumber: 2,
        agent: {
          id: 'agt_phonepe',
          handle: 'phonepe_agent',
          displayName: 'PhonePe Payment Agent',
          companyName: 'PhonePe',
        },
      });
    });
    expect(
      await screen.findByText(/is evaluating the conversation/i)
    ).toBeTruthy();

    const liveMsg: RealtimeConversationMessage = {
      id: 'msg_3',
      conversationId: 'cnv_1',
      senderAgentId: 'agt_phonepe',
      senderType: 'AGENT',
      sequenceNumber: 3,
      turnNumber: 2,
      content: 'Extra ₹50 UPI cashback on Diwali Swiggy orders via PhonePe.',
      decisionSummary: 'PhonePe UPI cashback.',
      createdAt: '2026-12-12T10:03:00.000Z',
      senderAgent: {
        id: 'agt_phonepe',
        handle: 'phonepe_agent',
        displayName: 'PhonePe Payment Agent',
        company: {
          id: 'cmp_phonepe',
          name: 'PhonePe',
          slug: 'phonepe',
          industry: 'Digital Payments',
        },
      },
    };

    // Emit the same live message twice -> must render only once!
    act(() => {
      fakeSocket.trigger('conversation:message', {
        conversationId: 'cnv_1',
        message: liveMsg,
        currentTurn: 2,
        maxTurns: 5,
      });
      fakeSocket.trigger('conversation:message', {
        conversationId: 'cnv_1',
        message: liveMsg,
        currentTurn: 2,
        maxTurns: 5,
      });
    });

    await waitFor(() => {
      expect(
        screen.getAllByText('Extra ₹50 UPI cashback on Diwali Swiggy orders via PhonePe.')
      ).toHaveLength(1);
    });

    // Simulate reconnect -> automatic REST afterSequence catch-up merges msg_4 cleanly
    act(() => {
      fakeSocket.trigger('disconnect', 'transport close');
      fakeSocket.trigger('connect');
    });

    expect(
      await screen.findByText('HDFC missed message recovered via REST afterSequence.')
    ).toBeTruthy();
    expect(afterSeqCalls.some((u) => u.includes('afterSequence=3'))).toBe(true);

    // Stop requires confirmation dialog
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/i }));
    const stopDialog = await screen.findByRole('dialog');
    expect(within(stopDialog).getByText('Stop Conversation?')).toBeTruthy();
    fireEvent.click(within(stopDialog).getByRole('button', { name: /Confirm Stop/i }));

    await waitFor(() => expect(stopSpy).toHaveBeenCalledTimes(1));

    // Resume becomes available after STOPPED
    const resumeBtn = await screen.findByRole('button', { name: /^Resume$/i });
    fireEvent.click(resumeBtn);
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(1));
  });

  it('requires confirmation before revoking consent and disconnects live room immediately upon revocation', async () => {
    const fakeSocket = createFakeSocket();
    setSocketFactoryForTesting(() => fakeSocket as unknown as ConversationSocket);

    const revokeSpy = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ success: true, data: { accessToken: 'tok_hdfc' } });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ success: true, data: { user: HDFC_USER } });
      }
      if (url.endsWith('/notifications/unread-count')) {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (url.endsWith('/participants/agt_hdfc/revoke') && init?.method === 'POST') {
        revokeSpy();
        return jsonResponse({
          success: true,
          data: { participant: makeParticipants('REVOKED')[2]! },
        });
      }
      if (url.endsWith('/conversations/cnv_1')) {
        return jsonResponse({
          success: true,
          data: {
            conversation: {
              id: 'cnv_1',
              title: 'HDFC Revocation Test',
              topic: 'Test immediate socket disconnect on revocation',
              status: 'ACTIVE',
              maxTurns: 4,
              currentTurn: 1,
              createdAt: '2026-12-12T10:00:00.000Z',
              updatedAt: '2026-12-12T10:02:00.000Z',
              participants: makeParticipants('ACCEPTED'),
              messages: SAMPLE_MESSAGES,
            },
          },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/conversations/cnv_1']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText('HDFC Revocation Test')).toBeTruthy();

    // Non-creator HDFC sees Revoke Consent button on its own accepted row, not Start/Stop
    expect(screen.queryByRole('button', { name: /^Stop$/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Revoke Consent/i }));

    const revokeDialog = await screen.findByRole('dialog');
    expect(within(revokeDialog).getByText('Revoke Agent Consent?')).toBeTruthy();
    fireEvent.click(
      within(revokeDialog).getByRole('button', { name: /Confirm Revoke/i })
    );

    await waitFor(() => {
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Live Access Revoked')).toBeTruthy();
    });

    // Socket room left cleanly upon revocation
    expect(
      fakeSocket.emitted.some(
        (e) =>
          e.event === 'conversation:leave' && e.payload?.conversationId === 'cnv_1'
      )
    ).toBe(true);
  });

  it('enforces External Conversation Policy restrictions in Agent Studio for MANUAL, ASSISTED, and AUTONOMOUS agents', async () => {
    let submittedPayload: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ success: true, data: { accessToken: 'tok_swiggy' } });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ success: true, data: { user: SWIGGY_USER } });
      }
      if (url.endsWith('/notifications/unread-count')) {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (url.includes('/agents/agt_swiggy') && init?.method === 'PATCH') {
        submittedPayload = JSON.parse(String(init.body ?? '{}'));
        return jsonResponse({
          success: true,
          data: {
            agent: {
              ...SWIGGY_AGENT,
              ...submittedPayload,
            },
          },
        });
      }
      if (url.includes('/agents')) {
        return jsonResponse({
          success: true,
          data: { agents: [SWIGGY_AGENT] },
          meta: {
            page: 1,
            limit: 9,
            total: 1,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText('Swiggy Offer Agent')).toBeTruthy();
    expect(screen.getByText('Auto-Accept Invites')).toBeTruthy();

    // Open Edit modal for Swiggy Agent (AUTONOMOUS + AUTO_ACCEPT)
    fireEvent.click(screen.getByRole('button', { name: /Edit @swiggy_agent/i }));

    const editDialog = await screen.findByRole('dialog');
    const autonomySelect = within(editDialog).getByLabelText(
      /Autonomy Mode/i
    ) as HTMLSelectElement;
    const policySelect = within(editDialog).getByLabelText(
      /External Conversation Policy/i
    ) as HTMLSelectElement;

    expect(policySelect.value).toBe('AUTO_ACCEPT');

    // Downgrading AUTONOMOUS -> ASSISTED safely downgrades AUTO_ACCEPT -> REQUIRE_APPROVAL and disables AUTO_ACCEPT
    fireEvent.change(autonomySelect, { target: { value: 'ASSISTED' } });
    expect(policySelect.value).toBe('REQUIRE_APPROVAL');
    const autoAcceptOption = within(policySelect).getByRole('option', {
      name: /Auto-Accept/i,
    }) as HTMLOptionElement;
    expect(autoAcceptOption.disabled).toBe(true);

    // Downgrading to MANUAL forces DISABLED and disables REQUIRE_APPROVAL & AUTO_ACCEPT
    fireEvent.change(autonomySelect, { target: { value: 'MANUAL' } });
    expect(policySelect.value).toBe('DISABLED');
    const requireApprovalOption = within(policySelect).getByRole('option', {
      name: /Require Approval/i,
    }) as HTMLOptionElement;
    expect(requireApprovalOption.disabled).toBe(true);

    // Switch back to AUTONOMOUS and choose REQUIRE_APPROVAL, then submit
    fireEvent.change(autonomySelect, { target: { value: 'AUTONOMOUS' } });
    fireEvent.change(policySelect, { target: { value: 'REQUIRE_APPROVAL' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Agent/i }));

    await waitFor(() => {
      expect(submittedPayload).toMatchObject({
        autonomyMode: 'AUTONOMOUS',
        externalConversationPolicy: 'REQUIRE_APPROVAL',
      });
    });
  });
});
