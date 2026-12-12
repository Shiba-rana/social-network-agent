import type { ApiErrorEnvelope, ApiSuccessEnvelope, PaginationMeta } from '@/types/api';

const CONFIGURED_API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim().replace(
  /\/+$/,
  ''
);

function getApiBaseUrl(): string {
  if (CONFIGURED_API_BASE_URL) {
    return CONFIGURED_API_BASE_URL;
  }
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
    return 'http://localhost:4000/api/v1';
  }
  throw new ApiClientError(
    'VITE_API_BASE_URL is not configured for this production deployment.',
    0,
    'CONFIGURATION_ERROR'
  );
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let inMemoryAccessToken: string | null = null;
let refreshInFlight: Promise<string | null> | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

// Short-TTL, session-scoped GET response cache & in-flight deduplication.
// Strictly cleared on login/logout/token change and invalidated on every mutation
// so user-specific data is never leaked across accounts or served stale after writes.
const DEFAULT_GET_CACHE_TTL_MS = 20_000;
const MAX_CACHE_ENTRIES = 100;

interface CacheEntry {
  result: ApiResult<unknown>;
  expiresAt: number;
}

const getResponseCache = new Map<string, CacheEntry>();
const inFlightGetRequests = new Map<string, Promise<ApiResult<unknown>>>();

export function clearApiCache(): void {
  getResponseCache.clear();
  inFlightGetRequests.clear();
}

function getCachedEntry<T>(key: string): ApiResult<T> | null {
  const entry = getResponseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    getResponseCache.delete(key);
    return null;
  }
  return entry.result as ApiResult<T>;
}

function setCachedEntry<T>(key: string, result: ApiResult<T>, ttlMs: number): void {
  if (ttlMs <= 0) return;
  if (getResponseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = getResponseCache.keys().next().value;
    if (oldestKey !== undefined) {
      getResponseCache.delete(oldestKey);
    }
  }
  getResponseCache.set(key, {
    result,
    expiresAt: Date.now() + ttlMs,
  });
}

export function setAccessToken(token: string | null): void {
  if (token !== inMemoryAccessToken) {
    clearApiCache();
  }
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setOnUnauthorized(handler: (() => void) | null): void {
  onUnauthorizedCallback = handler;
}

/**
 * Single-flight refresh call using the backend's HTTP-only refreshToken cookie.
 */
export async function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const response = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      if (!response.ok) {
        setAccessToken(null);
        return null;
      }

      const payload = (await response.json()) as ApiSuccessEnvelope<{
        accessToken: string;
      }>;
      const nextToken = payload?.data?.accessToken ?? null;
      setAccessToken(nextToken);
      return nextToken;
    } catch {
      setAccessToken(null);
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  skipAuth?: boolean;
  skipRefresh?: boolean;
  signal?: AbortSignal;
  /** Override GET cache TTL in ms (0 disables caching for this call). */
  cacheTtlMs?: number;
  /** Skip cached response and force a fresh network request. */
  bypassCache?: boolean;
}

export interface ApiResult<T> {
  data: T;
  meta?: PaginationMeta;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${getApiBaseUrl()}${normalizedPath}`);

  if (query) {
    const entries = Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, value] of entries) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  return url.toString();
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<ApiResult<T>> {
  const {
    method = 'GET',
    body,
    query,
    skipAuth = false,
    skipRefresh = false,
    signal,
    cacheTtlMs = DEFAULT_GET_CACHE_TTL_MS,
    bypassCache = false,
  } = options;

  const url = buildUrl(path, query);
  const isCacheableGet = method === 'GET' && !skipAuth && cacheTtlMs > 0;
  const cacheKey = isCacheableGet ? `${inMemoryAccessToken ?? 'anon'}:${url}` : null;

  if (cacheKey && !bypassCache) {
    const cached = getCachedEntry<T>(cacheKey);
    if (cached) {
      return cached;
    }

    // Deduplicate concurrent identical GET requests when caller did not supply an AbortSignal
    if (!signal) {
      const existing = inFlightGetRequests.get(cacheKey);
      if (existing) {
        return existing as Promise<ApiResult<T>>;
      }
    }
  }

  const performRequest = async (): Promise<ApiResult<T>> => {
    const execute = async (token: string | null): Promise<Response> => {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };

      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      if (!skipAuth && token) {
        headers.Authorization = `Bearer ${token}`;
      }

      return fetch(url, {
        method,
        headers,
        credentials: 'include',
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
    };

    let response: Response;
    try {
      response = await execute(inMemoryAccessToken);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new ApiClientError(
        'Unable to reach the backend server. Please verify the API is running.',
        0,
        'NETWORK_ERROR'
      );
    }

    // Silent single-flight token refresh on 401 for protected endpoints
    if (response.status === 401 && !skipAuth && !skipRefresh) {
      const nextToken = await refreshAccessToken();
      if (nextToken) {
        response = await execute(nextToken);
        if (response.status === 401) {
          setAccessToken(null);
          onUnauthorizedCallback?.();
        }
      } else {
        onUnauthorizedCallback?.();
      }
    }

    let json: ApiSuccessEnvelope<T> | ApiErrorEnvelope | null = null;
    try {
      json = (await response.json()) as ApiSuccessEnvelope<T> | ApiErrorEnvelope;
    } catch {
      json = null;
    }

    if (!response.ok || !json || !json.success) {
      const errPayload = json && !json.success ? json.error : null;
      throw new ApiClientError(
        errPayload?.message || `Request failed with status ${response.status}`,
        response.status,
        errPayload?.code || 'REQUEST_FAILED',
        errPayload?.details
      );
    }

    const result: ApiResult<T> = {
      data: json.data,
      meta: json.meta,
    };

    if (method !== 'GET') {
      // Any mutation invalidates cached GET responses so lists & counts reflect fresh state
      getResponseCache.clear();
    } else if (cacheKey && inMemoryAccessToken !== null) {
      // Recompute key with current token in case a silent refresh rotated the access token
      const freshKey = `${inMemoryAccessToken}:${url}`;
      setCachedEntry(freshKey, result, cacheTtlMs);
    }

    return result;
  };

  if (cacheKey && !signal && !bypassCache) {
    const promise = performRequest().finally(() => {
      inFlightGetRequests.delete(cacheKey);
    });
    inFlightGetRequests.set(cacheKey, promise as Promise<ApiResult<unknown>>);
    return promise;
  }

  return performRequest();
}
