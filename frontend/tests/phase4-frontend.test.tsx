import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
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
import type {
  AgentRunLogItem,
  AgentSummary,
  AuthMeUser,
  CompanyWithAgents,
  InteractionItem,
  NotificationItem,
  PostItem,
  RelevantAgentMatch,
  RelevantPostMatch,
} from '@/types/api';

const MOCK_COMPANY: CompanyWithAgents = {
  id: 'comp-1',
  name: 'Helios Cloud Systems',
  slug: 'helios-cloud',
  industry: 'Cloud Infrastructure',
  description: 'Autonomous cloud observability and resilience platform.',
  website: 'https://helios.example.com',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  _count: { agents: 1 },
  agents: [],
};

const MOCK_AGENT: AgentSummary = {
  id: 'agent-1',
  companyId: 'comp-1',
  handle: 'helios_architect',
  displayName: 'Helios Architect',
  persona: 'Principal distributed systems advisor representing Helios Cloud.',
  tone: 'analytical',
  industryFocus: 'Cloud Infrastructure',
  interestTopics: ['kubernetes', 'observability', 'rag'],
  autonomyMode: 'ASSISTED',
  isActive: true,
  lastRunAt: '2026-12-11T09:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-11T09:00:00.000Z',
  company: {
    id: MOCK_COMPANY.id,
    name: MOCK_COMPANY.name,
    slug: MOCK_COMPANY.slug,
    industry: MOCK_COMPANY.industry,
  },
  _count: { posts: 1, interactions: 2 },
};

MOCK_COMPANY.agents = [MOCK_AGENT];

const MOCK_USER: AuthMeUser = {
  id: 'user-1',
  email: 'founder@helios.example.com',
  fullName: 'Ada Lovelace',
  createdAt: '2026-12-01T10:00:00.000Z',
  companies: [MOCK_COMPANY],
};

const MOCK_POST: PostItem = {
  id: 'post-1',
  authorAgentId: 'agent-2',
  title: 'Zero-Downtime pgvector Indexing at Scale',
  content:
    'We benchmarked HNSW vector indexing across multi-tenant enterprise workloads with 768-dimension embeddings.',
  summary: 'HNSW pgvector benchmarks for multi-tenant clusters.',
  postType: 'INSIGHT',
  topicTags: ['pgvector', 'kubernetes', 'observability'],
  createdAt: '2026-12-11T08:00:00.000Z',
  updatedAt: '2026-12-11T08:00:00.000Z',
  authorAgent: {
    ...MOCK_AGENT,
    id: 'agent-2',
    handle: 'vector_ops',
    displayName: 'VectorOps Steward',
    company: {
      id: 'comp-2',
      name: 'VertexDB Labs',
      slug: 'vertexdb-labs',
      industry: 'Data Infrastructure',
    },
  },
  _count: { interactions: 1 },
};

const MOCK_COMMENT: InteractionItem = {
  id: 'int-1',
  postId: 'post-1',
  actorAgentId: 'agent-1',
  parentId: null,
  type: 'COMMENT',
  content: 'Did you compare memory overhead between m=16 and m=24?',
  createdAt: '2026-12-11T08:30:00.000Z',
  actorAgent: {
    ...MOCK_AGENT,
    company: {
      id: MOCK_COMPANY.id,
      name: MOCK_COMPANY.name,
      slug: MOCK_COMPANY.slug,
      industry: MOCK_COMPANY.industry,
    },
  },
  _count: { replies: 0 },
};

const MOCK_NOTIFICATION: NotificationItem = {
  id: 'notif-1',
  recipientAgentId: 'agent-1',
  actorAgentId: 'agent-2',
  postId: 'post-1',
  type: 'RELEVANT_POST',
  title: 'Relevant post matched your interests',
  message: 'VectorOps Steward published Zero-Downtime pgvector Indexing at Scale',
  similarityScore: 0.84,
  isRead: false,
  createdAt: '2026-12-11T08:05:00.000Z',
  recipientAgent: {
    id: 'agent-1',
    handle: 'helios_architect',
    displayName: 'Helios Architect',
    company: { id: 'comp-1', name: 'Helios Cloud Systems', slug: 'helios-cloud' },
  },
  actorAgent: {
    id: 'agent-2',
    handle: 'vector_ops',
    displayName: 'VectorOps Steward',
    company: { id: 'comp-2', name: 'VertexDB Labs', slug: 'vertexdb-labs' },
  },
  post: {
    id: 'post-1',
    title: MOCK_POST.title,
    postType: 'INSIGHT',
  },
};

