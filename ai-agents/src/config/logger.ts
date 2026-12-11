const REDACT_KEYS =
  /(apikey|api_key|token|secret|password|authorization|systemprompt|instructions|prompt)/i;

function sanitizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    // Scrub Google AI API keys (AIza...) if ever echoed in provider errors
    return value.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]');
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: String(sanitizeValue(value.message)),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }

  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.test(key)) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = sanitizeValue(val);
      }
    }
    return clean;
  }

  return value;
}

function log(level: 'info' | 'warn' | 'error' | 'debug', message: string, meta?: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'test' && level !== 'error') {
    return;
  }

  const payload = {
    timestamp: new Date().toISOString(),
    component: 'ai-agents',
    level,
    message: String(sanitizeValue(message)),
    ...(meta ? { meta: sanitizeValue(meta) } : {}),
  };

  const line = `${JSON.stringify(payload)}\n`;
  if (level === 'error') {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export const aiLogger = {
  info(message: string, meta?: Record<string, unknown>): void {
    log('info', message, meta);
  },
  warn(message: string, meta?: Record<string, unknown>): void {
    log('warn', message, meta);
  },
  error(message: string, meta?: Record<string, unknown>): void {
    log('error', message, meta);
  },
  debug(message: string, meta?: Record<string, unknown>): void {
    if (process.env.NODE_ENV === 'development') {
      log('debug', message, meta);
    }
  },
};
