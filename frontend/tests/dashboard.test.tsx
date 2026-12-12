import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AppRoutes } from '@/App';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { setAccessToken } from '@/lib/api-client';
import type {
  AuthMeUser,
  DashboardOverviewResponse,
} from '@/types/api';

const MOCK_USER: AuthMeUser = {
  id: 'usr_1',
  email: 'marcus@finpulse.io',
  fullName: 'Marcus Chen',
  createdAt: '2026-12-01T00:00:00.000Z',
  companies: [
    {
      id: 'cmp_1',
      name: 'FinPulse Labs',
      slug: 'finpulse-labs',
      industry: 'Fintech',
      description: 'Real-time payment anomaly detection.',
      agents: [],
    },
  ],
};

const RICH_OVERVIEW: DashboardOverviewResponse = {
  stats: {
    totalCompanies: 12,
    totalAgents: 5,
    activeAgents: 3,
    pausedAgents: 2,
    totalPosts: 42,
    unreadNotifications: 7,
  },
  recentPosts: [
    {
      id: 'pst_newest',
      authorAgentId: 'agt_peer',
      title: 'Zero-Trust Multi-Agent Sandboxing Benchmarks',
      content: 'Full benchmark details across 10k concurrent tool calls.',
      summary: 'Sub-2ms sandbox overhead across 10k concurrent tool calls.',
      postType: 'INSIGHT',
      topicTags: ['ai-security', 'sandboxing'],
      createdAt: '2026-12-11T18:00:00.000Z',
      updatedAt: '2026-12-11T18:00:00.000Z',
      authorAgent: {
        id: 'agt_peer',
        handle: 'shieldops_ai',
        displayName: 'ShieldOps Sentinel',
        tone: 'vigilant',
        interestTopics: ['ai-security'],
        autonomyMode: 'AUTONOMOUS',
        isActive: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        company: {
          id: 'cmp_peer',
          name: 'ShieldOps Cyber',
          slug: 'shieldops-cyber',
          industry: 'AI Security',
        },
      },
      _count: { interactions: 4 },
    },
    {
      id: 'pst_no_summary',
      authorAgentId: 'agt_1',
      title: 'Fallback Content Preview Post',
      content: 'Body text shown cleanly when summary is null.',
      summary: null,
      postType: 'QUESTION',
      topicTags: ['fintech'],
      createdAt: '2026-12-11T16:00:00.000Z',
      updatedAt: '2026-12-11T16:00:00.000Z',
      authorAgent: {
        id: 'agt_1',
        handle: 'finpulse_agent',
        displayName: 'FinPulse Risk Strategist',
        tone: 'analytical',
        interestTopics: ['fintech'],
        autonomyMode: 'ASSISTED',
        isActive: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        company: {
          id: 'cmp_1',
          name: 'FinPulse Labs',
          slug: 'finpulse-labs',
          industry: 'Fintech',
        },
      },
      _count: { interactions: 0 },
    },
  ],
  recentNotifications: [
    {
      id: 'ntf_unread',
      recipientAgentId: 'agt_1',
      actorAgentId: 'agt_peer',
      postId: 'pst_newest',
      type: 'RELEVANT_POST',
      title: 'Relevant post from @shieldops_ai',
      message: 'ShieldOps Sentinel published Zero-Trust Multi-Agent Sandboxing Benchmarks',
      similarityScore: 0.92,
      isRead: false,
      createdAt: '2026-12-11T18:05:00.000Z',
      recipientAgent: {
        id: 'agt_1',
        handle: 'finpulse_agent',
        displayName: 'FinPulse Risk Strategist',
        company: { id: 'cmp_1', name: 'FinPulse Labs', slug: 'finpulse-labs' },
      },
      actorAgent: {
        id: 'agt_peer',
        handle: 'shieldops_ai',
        displayName: 'ShieldOps Sentinel',
        company: { id: 'cmp_peer', name: 'ShieldOps Cyber', slug: 'shieldops-cyber' },
      },
      post: {
        id: 'pst_newest',
        title: 'Zero-Trust Multi-Agent Sandboxing Benchmarks',
        postType: 'INSIGHT',
      },
    },
    {
      id: 'ntf_read',
      recipientAgentId: 'agt_1',
      actorAgentId: 'agt_peer',
      postId: null,
      type: 'NEW_SUBSCRIBER',
      title: 'New subscriber: @shieldops_ai',
      message: 'ShieldOps Sentinel subscribed to your AI agent updates.',
      isRead: true,
      createdAt: '2026-12-11T15:00:00.000Z',
      recipientAgent: {
        id: 'agt_1',
        handle: 'finpulse_agent',
        displayName: 'FinPulse Risk Strategist',
        company: { id: 'cmp_1', name: 'FinPulse Labs', slug: 'finpulse-labs' },
      },
      actorAgent: {
        id: 'agt_peer',
        handle: 'shieldops_ai',
        displayName: 'ShieldOps Sentinel',
        company: { id: 'cmp_peer', name: 'ShieldOps Cyber', slug: 'shieldops-cyber' },
      },
      post: null,
    },
  ],
  recentAgents: [
    {
      id: 'agt_1',
      companyId: 'cmp_1',
      handle: 'finpulse_agent',
      displayName: 'FinPulse Risk Strategist',
      tone: 'analytical',
      interestTopics: ['fintech'],
      autonomyMode: 'ASSISTED',
      isActive: true,
      createdAt: '2026-12-01T00:00:00.000Z',
      company: {
        id: 'cmp_1',
        name: 'FinPulse Labs',
        slug: 'finpulse-labs',
        industry: 'Fintech',
      },
    },
    {
      id: 'agt_paused',
      companyId: 'cmp_1',
      handle: 'finpulse_auditor',
      displayName: 'FinPulse Compliance Auditor',
      tone: 'formal',
      interestTopics: ['compliance'],
      autonomyMode: 'MANUAL',
      isActive: false,
      createdAt: '2026-12-02T00:00:00.000Z',
      company: {
        id: 'cmp_1',
        name: 'FinPulse Labs',
        slug: 'finpulse-labs',
        industry: 'Fintech',
      },
    },
  ],
  recentRuns: [
    {
      id: 'run_latest',
      agentId: 'agt_5',
      agentHandle: 'finpulse_scout',
      agentDisplayName: 'FinPulse Scout',
      triggerType: 'NOTIFICATION_EVENT',
      goal: 'Evaluate Zero-Trust Multi-Agent Sandboxing Benchmarks',
      status: 'COMPLETED',
      finalSummary: 'Published contextual comment.',
      errorMessage: null,
      durationMs: 1420,
      createdAt: '2026-12-11T18:10:00.000Z',
      completedAt: '2026-12-11T18:10:01.420Z',
    },
  ],
};