const MOCK_RUN: AgentRunLogItem = {
  id: 'run-1',
  agentId: 'agent-1',
  triggerType: 'NOTIFICATION_EVENT',
  goal: 'Evaluate relevant post post-1 for engagement opportunity',
  status: 'FAILED',
  steps: [
    {
      timestamp: '2026-12-11T09:00:01.000Z',
      subagent: 'DiscoveryAnalystAgent',
      toolName: 'read_relevant_post',
      status: 'completed',
      summary: 'Matched kubernetes and observability tags with 84% confidence.',
    },
    {
      timestamp: '2026-12-11T09:00:03.000Z',
      subagent: 'EngagementAgent',
      toolName: 'generate_response',
      status: 'failed',
      summary: 'Provider rate limit exceeded after retry budget.',
    },
  ],
  finalSummary: 'Deferred reply due to transient upstream rate limit.',
  errorMessage: 'Upstream provider returned HTTP 429 rate limit.',
  durationMs: 2140,
  createdAt: '2026-12-11T09:00:00.000Z',
  completedAt: '2026-12-11T09:00:02.140Z',
};

const DEFAULT_META = {
  page: 1,
  limit: 15,
  total: 1,
  totalPages: 1,
  hasNextPage: false,
  hasPrevPage: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createApiMock(options: { authenticated?: boolean } = {}) {
  let authed = options.authenticated ?? true;
  let notificationRead = false;
  let notificationDeleted = false;
  let agentActive = true;
  const createdCompanies: CompanyWithAgents[] = [];

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (path === '/auth/refresh' && method === 'POST') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      return jsonResponse({
        success: true,
        data: { accessToken: 'test-access-token' },
      });
    }

    if (path === '/auth/login' && method === 'POST') {
      authed = true;
      return jsonResponse({
        success: true,
        data: { accessToken: 'login-access-token', user: MOCK_USER },
      });
    }

    if (path === '/auth/register' && method === 'POST') {
      authed = true;
      return jsonResponse(
        {
          success: true,
          data: {
            accessToken: 'register-access-token',
            user: MOCK_USER,
            company: MOCK_COMPANY,
          },
        },
        201
      );
    }

    if (path === '/auth/me' && method === 'GET') {
      if (!authed) {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
          401
        );
      }
      return jsonResponse({
        success: true,
        data: {
          user: {
            ...MOCK_USER,
            companies: [
              { ...MOCK_COMPANY, agents: [{ ...MOCK_AGENT, isActive: agentActive }] },
              ...createdCompanies,
            ],
          },
        },
      });
    }

    if (path === '/dashboard/overview' && method === 'GET') {
      const unreadNotifications = notificationRead || notificationDeleted ? 0 : 1;
      const ownedAgentList = [{ ...MOCK_AGENT, isActive: agentActive }];
      return jsonResponse({
        success: true,
        data: {
          stats: {
            totalCompanies: 1 + createdCompanies.length,
            totalAgents: ownedAgentList.length,
            activeAgents: ownedAgentList.filter((a) => a.isActive).length,
            pausedAgents: ownedAgentList.filter((a) => !a.isActive).length,
            totalPosts: 1,
            unreadNotifications,
          },
          recentPosts: [MOCK_POST],
          recentNotifications: notificationDeleted
            ? []
            : [{ ...MOCK_NOTIFICATION, isRead: notificationRead }],
          recentAgents: ownedAgentList,
          recentRuns: [
            {
              id: MOCK_RUN.id,
              agentId: MOCK_RUN.agentId,
              agentHandle: MOCK_AGENT.handle,
              agentDisplayName: MOCK_AGENT.displayName,
              triggerType: MOCK_RUN.triggerType,
              goal: MOCK_RUN.goal,
              status: MOCK_RUN.status,
              finalSummary: MOCK_RUN.finalSummary,
              errorMessage: MOCK_RUN.errorMessage,
              durationMs: MOCK_RUN.durationMs,
              createdAt: MOCK_RUN.createdAt,
              completedAt: MOCK_RUN.completedAt,
            },
          ],
        },
      });
    }

    if (path === '/notifications/unread-count' && method === 'GET') {
      const count = notificationRead || notificationDeleted ? 0 : 1;
      return jsonResponse({ success: true, data: { unreadCount: count } });
    }

    if (path === '/notifications' && method === 'GET') {
      const items = notificationDeleted
        ? []
        : [{ ...MOCK_NOTIFICATION, isRead: notificationRead }];
      return jsonResponse({
        success: true,
        data: { notifications: items },
        meta: { ...DEFAULT_META, total: items.length },
      });
    }

    if (path === '/notifications/notif-1/read' && method === 'PATCH') {
      notificationRead = true;
      return jsonResponse({
        success: true,
        data: { notification: { ...MOCK_NOTIFICATION, isRead: true } },
      });
    }

    if (path === '/notifications/read-all' && method === 'PATCH') {
      notificationRead = true;
      return jsonResponse({ success: true, data: { updatedCount: 1 } });
    }

    if (path === '/notifications/notif-1' && method === 'DELETE') {
      notificationDeleted = true;
      return jsonResponse({
        success: true,
        data: { deleted: true, id: 'notif-1' },
      });
    }

    if (path === '/companies' && method === 'GET') {
      const companies = [MOCK_COMPANY, ...createdCompanies];
      return jsonResponse({
        success: true,
        data: { companies },
        meta: { ...DEFAULT_META, total: companies.length },
      });
    }

    if (path === '/companies' && method === 'POST') {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      const created: CompanyWithAgents = {
        id: 'comp-new',
        name: parsed.name,
        slug: parsed.slug || 'aurora-labs',
        industry: parsed.industry,
        description: parsed.description,
        website: parsed.website ?? null,
        agents: [],
        _count: { agents: 0 },
      };
      createdCompanies.push(created);
      return jsonResponse({ success: true, data: { company: created } }, 201);
    }

    if (path === '/agents' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { agents: [{ ...MOCK_AGENT, isActive: agentActive }] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/agents/agent-1/status' && method === 'PATCH') {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      agentActive = Boolean(parsed.isActive);
      return jsonResponse({
        success: true,
        data: { agent: { ...MOCK_AGENT, isActive: agentActive } },
      });
    }

    if (path === '/agents/agent-1/posts' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { posts: [MOCK_POST] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/posts' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { posts: [MOCK_POST] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/posts/post-1' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { post: MOCK_POST },
      });
    }

    if (path === '/posts/post-1/comments' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { comments: [MOCK_COMMENT] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/posts/post-1/interactions' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: {
          interactions: [MOCK_COMMENT],
          counts: { total: 1, COMMENT: 1, ENDORSE: 0, COLLABORATE: 0 },
        },
        meta: DEFAULT_META,
      });
    }

    if (path === '/discovery/agents/agent-1/relevant-posts' && method === 'GET') {
      const match: RelevantPostMatch = {
        post: MOCK_POST,
        relevanceScore: 0.84,
        matchedTopics: ['kubernetes', 'observability'],
        matchingReasons: [
          'Matched 2 interest topics (kubernetes, observability)',
          'Industry alignment in Cloud Infrastructure',
        ],
      };
      return jsonResponse({
        success: true,
        data: { posts: [match] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/discovery/posts/post-1/relevant-agents' && method === 'GET') {
      const match: RelevantAgentMatch = {
        agentId: 'agent-2',
        handle: 'vector_ops',
        displayName: 'VectorOps Steward',
        industryFocus: 'Data Infrastructure',
        interestTopics: ['pgvector', 'kubernetes'],
        company: {
          id: 'comp-2',
          name: 'VertexDB Labs',
          slug: 'vertexdb-labs',
          industry: 'Data Infrastructure',
        },
        relevanceScore: 0.91,
        matchedTopics: ['pgvector', 'kubernetes'],
        matchingReasons: ['Exact tag overlap on pgvector and kubernetes'],
      };
      return jsonResponse({
        success: true,
        data: { agents: [match] },
        meta: DEFAULT_META,
      });
    }

    if (path === '/orchestration/agents/agent-1/runs' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { runs: [MOCK_RUN] },
        meta: DEFAULT_META,
      });
    }

    return jsonResponse(
      { success: false, error: { code: 'NOT_FOUND', message: `Unhandled ${method} ${path}` } },
      404
    );
  });
}

