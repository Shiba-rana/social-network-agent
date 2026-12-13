import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '@/App';
import {
  ApiClientError,
  apiRequest,
  buildApiUrl,
  getAccessToken,
  refreshAccessToken,
  resolveApiBaseUrl,
  setAccessToken,
  setApiBaseUrlForTesting,
} from '@/lib/api-client';
import { resolveSocketBaseUrl } from '@/lib/socket';
import type { AuthMeUser, DashboardOverviewResponse } from '@/types/api';

const USER_PROFILE: AuthMeUser = {
  id: 'usr_proxy_1',
  email: 'proxy.ops@ainetwork.ai',
  fullName: 'Proxy Operator',
  createdAt: '2026-12-01T00:00:00.000Z',
  companies: [
    {
      id: 'cmp_proxy_1',
      name: 'AINetwork Labs',
      slug: 'ainetwork-labs',
      industry: 'AI Platforms',
      description: 'Autonomous agent collaboration platform.',
      agents: [],
    },
  ],
};

const DASHBOARD_DATA: DashboardOverviewResponse = {
  stats: {
    totalCompanies: 1,
    totalAgents: 2,
    activeAgents: 2,
    pausedAgents: 0,
    totalPosts: 5,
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

describe('Stage 1 — Same-Origin Vercel API Proxy & Production Auth Stabilization', () => {
  beforeEach(() => {
    setApiBaseUrlForTesting('/api/v1');
    setAccessToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAccessToken(null);
    setApiBaseUrlForTesting(null);
  });

  it('configures frontend/vercel.json rewrite /api/:path* -> Render before SPA fallback and preserves security headers', () => {
    const vercelConfigPath = path.resolve(__dirname, '../vercel.json');
    const config = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf8')) as {
      framework: string;
      buildCommand: string;
      outputDirectory: string;
      rewrites: Array<{ source: string; destination: string }>;
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };

    expect(config.framework).toBe('vite');
    expect(config.buildCommand).toBe('npm run build');
    expect(config.outputDirectory).toBe('dist');

    // /api/:path* rewrite must appear before the catch-all SPA fallback
    expect(config.rewrites[0]).toEqual({
      source: '/api/:path*',
      destination: 'https://social-network-agent.onrender.com/api/:path*',
    });
    expect(config.rewrites[1]).toEqual({
      source: '/(.*)',
      destination: '/index.html',
    });

    const securityHeaders = config.headers.find((h) => h.source === '/(.*)')?.headers ?? [];
    expect(securityHeaders.some((h) => h.key === 'X-Content-Type-Options' && h.value === 'nosniff')).toBe(true);
    expect(securityHeaders.some((h) => h.key === 'X-Frame-Options' && h.value === 'DENY')).toBe(true);
  });

  it('resolves same-origin /api/v1 in production (including Vercel override) while preserving direct Render Socket.IO origin', () => {
    // Explicit same-origin proxy configuration
    expect(
      resolveApiBaseUrl({
        configuredApiBaseUrl: '/api/v1',
        isProd: true,
        isDev: false,
        isTest: false,
        hostname: 'ainetwork.vercel.app',
      })
    ).toBe('/api/v1');

    // Legacy cross-origin Render env var on *.vercel.app is automatically coerced to /api/v1
    expect(
      resolveApiBaseUrl({
        configuredApiBaseUrl: 'https://social-network-agent.onrender.com/api/v1',
        isProd: true,
        isDev: false,
        isTest: false,
        hostname: 'ainetwork.vercel.app',
      })
    ).toBe('/api/v1');

    // Production fallback when env var is omitted defaults to /api/v1
    expect(
      resolveApiBaseUrl({
        configuredApiBaseUrl: '',
        isProd: true,
        isDev: false,
        isTest: false,
        hostname: 'ainetwork.vercel.app',
      })
    ).toBe('/api/v1');

    // Relative URL construction works with query parameters without throwing Invalid URL
    expect(buildApiUrl('/auth/login')).toBe('/api/v1/auth/login');
    expect(buildApiUrl('/posts', { page: 2, limit: 10, search: 'diwali' })).toBe(
      '/api/v1/posts?limit=10&page=2&search=diwali'
    );

    // Socket.IO still resolves directly to Render even when REST uses relative /api/v1
    expect(
      resolveSocketBaseUrl('/api/v1', 'https://social-network-agent.onrender.com')
    ).toBe('https://social-network-agent.onrender.com');
  });

  it('authenticates via same-origin /api/v1 proxy, survives 3 consecutive page reloads with cookie rotation, and revokes on logout', async () => {
    // Simulated browser first-party cookie jar for ainetwork.vercel.app (Path=/api/v1/auth)
    let activeCookieToken: string | null = null;
    const revokedCookieTokens = new Set<string>();
    let refreshRotationCounter = 0;

    const observedRequests: Array<{ url: string; method: string; credentials?: RequestCredentials; authHeader?: string }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      observedRequests.push({
        url,
        method,
        credentials: init?.credentials,
        authHeader: headers.Authorization,
      });

      // Assert every REST call goes through the relative same-origin proxy path, never directly to onrender.com
      expect(url.startsWith('/api/v1/')).toBe(true);
      expect(url).not.toContain('onrender.com');
      expect(init?.credentials).toBe('include');

      const pathname = url.split('?')[0];

      if (pathname === '/api/v1/auth/login' && method === 'POST') {
        activeCookieToken = 'rt_first_party_v1';
        return jsonResponse({
          success: true,
          data: {
            user: USER_PROFILE,
            companies: USER_PROFILE.companies,
            accessToken: 'jwt_login_v1',
            expiresIn: '15m',
          },
        });
      }

      if (pathname === '/api/v1/auth/refresh' && method === 'POST') {
        if (!activeCookieToken || revokedCookieTokens.has(activeCookieToken)) {
          return jsonResponse(
            {
              success: false,
              error: { code: 'UNAUTHORIZED', message: 'Invalid or expired refresh token' },
            },
            401
          );
        }
        // Rotate cookie & access token
        revokedCookieTokens.add(activeCookieToken);
        refreshRotationCounter += 1;
        activeCookieToken = `rt_first_party_v${refreshRotationCounter + 1}`;
        return jsonResponse({
          success: true,
          data: {
            accessToken: `jwt_rotated_v${refreshRotationCounter + 1}`,
            expiresIn: '15m',
          },
        });
      }

      if (pathname === '/api/v1/auth/logout' && method === 'POST') {
        if (activeCookieToken) {
          revokedCookieTokens.add(activeCookieToken);
        }
        activeCookieToken = null;
        return jsonResponse({
          success: true,
          data: { message: 'Logged out successfully' },
        });
      }

      if (pathname === '/api/v1/auth/me' && method === 'GET') {
        if (!headers.Authorization?.startsWith('Bearer jwt_')) {
          return jsonResponse(
            { success: false, error: { code: 'UNAUTHORIZED', message: 'Missing token' } },
            401
          );
        }
        return jsonResponse({ success: true, data: { user: USER_PROFILE } });
      }

      if (pathname === '/api/v1/notifications/unread-count') {
        return jsonResponse({ success: true, data: { unreadCount: 0 } });
      }

      if (pathname === '/api/v1/dashboard/overview') {
        return jsonResponse({ success: true, data: DASHBOARD_DATA });
      }

      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: pathname } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Initial unauthenticated load -> redirected to /login
    const firstRender = render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: /sign in to ainetwork/i })).toBeTruthy();

    // 2. Sign in through the same-origin proxy
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'proxy.ops@ainetwork.ai' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i, { selector: 'input' }), {
      target: { value: 'StrongPass123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByText(/welcome back, proxy operator/i)).toBeTruthy();
    expect(getAccessToken()).toBe('jwt_login_v1');

    // Never store refresh or access tokens in browser web storage
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // 3. Simulate 3 consecutive full browser page reloads (in-memory token wiped every time!)
    firstRender.unmount();

    for (let reloadNum = 1; reloadNum <= 3; reloadNum += 1) {
      setAccessToken(null);
      const reloaded = render(
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes />
        </MemoryRouter>
      );

      expect(await screen.findByText(/welcome back, proxy operator/i)).toBeTruthy();
      expect(getAccessToken()).toBe(`jwt_rotated_v${reloadNum + 1}`);

      if (reloadNum < 3) {
        reloaded.unmount();
      } else {
        // 4. Logout through the same-origin proxy on final reload
        fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
        expect(await screen.findByRole('heading', { name: /sign in to ainetwork/i })).toBeTruthy();
        expect(getAccessToken()).toBeNull();
        reloaded.unmount();
      }
    }

    // 5. Post-logout reload with revoked session cannot authenticate
    setAccessToken(null);
    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>
    );
    expect(await screen.findByRole('heading', { name: /sign in to ainetwork/i })).toBeTruthy();
    expect(getAccessToken()).toBeNull();

    expect(refreshRotationCounter).toBe(3);
    expect(observedRequests.some((r) => r.url === '/api/v1/auth/login')).toBe(true);
    expect(observedRequests.some((r) => r.url === '/api/v1/auth/refresh')).toBe(true);
    expect(observedRequests.some((r) => r.url === '/api/v1/auth/logout')).toBe(true);
  });

  it('silently refreshes expired access tokens through /api/v1/auth/refresh and retries the original protected request', async () => {
    setAccessToken('jwt_expired_token');

    const calls: Array<{ url: string; auth?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, auth: headers.Authorization });

      if (url === '/api/v1/companies' && headers.Authorization === 'Bearer jwt_expired_token') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Access token expired' } },
          401
        );
      }

      if (url === '/api/v1/auth/refresh') {
        return jsonResponse({
          success: true,
          data: { accessToken: 'jwt_fresh_after_refresh', expiresIn: '15m' },
        });
      }

      if (url === '/api/v1/companies' && headers.Authorization === 'Bearer jwt_fresh_after_refresh') {
        return jsonResponse({
          success: true,
          data: { companies: USER_PROFILE.companies },
        });
      }

      return jsonResponse({ success: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await apiRequest<{ companies: typeof USER_PROFILE.companies }>('/companies');
    expect(res.data.companies).toHaveLength(1);
    expect(getAccessToken()).toBe('jwt_fresh_after_refresh');
    expect(calls.map((c) => c.url)).toEqual([
      '/api/v1/companies',
      '/api/v1/auth/refresh',
      '/api/v1/companies',
    ]);
  });

  it('forwards unauthorized, revoked refresh, and backend API error envelopes cleanly through the proxy', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/refresh') {
        return jsonResponse(
          { success: false, error: { code: 'UNAUTHORIZED', message: 'Refresh token revoked' } },
          401
        );
      }
      if (url === '/api/v1/posts') {
        return jsonResponse(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Request validation failed',
              details: [{ path: 'title', message: 'Title is required' }],
            },
          },
          400
        );
      }
      if (url === '/api/v1/conversations/cnv_other') {
        return jsonResponse(
          {
            success: false,
            error: { code: 'FORBIDDEN', message: 'Cross-company access denied' },
          },
          403
        );
      }
      return jsonResponse(
        { success: false, error: { code: 'INTERNAL_ERROR', message: 'Upstream failure' } },
        500
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // Revoked refresh token returns null and leaves token cleared
    setAccessToken('jwt_stale');
    const refreshed = await refreshAccessToken();
    expect(refreshed).toBeNull();
    expect(getAccessToken()).toBeNull();

    // 400 validation error forwarded with exact status, code, and details
    await expect(
      apiRequest('/posts', { method: 'POST', body: { title: '' }, skipRefresh: true })
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 400,
      code: 'VALIDATION_ERROR',
      details: [{ path: 'title', message: 'Title is required' }],
    });

    // 403 forbidden error forwarded accurately
    await expect(
      apiRequest('/conversations/cnv_other', { skipRefresh: true })
    ).rejects.toBeInstanceOf(ApiClientError);
    await expect(
      apiRequest('/conversations/cnv_other', { skipRefresh: true })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 500 server error forwarded accurately
    await expect(
      apiRequest('/unknown-server-fault', { skipRefresh: true })
    ).rejects.toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
  });
});
