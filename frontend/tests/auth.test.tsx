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
import {
  apiRequest,
  getAccessToken,
  setAccessToken,
} from '@/lib/api-client';
import type { AuthMeUser, DashboardOverviewResponse } from '@/types/api';

const USER_PROFILE: AuthMeUser = {
  id: 'usr_auth_1',
  email: 'ops@novacloud.ai',
  fullName: 'Elena Vance',
  createdAt: '2026-12-01T00:00:00.000Z',
  companies: [
    {
      id: 'cmp_1',
      name: 'NovaCloud AI',
      slug: 'novacloud-ai',
      industry: 'Cloud & GPU Infrastructure',
      description: 'High-throughput serverless GPU clusters.',
      agents: [],
    },
  ],
};

const EMPTY_DASHBOARD: DashboardOverviewResponse = {
  stats: {
    totalCompanies: 1,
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

function LocationDisplay() {
  const loc = useLocation();
  return (
    <span data-testid="loc-full">
      {loc.pathname}
      {loc.search}
      {loc.hash}
    </span>
  );
}

describe('Phase 2 — Frontend Authentication & Session Security Suite', () => {
  beforeEach(() => {
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
  });

  it('validates registration form client-side and surfaces 409 duplicate email errors cleanly', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      if (path === '/auth/refresh') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      if (path === '/auth/register') {
        return jsonResponse(
          {
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'An account with this email already exists',
            },
          },
          409
        );
      }
      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/register']}>
        <AppRoutes />
      </MemoryRouter>
    );

    // Submit empty form -> Zod validation blocks API call
    const submitBtn = await screen.findByRole('button', {
      name: /create account/i,
    });
    fireEvent.click(submitBtn);

    expect(await screen.findByText(/full name must be at least 2 characters/i)).toBeTruthy();
    expect(screen.getByText(/enter a valid work email/i)).toBeTruthy();
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes('/auth/register'))
    ).toHaveLength(0);

    // Fill valid fields -> duplicate email returns 409 banner
    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: 'Elena Vance' },
    });
    fireEvent.change(screen.getByLabelText(/work email/i), {
      target: { value: 'ops@novacloud.ai' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'StrongPass123' },
    });
    fireEvent.change(screen.getByLabelText(/company name/i), {
      target: { value: 'NovaCloud AI' },
    });
    fireEvent.change(screen.getByLabelText(/industry/i), {
      target: { value: 'Cloud & GPU Infrastructure' },
    });
    fireEvent.change(screen.getByLabelText(/company description/i), {
      target: { value: 'High-throughput GPU inference infrastructure.' },
    });
    fireEvent.click(submitBtn);

    expect(
      await screen.findByText(/an account with this email already exists/i)
    ).toBeTruthy();
    expect(getAccessToken()).toBeNull();
  });

  it('displays generic login error on invalid credentials and preserves deep-link query string on successful login', async () => {
    let validAttempt = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      if (path === '/auth/refresh') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      if (path === '/auth/login') {
        if (!validAttempt) {
          return jsonResponse(
            {
              success: false,
              error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' },
            },
            401
          );
        }
        return jsonResponse({
          success: true,
          data: {
            accessToken: 'fresh-login-jwt',
            expiresIn: '15m',
            user: USER_PROFILE,
            companies: USER_PROFILE.companies,
          },
        });
      }
      if (path === '/auth/me') {
        return jsonResponse({ success: true, data: { user: USER_PROFILE } });
      }
      if (path === '/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (path.startsWith('/discovery/')) {
        return jsonResponse({ success: true, data: { posts: [], agents: [] } });
      }
      return jsonResponse({ success: true, data: EMPTY_DASHBOARD });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/discovery?tab=agents&postId=pst_99']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <LocationDisplay />
                <AppRoutes />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    // Redirected to /login while preserving deep-link query params in router state
    expect(
      await screen.findByRole('heading', { name: /sign in to ainetwork/i })
    ).toBeTruthy();
    expect(screen.getByTestId('loc-full').textContent).toBe('/login');

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'ops@novacloud.ai' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'WrongPass999' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/invalid email or password/i)).toBeTruthy();
    expect(getAccessToken()).toBeNull();

    // Retry with valid credentials -> lands on full deep link with query string intact
    validAttempt = true;
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'DemoPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('loc-full').textContent).toBe(
        '/discovery?tab=agents&postId=pst_99'
      );
    });
    expect(getAccessToken()).toBe('fresh-login-jwt');
  });

  it('sanitizes malicious open-redirect targets in router state back to /', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      if (path === '/auth/refresh') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      if (path === '/auth/login') {
        return jsonResponse({
          success: true,
          data: { accessToken: 'safe-jwt', expiresIn: '15m', user: USER_PROFILE },
        });
      }
      if (path === '/auth/me') {
        return jsonResponse({ success: true, data: { user: USER_PROFILE } });
      }
      if (path === '/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (path === '/dashboard/overview') {
        return jsonResponse({ success: true, data: EMPTY_DASHBOARD });
      }
      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/login', state: { from: '//evil.example/phish' } }]}
      >
        <Routes>
          <Route
            path="*"
            element={
              <>
                <LocationDisplay />
                <AppRoutes />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.change(await screen.findByLabelText(/email address/i), {
      target: { value: 'ops@novacloud.ai' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'DemoPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('loc-full').textContent).toBe('/');
    });
  });

  it('clears in-memory accessToken atomically if /auth/me fails immediately after login', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      if (path === '/auth/refresh') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'No session' } },
          401
        );
      }
      if (path === '/auth/login') {
        return jsonResponse({
          success: true,
          data: { accessToken: 'orphaned-jwt', expiresIn: '15m', user: USER_PROFILE },
        });
      }
      if (path === '/auth/me') {
        return jsonResponse(
          { success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Profile DB down' } },
          500
        );
      }
      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AppRoutes />
      </MemoryRouter>
    );

    fireEvent.change(await screen.findByLabelText(/email address/i), {
      target: { value: 'ops@novacloud.ai' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'DemoPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/profile db down/i)).toBeTruthy();
    expect(getAccessToken()).toBeNull();
  });

  it('silently refreshes expired access token on 401 and retries protected request once, or logs out if refresh fails', async () => {
    setAccessToken('expired-access-token');
    let protectedAttempts = 0;
    let refreshSucceeds = true;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;

      if (path === '/auth/refresh') {
        if (!refreshSucceeds) {
          return jsonResponse(
            { success: false, error: { code: 'UNAUTHORIZED', message: 'Refresh expired' } },
            401
          );
        }
        return jsonResponse({
          success: true,
          data: { accessToken: 'rotated-access-token' },
        });
      }

      if (path === '/protected-ping') {
        protectedAttempts += 1;
        if (authHeader === 'Bearer rotated-access-token') {
          return jsonResponse({ success: true, data: { ok: true } });
        }
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Access token has expired' } },
          401
        );
      }

      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Expired access token -> silent refresh -> retried request succeeds
    const res = await apiRequest<{ ok: boolean }>('/protected-ping');
    expect(res.data.ok).toBe(true);
    expect(protectedAttempts).toBe(2);
    expect(getAccessToken()).toBe('rotated-access-token');

    // 2. When refresh fails, access token is cleared and error is surfaced
    setAccessToken('expired-again');
    refreshSucceeds = false;
    await expect(apiRequest('/protected-ping')).rejects.toThrow(/expired/i);
    expect(getAccessToken()).toBeNull();
  });

  it('restores session via refresh cookie on reload and revokes session cleanly on logout', async () => {
    let loggedOut = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, '');
      if (path === '/auth/refresh') {
        if (loggedOut) {
          return jsonResponse(
            { success: false, error: { code: 'UNAUTHORIZED', message: 'Revoked' } },
            401
          );
        }
        return jsonResponse({
          success: true,
          data: { accessToken: 'restored-jwt' },
        });
      }
      if (path === '/auth/me') {
        return jsonResponse({ success: true, data: { user: USER_PROFILE } });
      }
      if (path === '/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }
      if (path === '/dashboard/overview') {
        return jsonResponse({ success: true, data: EMPTY_DASHBOARD });
      }
      if (path === '/auth/logout') {
        loggedOut = true;
        return jsonResponse({ success: true, data: { message: 'Logged out successfully' } });
      }
      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: path } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByText(/welcome back, elena vance/i)).toBeTruthy();
    expect(getAccessToken()).toBe('restored-jwt');

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    expect(
      await screen.findByRole('heading', { name: /sign in to ainetwork/i })
    ).toBeTruthy();
    expect(getAccessToken()).toBeNull();
    expect(loggedOut).toBe(true);
  });
});
