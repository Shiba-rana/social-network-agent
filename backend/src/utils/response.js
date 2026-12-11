/**
 * Sends a standardized JSON success envelope.
 * @param {import('express').Response} res
 * @param {unknown} data
 * @param {number} [statusCode]
 * @param {Record<string, unknown>} [meta]
 */
export function sendSuccess(res, data, statusCode = 200, meta) {
  const payload = {
    success: true,
    data,
    ...(meta ? { meta } : {}),
  };

  return res.status(statusCode).json(payload);
}
