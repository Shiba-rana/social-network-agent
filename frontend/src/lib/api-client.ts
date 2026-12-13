import type { ApiErrorEnvelope, ApiSuccessEnvelope, PaginationMeta } from '@/types/api';

const DEFAULT_PRODUCTION_API_BASE_URL = '/api/v1';
const VERCEL_PROXY_UPSTREAM_ORIGIN = 'https://social-network-agent.onrender.com';

let apiBaseUrlOverrideForTesting: string | null = null;

export function setApiBaseUrlForTesting(baseUrl: string | null): void {
  apiBaseUrlOverrideForTesting = baseUrl
    ? baseUrl.trim().replace(/\/+$/, '')
    : null;
}

export interface ResolveApiBaseUrlOptions {
  configuredApiBaseUrl?: string;
  isDev?: boolean;
  isTest?: boolean;
  isProd?: boolean;
  hostname?: string;
}

export function resolveApiBaseUrl(options?: ResolveApiBaseUrlOptions): string {
  if (!options && apiBaseUrlOverrideForTesting) {
    return apiBaseUrlOverrideForTesting;
  }

  const raw = (
    options?.configuredApiBaseUrl ??
    import.meta.env.VITE_API_BASE_URL ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');

  const isDev = options?.isDev ?? import.meta.env.DEV;
  const isTest = options?.isTest ?? import.meta.env.MODE === 'test';
  const isProd = options?.isProd ?? import.meta.env.PROD;
  const hostname =
    options?.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '');

  // On Vercel production deployments, enforce the same-origin /api/v1 proxy even
  // if a legacy cross-origin Render URL is still set in Vercel environment variables,
  // preventing third-party cookie blocking on refresh-token requests.
  if (
    isProd &&
    !isDev &&
    !isTest &&
    hostname.endsWith('.vercel.app') &&
    raw.startsWith(VERCEL_PROXY_UPSTREAM_ORIGIN)
  ) {
    return DEFAULT_PRODUCTION_API_BASE_URL;
  }

  if (raw) {
    return raw;
  }

  if (isDev || isTest) {
    return 'http://localhost:4000/api/v1';
  }

  return DEFAULT_PRODUCTION_API_BASE_URL;
}

function getApiBaseUrl(): string {
  return resolveApiBaseUrl();
}

export interface ValidationErrorDetail {
  path?: string;
  field?: string;
  issue?: string;
  message: string;
  expected?: string;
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

/**
 * Extracts per-field validation error messages from a structured backend VALIDATION_ERROR.
 */
export function extractValidationFieldErrors(
  err: unknown,
  fieldKeyMap: Record<string, string> = {}
): Record<string, string> {
  if (!(err instanceof ApiClientError) || !Array.isArray(err.details)) {
    return {};
  }

  const fieldErrors: Record<string, string> = {};
  for (const raw of err.details) {
    if (!raw || typeof raw !== 'object') continue;
    const detail = raw as Partial<ValidationErrorDetail>;
    if (typeof detail.message !== 'string' || !detail.message.trim()) continue;
    const baseField =
      (typeof detail.field === 'string' && detail.field.trim()) ||
      (typeof detail.path === 'string' ? detail.path.split('.')[0] : '') ||
      'form';
    const mappedKey = fieldKeyMap[baseField] ?? baseField;
    if (!fieldErrors[mappedKey]) {
      fieldErrors[mappedKey] = detail.expected
        ? `${detail.message} (${detail.expected})`
        : detail.message;
    }
  }
  return fieldErrors;
}

/**
 * Formats an ApiClientError into a specific, user-actionable error string.
 * Surfaces structured field validation details instead of generic "Request validation failed".
 */
export function formatApiErrorMessage(
  err: unknown,
  fallback: string,
  fieldLabels: Record<string, string> = {}
): string {
  if (!(err instanceof ApiClientError)) {
    return fallback;
  }

  if (Array.isArray(err.details) && err.details.length > 0) {
    const parts: string[] = [];
    for (const raw of err.details) {
      if (!raw || typeof raw !== 'object') continue;
      const detail = raw as Partial<ValidationErrorDetail>;
      if (typeof detail.message !== 'string' || !detail.message.trim()) continue;
      const baseField =
        (typeof detail.field === 'string' && detail.field.trim()) ||
        (typeof detail.path === 'string' ? detail.path.split('.')[0] : '');
      const label = baseField ? fieldLabels[baseField] : undefined;
      parts.push(label ? `${label}: ${detail.message}` : detail.message);
      if (parts.length >= 3) break;
    }
    if (parts.length > 0) {
      return parts.join(' • ');
    }
  }

  return err.message || fallback;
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

export function buildApiUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>,
  baseUrlOverride?: string
): string {
  const baseUrl = (baseUrlOverride ?? getApiBaseUrl()).trim().replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const combined = `${baseUrl}${normalizedPath}`;
  const isAbsolute = /^https?:\/\//i.test(combined);
  const originBase =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
  const url = isAbsolute ? new URL(combined) : new URL(combined, originBase);

  if (query) {
    const entries = Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, value] of entries) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  return isAbsolute ? url.toString() : `${url.pathname}${url.search}`;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  return buildApiUrl(path, query);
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
