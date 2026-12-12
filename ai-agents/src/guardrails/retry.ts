import {
  AIAbortedError,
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

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AIAbortedError('AI execution cancelled before retry backoff'));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AIAbortedError('AI execution cancelled during retry backoff'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes an async AI operation with an AbortController execution timeout,
 * optional caller cancellation signal, and exponential backoff retries strictly
 * for safe transient failures.
 */
export async function executeWithRetryAndTimeout<T>(
  fn: (abortSignal: AbortSignal) => Promise<T>,
  options: {
    timeoutMs: number;
    maxRetries: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
    onRetry?: (attempt: number, error: AIError) => void;
  }
): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? 150;
  const externalSignal = options.signal;
  let lastError: AIError | null = null;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    if (externalSignal?.aborted) {
      throw new AIAbortedError('AI execution cancelled by caller');
    }

    const controller = new AbortController();
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let onExternalAbort: (() => void) | undefined;

    const racePromises: Array<Promise<T>> = [];

    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => {
        controller.abort();
        reject(new AITimeoutError(options.timeoutMs));
      }, options.timeoutMs);
      if (typeof timerId.unref === 'function') {
        timerId.unref();
      }
    });

    if (externalSignal) {
      const abortPromise = new Promise<never>((_, reject) => {
        onExternalAbort = () => {
          controller.abort();
          reject(new AIAbortedError('AI execution cancelled by caller'));
        };
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      });
      racePromises.push(abortPromise);
    }

    racePromises.push(fn(controller.signal), timeoutPromise);

    try {
      const result = await Promise.race(racePromises);
      if (timerId) clearTimeout(timerId);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      return result;
    } catch (err) {
      if (timerId) clearTimeout(timerId);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }

      if (externalSignal?.aborted && !(err instanceof AIAbortedError)) {
        throw new AIAbortedError('AI execution cancelled by caller', err);
      }

      const classified = classifyAIError(err);
      lastError = classified;

      const canRetry = classified.retryable && attempt < options.maxRetries;
      if (!canRetry) {
        throw classified;
      }

      options.onRetry?.(attempt + 1, classified);
      await delay(baseDelayMs * 2 ** attempt, externalSignal);
    }
  }

  throw lastError ?? new AIProviderError('AI execution failed');
}
