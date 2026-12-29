const { z } = require('zod');
const { AppError } = require('../errors');

const uuidSchema = z.string().trim().uuid();

function requireIdempotencyKey(req, _res, next) {
  const raw = req.headers['idempotency-key'];
  const parsed = uuidSchema.safeParse(raw);

  if (!parsed.success) {
    return next(
      new AppError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'A valid UUID Idempotency-Key header is required.',
        { header: 'Idempotency-Key' }
      )
    );
  }

  req.idempotencyKey = parsed.data;
  return next();
}

module.exports = { requireIdempotencyKey };