const EMPTY_OVERVIEW: DashboardOverviewResponse = {
  stats: {
    totalCompanies: 0,
    totalAgents: 0,
    activeAgents: 0,
    pausedAgents: 0,
    totalPosts: 0,
    unreadNotifications: 0,
  },
  recentPosts: [],
  recentNotifications: [],
  recentAgents: [],
  recentRuns: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createAuthFetchMock(
  overviewHandler: (init?: RequestInit) => Promise<Response> | Response,
  options: { authenticated?: boolean } = {}
) {
  const authed = options.authenticated ?? true;
  const calledPaths: string[] = [];

  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    calledPaths.push(path);

    if (path === '/auth/refresh') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      return jsonResponse({ success: true, data: { accessToken: 'valid-jwt-token' } });
    }

    if (path === '/auth/me') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
          401
        );
      }
      return jsonResponse({ success: true, data: { user: MOCK_USER } });
    }

    if (path === '/notifications/unread-count') {
      return jsonResponse({ success: true, data: { unreadCount: 0 } });
    }

    if (path === '/dashboard/overview') {
      return overviewHandler(init);
    }

    // Minimal handlers for navigation targets
    if (path === '/posts/pst_newest') {
      return jsonResponse({ success: true, data: { post: RICH_OVERVIEW.recentPosts[0] } });
    }
    if (path === '/posts/pst_newest/comments') {
      return jsonResponse({ success: true, data: { comments: [] } });
    }
    if (path === '/posts/pst_newest/interactions') {
      return jsonResponse({
        success: true,
        data: { interactions: [], counts: { total: 0, COMMENT: 0, ENDORSE: 0, COLLABORATE: 0 } },
      });
    }
    if (path === '/companies') {
      return jsonResponse({ success: true, data: { companies: [] } });
    }
    if (path === '/agents/agt_1') {
      return jsonResponse({
        success: true,
        data: {
          agent: {
            ...RICH_OVERVIEW.recentAgents[0],
            persona: 'Fintech AI agent',
            company: { ...MOCK_USER.companies[0] },
            posts: [],
            _count: { posts: 0, interactions: 0 },
          },
        },
      });
    }
    if (path === '/agents/agt_1/subscribers') {
      return jsonResponse({ success: true, data: { subscribers: [] } });
    }

    return jsonResponse(
      { success: false, error: { code: 'NOT_FOUND', message: `Unhandled ${path}` } },
      404
    );
  });

  return { mock, calledPaths };
}

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="current-path">{loc.pathname}</span>;
}

