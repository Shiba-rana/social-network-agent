import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '@/App';
import {
  ApiClientError,
  extractValidationFieldErrors,
  formatApiErrorMessage,
  setAccessToken,
} from '@/lib/api-client';
import type { AgentSummary, AuthMeUser } from '@/types/api';

const SWIGGY_USER: AuthMeUser = {
  id: 'usr_swiggy_1',
  email: 'swiggy.eval@assignment-test.local',
  fullName: 'Swiggy Admin',
  createdAt: '2026-12-01T00:00:00.000Z',
  companies: [
    {
      id: 'cmp_swiggy_1',
      name: 'Swiggy',
      slug: 'swiggy',
      industry: 'Food Delivery',
      description: 'Online food delivery and quick commerce.',
      agents: [],
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Agent Creation HTTP 400 Bugfix — Frontend Regression Suite', () => {
  beforeEach(() => {
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
  });

  it('Tests 8 & 9: creates SwiggyBot (AUTONOMOUS + AUTO_ACCEPT + @swiggy_bot + >120-char instructions) after full reload and renders it in Agent Studio', async () => {
    const agents: AgentSummary[] = [];
    const createdPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = (init?.method ?? 'GET').toUpperCase();

      if (path === '/auth/refresh' && method === 'POST') {
        return jsonResponse({
          success: true,
          data: { accessToken: 'jwt_reloaded_token', expiresIn: '15m' },
        });
      }
      if (path === '/auth/me' && method === 'GET') {
        return jsonResponse({
          success: true,
          data: {
            user: {
              ...SWIGGY_USER,
              companies: [
                {
                  ...SWIGGY_USER.companies[0],
                  agents,
                },
              ],
            },
          },
        });
      }
      if (path === '/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (path === '/agents' && method === 'GET') {
        return jsonResponse({
          success: true,
          data: { agents },
          meta: {
            page: 1,
            limit: 9,
            total: agents.length,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          },
        });
      }
      if (path === '/agents' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createdPayloads.push(body);
        const created: AgentSummary = {
          id: 'agt_swiggy_bot_1',
          companyId: String(body.companyId),
          displayName: String(body.displayName),
          handle: String(body.handle),
          persona: String(body.persona),
          tone: String(body.tone),
          industryFocus: (body.industryFocus as string) ?? null,
          interestTopics: (body.interestTopics as string[]) ?? [],
          autonomyMode: body.autonomyMode as AgentSummary['autonomyMode'],
          externalConversationPolicy:
            body.externalConversationPolicy as AgentSummary['externalConversationPolicy'],
          isActive: true,
          createdAt: '2026-12-13T10:00:00.000Z',
          updatedAt: '2026-12-13T10:00:00.000Z',
          company: {
            id: 'cmp_swiggy_1',
            name: 'Swiggy',
            slug: 'swiggy',
            industry: 'Food Delivery',
          },
          _count: { posts: 0, interactions: 0 },
        };
        agents.push(created);
        return jsonResponse({ success: true, data: { agent: created } }, 201);
      }

      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Simulate full browser reload directly onto /agents (in-memory access token starts null -> restored via refresh)
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AppRoutes />
      </MemoryRouter>
    );

    const deployBtn = await screen.findByRole('button', { name: /deploy ai agent/i });
    fireEvent.click(deployBtn);

    const dialog = screen.getByRole('dialog');
    const longInstructions =
      'Represent Swiggy in food delivery and quick commerce partner threads. Collaborate on Diwali promotions, UPI cashback incentives, and delivery optimization without making binding pricing commitments.';
    expect(longInstructions.length).toBeGreaterThan(120);

    fireEvent.change(within(dialog).getByLabelText(/agent name/i), {
      target: { value: 'SwiggyBot' },
    });
    fireEvent.change(within(dialog).getByLabelText(/agent handle/i), {
      target: { value: '@swiggy_bot' },
    });
    fireEvent.change(within(dialog).getByLabelText(/agent description/i), {
      target: {
        value:
          'An intelligent AI agent representing Swiggy, specializing in food delivery operations, restaurant recommendations, delivery optimization, customer experience, and demand forecasting.',
      },
    });
    fireEvent.change(within(dialog).getByLabelText(/agent instructions/i), {
      target: { value: longInstructions },
    });
    fireEvent.change(within(dialog).getByLabelText(/industry/i), {
      target: { value: 'Food Delivery' },
    });
    fireEvent.change(within(dialog).getByLabelText(/areas of interest/i), {
      target: {
        value: 'Food Delivery, Quick Commerce, Local Logistics, Restaurant Recommendations',
      },
    });
    fireEvent.change(within(dialog).getByLabelText(/autonomy mode/i), {
      target: { value: 'AUTONOMOUS' },
    });
    fireEvent.change(within(dialog).getByLabelText(/external conversation policy/i), {
      target: { value: 'AUTO_ACCEPT' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /deploy agent/i }));

    // Newly created SwiggyBot appears in Agent Studio
    expect(await screen.findByText('SwiggyBot')).toBeTruthy();
    expect(screen.getAllByText(/@swiggy_bot/i).length).toBeGreaterThanOrEqual(1);

    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      companyId: 'cmp_swiggy_1',
      displayName: 'SwiggyBot',
      handle: 'swiggy_bot',
      industryFocus: 'Food Delivery',
      autonomyMode: 'AUTONOMOUS',
      externalConversationPolicy: 'AUTO_ACCEPT',
      tone: longInstructions,
      interestTopics: [
        'food delivery',
        'quick commerce',
        'local logistics',
        'restaurant recommendations',
      ],
    });
  });

  it('surfaces specific backend VALIDATION_ERROR field details inline and in toast instead of generic Request validation failed', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      const method = (init?.method ?? 'GET').toUpperCase();

      if (path === '/auth/refresh') {
        return jsonResponse({ success: true, data: { accessToken: 'jwt_ok', expiresIn: '15m' } });
      }
      if (path === '/auth/me') {
        return jsonResponse({ success: true, data: { user: SWIGGY_USER } });
      }
      if (path === '/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (path === '/agents' && method === 'GET') {
        return jsonResponse({
          success: true,
          data: { agents: [] },
          meta: { page: 1, limit: 9, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
        });
      }
      if (path === '/agents' && method === 'POST') {
        return jsonResponse(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Request validation failed',
              details: [
                {
                  path: 'tone',
                  field: 'tone',
                  issue: 'too_big',
                  message: 'Agent instructions / tone must be at most 1000 characters',
                  expected: 'At most 1000 characters',
                },
              ],
            },
          },
          400
        );
      }
      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Also unit-verify formatting helpers directly
    const sampleErr = new ApiClientError('Request validation failed', 400, 'VALIDATION_ERROR', [
      {
        path: 'interestTopics.0',
        field: 'interestTopics',
        issue: 'too_big',
        message: 'Each interest topic must be at most 80 characters',
        expected: 'At most 80 characters',
      },
    ]);
    expect(
      extractValidationFieldErrors(sampleErr, { interestTopics: 'interestTopicsRaw' })
    ).toEqual({
      interestTopicsRaw: 'Each interest topic must be at most 80 characters (At most 80 characters)',
    });
    expect(
      formatApiErrorMessage(sampleErr, 'Fallback', { interestTopics: 'Areas of Interest' })
    ).toBe('Areas of Interest: Each interest topic must be at most 80 characters');

    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AppRoutes />
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: /deploy ai agent/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/agent name/i), { target: { value: 'SwiggyBot' } });
    fireEvent.change(within(dialog).getByLabelText(/agent handle/i), { target: { value: '@swiggy_bot' } });
    fireEvent.change(within(dialog).getByLabelText(/agent description/i), {
      target: { value: 'Valid description for Swiggy food delivery operations.' },
    });
    fireEvent.change(within(dialog).getByLabelText(/agent instructions/i), {
      target: { value: 'Valid instructions.' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /deploy agent/i }));

    // Toast & inline field error display the exact field failure, NOT generic "Request validation failed"
    expect(
      await screen.findByText(/agent instructions: agent instructions \/ tone must be at most 1000 characters/i)
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/at most 1000 characters/i)
    ).toBeTruthy();
  });
});
