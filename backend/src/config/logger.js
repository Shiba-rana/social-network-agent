const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|apikey|api_key|authorization|database_url|connectionstring)/i;
const DB_URL_CREDENTIAL_PATTERN = /(postgres(?:ql)?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi;

/**
 * Redacts embedded credentials from strings (e.g., PostgreSQL URLs).
 * @param {string} value
 * @returns {string}
 */
export function redactString(value) {
  return value.replace(DB_URL_CREDENTIAL_PATTERN, '$1***:***@');
}

/**
 * Recursively sanitizes log metadata so secrets and DB credentials are never logged.
 * @param {unknown} input
 * @returns {unknown}
 */
export function sanitizeMeta(input) {
  if (input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    return redactString(input);
  }

  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactString(input.message),
      ...(process.env.NODE_ENV !== 'production' && input.stack
        ? { stack: redactString(input.stack) }
        : {}),
    };
  }

  if (Array.isArray(input)) {
    return input.map((item) => sanitizeMeta(item));
  }

  if (typeof input === 'object') {
    const clean = {};
    for (const [key, val] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = sanitizeMeta(val);
      }
    }
    return clean;
  }

  return input;
}

function writeLog(level, message, meta) {
  if (process.env.NODE_ENV === 'test' && level !== 'error') {
    return;
  }

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: redactString(String(message)),
    ...(meta !== undefined ? { meta: sanitizeMeta(meta) } : {}),
  };

  const serialized = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(`${serialized}\n`);
  } else {
    process.stdout.write(`${serialized}\n`);
  }
}

export const logger = {
  info(message, meta) {
    writeLog('info', message, meta);
  },
  warn(message, meta) {
    writeLog('warn', message, meta);
  },
  error(message, meta) {
    writeLog('error', message, meta);
  },
  debug(message, meta) {
    if (process.env.NODE_ENV === 'development') {
      writeLog('debug', message, meta);
    }
  },
};