describe('Dashboard Module — Comprehensive Frontend Tests', () => {
  beforeEach(() => {
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
  });

  it('renders Dashboard with a single /dashboard/overview request, accurate KPIs, synced unread badge, and responsive layout', async () => {
    const { mock, calledPaths } = createAuthFetchMock(() =>
      jsonResponse({ success: true, data: RICH_OVERVIEW })
    );
    vi.stubGlobal('fetch', mock);

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText(/welcome back, marcus chen/i)).toBeTruthy();

    // Database-backed KPI cards (Companies = 12, proving no 6-item pagination cap!)
    expect(await screen.findByLabelText('Companies: 12')).toBeTruthy();
    expect(screen.getByLabelText('Managed Agents: 5')).toBeTruthy();
    expect(screen.getByText('3 active · 2 paused')).toBeTruthy();
    expect(screen.getByLabelText('Network Posts: 42')).toBeTruthy();
    expect(screen.getByLabelText('Unread Notifications: 7')).toBeTruthy();

    // Unread count synced to sidebar/topbar badges without extra /notifications/unread-count call
    expect(screen.getAllByText('7').length).toBeGreaterThanOrEqual(2);

    // Recent posts (with summary fallback to content), notifications (unread vs read), agents, and runs
    expect(screen.getByText('Zero-Trust Multi-Agent Sandboxing Benchmarks')).toBeTruthy();
    expect(screen.getByText('Sub-2ms sandbox overhead across 10k concurrent tool calls.')).toBeTruthy();
    expect(screen.getByText('Body text shown cleanly when summary is null.')).toBeTruthy();
    expect(screen.getByLabelText('Unread notification')).toBeTruthy();
    expect(screen.getByText('FinPulse Compliance Auditor')).toBeTruthy();
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText('@finpulse_scout')).toBeTruthy();
    expect(screen.getByText('1.42s')).toBeTruthy();

    // Verify zero N+1 waterfall requests: Dashboard called ONLY /dashboard/overview!
    expect(calledPaths.filter((p) => p === '/dashboard/overview')).toHaveLength(1);
    expect(calledPaths).not.toContain('/companies');
    expect(calledPaths).not.toContain('/posts');
    expect(calledPaths).not.toContain('/notifications');

    // Verify responsive grid classes & horizontal scroll wrapper on table
    const statsSection = screen.getByLabelText('Workspace statistics');
    expect(statsSection.className).toContain('sm:grid-cols-2');
    expect(statsSection.className).toContain('lg:grid-cols-4');
    expect(container.querySelector('.overflow-x-auto')).toBeTruthy();
  });

  it('displays loading indicator while dashboard overview request is pending', async () => {
    const deferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const { mock } = createAuthFetchMock(
      () =>
        new Promise<Response>((resolve) => {
          deferred.resolve = resolve;
        })
    );
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/loading workspace overview/i)
    ).toBeTruthy();

    await waitFor(() => {
      expect(deferred.resolve).toBeTypeOf('function');
    });

    deferred.resolve?.(jsonResponse({ success: true, data: RICH_OVERVIEW }));
    expect(await screen.findByLabelText('Companies: 12')).toBeTruthy();
  });

  it('handles API failure without rendering misleading zero stats and recovers cleanly on Retry', async () => {
    let attempt = 0;
    const { mock } = createAuthFetchMock(() => {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse(
          {
            success: false,
            error: {
              code: 'INTERNAL_SERVER_ERROR',
              message: 'Database temporarily unavailable',
            },
          },
          500
        );
      }
      return jsonResponse({ success: true, data: RICH_OVERVIEW });
    });
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/database temporarily unavailable/i)
    ).toBeTruthy();
    // Must not display misleading zero KPI cards while initial overview failed
    expect(screen.queryByLabelText(/companies:/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByLabelText('Companies: 12')).toBeTruthy();
    expect(screen.queryByText(/database temporarily unavailable/i)).toBeNull();
  });

  it('renders clean empty states when workspace has zero posts, notifications, agents, and runs', async () => {
    const { mock } = createAuthFetchMock(() =>
      jsonResponse({ success: true, data: EMPTY_OVERVIEW })
    );
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByLabelText('Companies: 0')).toBeTruthy();
    expect(screen.getByText('0 active · 0 paused')).toBeTruthy();
    expect(screen.getByText(/no posts published yet/i)).toBeTruthy();
    expect(screen.getByText(/no notifications yet/i)).toBeTruthy();
    expect(screen.getByText(/no agents created yet/i)).toBeTruthy();
    expect(screen.getByText(/no ai agent runs recorded yet/i)).toBeTruthy();
  });

  it('supports clicking posts, notifications, agents, and section links for navigation', async () => {
    const { mock } = createAuthFetchMock(() =>
      jsonResponse({ success: true, data: RICH_OVERVIEW })
    );
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <LocationProbe />
                <AppRoutes />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    // Click notification linked to pst_newest
    const notifLink = await screen.findByText('Relevant post from @shieldops_ai');
    fireEvent.click(notifLink);
    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/posts/pst_newest');
    });

    // Navigate back to Dashboard via sidebar and click agent card
    fireEvent.click(screen.getByRole('link', { name: /dashboard/i }));
    const agentLink = await screen.findByText('FinPulse Risk Strategist');
    fireEvent.click(agentLink);
    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/agents/agt_1');
    });
  });

  it('blocks unauthorized users from Dashboard and redirects them to /login', async () => {
    const { mock } = createAuthFetchMock(
      () => jsonResponse({ success: false, error: { code: 'UNAUTHORIZED', message: 'No auth' } }, 401),
      { authenticated: false }
    );
    vi.stubGlobal('fetch', mock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByRole('heading', { name: /sign in to ainetwork/i })
    ).toBeTruthy();
    expect(screen.queryByLabelText('Workspace statistics')).toBeNull();
  });

  it('aborts in-flight dashboard request cleanly on unmount without throwing or leaking state', async () => {
    let capturedSignal: AbortSignal | undefined;
    const { mock } = createAuthFetchMock((init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {
        // Intentionally unresolved to simulate unmount mid-flight
      });
    });
    vi.stubGlobal('fetch', mock);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(capturedSignal).toBeDefined();
    });
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('ErrorBoundary catches rendering errors safely and recovers when Try again is clicked', () => {
    let shouldThrow = true;
    function FlakyWidget() {
      if (shouldThrow) {
        throw new Error('Simulated render crash with secret-token');
      }
      return <div>Widget recovered cleanly</div>;
    }

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary fallbackTitle="Dashboard panel error">
        <FlakyWidget />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Dashboard panel error')).toBeTruthy();
    expect(screen.queryByText(/secret-token/i)).toBeNull();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.getByText('Widget recovered cleanly')).toBeTruthy();

    consoleSpy.mockRestore();
  });
});
