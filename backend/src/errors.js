class AppError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function sendSuccess(res, data, statusCode = 200, headers = {}) {
  for (const [k, v] of Object.entries(headers)) {
    res.setHeader(k, v);
  }
  return res.status(statusCode).json({ data, error: null });
}

function sendError(res, statusCode, code, message, details = {}) {
  return res.status(statusCode).json({
    data: null,
    error: { code, message, details },
  });
}

function errorHandler(err, _req, res, _next) {
  if (err && err.type === 'entity.parse.failed') {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Request body contains invalid JSON.');
  }

  if (err instanceof AppError) {
    return sendError(res, err.statusCode, err.code, err.message, err.details);
  }

  // Never leak SQL, stack traces, or internal details
  console.error('Unhandled error:', err && err.message ? err.message : err);
  return sendError(
    res,
    500,
    'INTERNAL_ERROR',
    'An unexpected error occurred while processing the request.'
  );
}

module.exports = { AppError, sendSuccess, sendError, errorHandler };
