export class AIError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly statusCode?: number;

  constructor(
    message: string,
    options: { code: string; retryable?: boolean; statusCode?: number; cause?: unknown }
  ) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.statusCode = options.statusCode;
  }
}

export class AIRateLimitError extends AIError {
  constructor(message = 'AI provider rate limit exceeded', cause?: unknown) {
    super(message, { code: 'AI_RATE_LIMITED', retryable: true, statusCode: 429, cause });
  }
}

export class AIProviderError extends AIError {
  constructor(
    message = 'AI provider execution failed',
    options: { code?: string; retryable?: boolean; statusCode?: number; cause?: unknown } = {}
  ) {
    super(message, {
      code: options.code ?? 'AI_PROVIDER_ERROR',
      retryable: options.retryable ?? false,
      statusCode: options.statusCode,
      cause: options.cause,
    });
  }
}

export class AIValidationError extends AIError {
  constructor(message = 'Model returned an invalid or off-schema response', cause?: unknown) {
    super(message, { code: 'AI_INVALID_RESPONSE', retryable: false, statusCode: 422, cause });
  }
}

export class AITimeoutError extends AIError {
  constructor(timeoutMs: number, cause?: unknown) {
    super(`AI execution timed out after ${timeoutMs}ms`, {
      code: 'AI_TIMEOUT',
      retryable: true,
      statusCode: 504,
      cause,
    });
  }
}

export class AIGuardrailError extends AIError {
  constructor(message: string, code = 'AI_GUARDRAIL_BLOCKED') {
    super(message, { code, retryable: false, statusCode: 400 });
  }
}

export class AIAbortedError extends AIError {
  constructor(message = 'AI execution was cancelled', cause?: unknown) {
    super(message, {
      code: 'CONVERSATION_ABORTED',
      retryable: false,
      statusCode: 499,
      cause,
    });
  }
}