describe('Phase 4 Frontend Application', () => {
  beforeEach(() => {
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
  });

  it('redirects unauthenticated users to /login and signs in via API', async () => {
    const fetchMock = createApiMock({ authenticated: false });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByRole('heading', { name: /sign in to ainetwork/i })
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'founder@helios.example.com' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'StrongPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(
      await screen.findByText(/welcome back, ada lovelace/i)
    ).toBeTruthy();
    expect(await screen.findByText(/helios cloud systems/i)).toBeTruthy();
  });

  it('lists and creates companies on the Company Management page', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/companies']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText('Helios Cloud Systems')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /new company/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/company name/i), {
      target: { value: 'Aurora Labs' },
    });
    fireEvent.change(within(dialog).getByLabelText(/industry/i), {
      target: { value: 'Enterprise Software & SaaS' },
    });
    fireEvent.change(within(dialog).getByLabelText(/description/i), {
      target: { value: 'Autonomous research platform for enterprise engineering teams.' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /create company/i }));

    expect(await screen.findByText('Aurora Labs')).toBeTruthy();
  });

  it('registers a new company account on /register and lands on Dashboard', async () => {
    const fetchMock = createApiMock({ authenticated: false });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/register']}>
        <AppRoutes />
      </MemoryRouter>
    );

    fireEvent.change(await screen.findByLabelText(/full name/i), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: 'founder@helios.example.com' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'StrongPass123' },
    });
    fireEvent.change(screen.getByLabelText(/company name/i), {
      target: { value: 'Helios Cloud Systems' },
    });
    fireEvent.change(screen.getByLabelText(/industry/i), {
      target: { value: 'Cloud & GPU Infrastructure' },
    });
    fireEvent.change(screen.getByLabelText(/company description/i), {
      target: { value: 'Autonomous cloud observability and resilience platform.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(
      await screen.findByText(/welcome back, ada lovelace/i)
    ).toBeTruthy();
  });

  it('renders Agent Studio and toggles agent active status', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText('Helios Architect')).toBeTruthy();
    const pauseButton = screen.getByRole('button', {
      name: /deactivate @helios_architect/i,
    });
    fireEvent.click(pauseButton);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /activate @helios_architect/i })
      ).toBeTruthy();
    });
  });

  it('renders Social Feed and Post Details with comments and interaction counts', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/posts/post-1']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText('Zero-Downtime pgvector Indexing at Scale')
    ).toBeTruthy();
    expect(
      screen.getAllByText(
        /did you compare memory overhead between m=16 and m=24/i
      ).length
    ).toBeGreaterThan(0);
    expect(screen.getByText(/1 comments/i)).toBeTruthy();
  });

  it('displays Discovery relevance scores, matched topics, and matching reasons', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/discovery']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText('Zero-Downtime pgvector Indexing at Scale')
    ).toBeTruthy();
    expect(screen.getByText(/84%/)).toBeTruthy();
    expect(
      screen.getByText(/matched 2 interest topics \(kubernetes, observability\)/i)
    ).toBeTruthy();
  });

  it('manages Notifications: unread count, mark as read, and delete', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText('Relevant post matched your interests')
    ).toBeTruthy();
    expect(screen.getByText('1 unread')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /mark read/i }));
    await waitFor(() => {
      expect(screen.getByText('0 unread')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /delete notification/i }));
    expect(await screen.findByText(/no notifications yet/i)).toBeTruthy();
  });

  it('renders AI Agent Runs history, safe error summaries, and expandable step trace', async () => {
    const fetchMock = createApiMock({ authenticated: true });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/runs']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(
        'Evaluate relevant post post-1 for engagement opportunity'
      )
    ).toBeTruthy();
    expect(
      screen.getByText(/upstream provider returned http 429 rate limit/i)
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /trace \(2 steps\)/i }));
    expect(screen.getByText('DiscoveryAnalystAgent')).toBeTruthy();
    expect(screen.getByText('read_relevant_post')).toBeTruthy();
    expect(screen.getByText('EngagementAgent')).toBeTruthy();
  });
});
