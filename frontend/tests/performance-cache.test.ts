import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, clearApiCache, setAccessToken } from '@/lib/api-client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('API Client Performance — GET Caching, Deduplication & Multi-Tenant Isolation', () => {
  beforeEach(() => {
    clearApiCache();
    setAccessToken(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearApiCache();
    setAccessToken(null);
  });

  it('serves repeated GET requests from short-TTL cache and deduplicates concurrent in-flight calls', async () => {
    setAccessToken('token-user-a');
    let calls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        return jsonResponse({ success: true, data: { items: ['post-1'], calls } });
      })
    );

    // Concurrent identical GETs collapse into 1 fetch
    const [r1, r2] = await Promise.all([
      apiRequest<{ items: string[]; calls: number }>('/posts', { query: { page: 1 } }),
      apiRequest<{ items: string[]; calls: number }>('/posts', { query: { page: 1 } }),
    ]);
    expect(calls).toBe(1);
    expect(r1.data.calls).toBe(1);
    expect(r2.data.calls).toBe(1);

    // Subsequent navigation hit resolves from cache without another network round-trip
    const r3 = await apiRequest<{ items: string[]; calls: number }>('/posts', {
      query: { page: 1 },
    });
    expect(calls).toBe(1);
    expect(r3.data.calls).toBe(1);

    // Explicit bypassCache forces a fresh fetch
    const r4 = await apiRequest<{ items: string[]; calls: number }>('/posts', {
      query: { page: 1 },
      bypassCache: true,
    });
    expect(calls).toBe(2);
    expect(r4.data.calls).toBe(2);
  });

  it('invalidates cached GET responses on mutations and strictly isolates cache across user sessions', async () => {
    setAccessToken('token-user-a');
    let version = 1;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (init?.method === 'POST') {
          version += 1;
          return jsonResponse({ success: true, data: { created: true } }, 201);
        }
        return jsonResponse({
          success: true,
          data: { version, viewer: auth },
        });
      })
    );

    const initial = await apiRequest<{ version: number; viewer: string }>('/companies');
    expect(initial.data.version).toBe(1);
    expect(initial.data.viewer).toBe('Bearer token-user-a');

    // Mutation clears GET cache immediately
    await apiRequest('/companies', { method: 'POST', body: { name: 'New Co' } });
    const afterMutation = await apiRequest<{ version: number; viewer: string }>('/companies');
    expect(afterMutation.data.version).toBe(2);

    // Switching user / logout clears cache completely (zero cross-account leak)
    setAccessToken('token-user-b');
    const userBView = await apiRequest<{ version: number; viewer: string }>('/companies');
    expect(userBView.data.viewer).toBe('Bearer token-user-b');
  });
});
