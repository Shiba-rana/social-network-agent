import { ZodError } from 'zod';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/errors.js';

function formatExpectedConstraint(issue) {
  if (!issue || typeof issue !== 'object') return undefined;
  if (issue.code === 'too_big' && typeof issue.maximum === 'number') {
    const unit = issue.origin === 'array' ? 'items' : 'characters';
    return `At most ${issue.maximum} ${unit}`;
  }
  if (issue.code === 'too_small' && typeof issue.minimum === 'number') {
    const unit = issue.origin === 'array' ? 'items' : 'characters';
    return `At least ${issue.minimum} ${unit}`;
  }
  if (issue.code === 'invalid_value' && Array.isArray(issue.values)) {
    return `One of: ${issue.values.join(', ')}`;
  }
  if (issue.code === 'invalid_type' && issue.expected) {
    return `Expected ${issue.expected}`;
  }
  return undefined;
}

export function errorMiddleware(err, req, res, _next) {
  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => {
      const pathStr = issue.path.join('.');
      const field = issue.path.length > 0 ? String(issue.path[0]) : 'body';
      const expected = formatExpectedConstraint(issue);
      return {
        path: pathStr,
        field,
        issue: issue.code,
        message: issue.message,
        ...(expected ? { expected } : {}),
      };
    });

    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details,
      },
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_JSON',
        message: 'Request body contains malformed JSON',
      },
    });
  }

  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds the allowed size limit',
      },
    });
  }

  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error(err.message, {
        code: err.code,
        method: req.method,
        path: req.originalUrl,
        error: err,
      });
    }

    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
  }

  logger.error('Unhandled server error', {
    method: req.method,
    path: req.originalUrl,
    error: err,
  });

  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred',
    },
  });
}
