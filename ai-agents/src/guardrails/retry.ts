import {
  AIError,
  AIProviderError,
  AIRateLimitError,
  AITimeoutError,
  AIValidationError,
} from './errors.js';

/**
 * Normalizes arbitrary provider / SDK / Zod errors into typed AIError subclasses,
 * determining whether a failure is safe to retry (transient rate limit / 5xx / network).
 */
export function classifyAIError(err: unknown): AIError {
  if (err instanceof AIError) {
    return err;
  }

  const anyErr = err as Record<string, unknown> | undefined;
  const status =
    typeof anyErr?.statusCode === 'number'
      ? anyErr.statusCode
      : typeof anyErr?.status === 'number'
        ? anyErr.status
        : undefined;
  const name = typeof anyErr?.name === 'string' ? anyErr.name : '';
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown AI error';

  // Schema / JSON / structured-output validation errors are NEVER transient
  if (
    name === 'ZodError' ||
    name === 'AI_NoObjectGeneratedError' ||
    name === 'AI_JSONParseError' ||
    name === 'AI_TypeValidationError' ||
    /schema|validation|invalid json|no object generated/i.test(message)
  ) {
    return new AIValidationError(`Invalid model structured response: ${message}`, err);
  }

  if (status === 429 || /rate limit|resource_exhausted|quota|429/i.test(message)) {
    return new AIRateLimitError('Gemini API rate limit exceeded', err);
  }

  if (name === 'AbortError' || /timed out|timeout|aborted/i.test(message)) {
    return new AITimeoutError(0, err);
  }

  const isTransientStatus = status !== undefined && (status === 408 || status === 500 || status === 502 || status === 503 || status === 504);
  const isTransientNetwork = /ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|temporarily unavailable|overloaded/i.test(
    message
  );

  if (isTransientStatus || isTransientNetwork) {
    return new AIProviderError(`Transient AI provider error: ${message}`, {
      code: 'AI_PROVIDER_TRANSIENT',
      retryable: true,
      statusCode: status ?? 503,
      cause: err,
    });
  }

  return new AIProviderError(`AI provider failure: ${message}`, {
    code: 'AI_PROVIDER_ERROR',
    retryable: false,
    statusCode: status ?? 502,
    cause: err,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  });
}

/**
 * Executes an async AI operation with an AbortController execution timeout and
 * exponential backoff retries strictly for safe transient failures.
 */
export async function executeWithRetryAndTimeout<T>(
  fn: (abortSignal: AbortSignal) => Promise<T>,
  options: {
    timeoutMs: number;
    maxRetries: number;
    baseDelayMs?: number;
    onRetry?: (attempt: number, error: AIError) => void;
  }
): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? 150;
  let lastError: AIError | null = null;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    const controller = new AbortController();
    let timerId: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => {
        controller.abort();
        reject(new AITimeoutError(options.timeoutMs));
      }, options.timeoutMs);
      if (typeof timerId.unref === 'function') {
        timerId.unref();
      }
    });

    try {
      const result = await Promise.race([fn(controller.signal), timeoutPromise]);
      if (timerId) clearTimeout(timerId);
      return result;
    } catch (err) {
      if (timerId) clearTimeout(timerId);
      const classified = classifyAIError(err);
      lastError = classified;

      const canRetry = classified.retryable && attempt < options.maxRetries;
      if (!canRetry) {
        throw classified;
      }

      options.onRetry?.(attempt + 1, classified);
      await delay(baseDelayMs * 2 ** attempt);
    }
  }

  throw lastError ?? new AIProviderError('AI execution failed');
}
