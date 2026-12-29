const express = require('express');
const { z } = require('zod');
const { requireAuth } = require('../middleware/auth');
const { requireIdempotencyKey } = require('../middleware/idempotencyKey');
const { AppError, sendSuccess } = require('../errors');
const { MIN_AMOUNT_KOBO, MAX_AMOUNT_KOBO } = require('../lib/money');
const { executeTransfer } = require('../services/transferService');
const { getTransferStatus } = require('../services/statusService');

const router = express.Router();

const uuidSchema = z.string().uuid();

// .strict() rejects any unknown fields, including sender_wallet_id or user_id
const transferBodySchema = z
  .object({
    recipient_wallet_number: z.string().trim().min(1, 'Recipient wallet number is required.'),
    amount: z
      .number({ invalid_type_error: 'Amount must be an integer number of kobo.' })
      .int('Amount must be an integer number of kobo.')
      .min(MIN_AMOUNT_KOBO, `Minimum transfer is ${MIN_AMOUNT_KOBO} kobo (₦1.00).`)
      .max(MAX_AMOUNT_KOBO, `Maximum transfer is ${MAX_AMOUNT_KOBO} kobo (₦500,000.00).`),
    currency: z.literal('NGN', {
      errorMap: () => ({ message: 'Currency must be NGN.' }),
    }),
    narration: z.string().max(100, 'Narration must be at most 100 characters.').optional(),
  })
  .strict();

router.post('/', requireAuth, requireIdempotencyKey, async (req, res, next) => {
  try {
    const parsed = transferBodySchema.safeParse(req.body);
    if (!parsed.success) {
      const flat = parsed.error.flatten();
      const details = { ...flat.fieldErrors };
      if (flat.formErrors.length > 0) {
        details.body = flat.formErrors;
      }
      return next(
        new AppError(400, 'VALIDATION_ERROR', 'Transfer request validation failed.', details)
      );
    }

    const rawSim = req.headers['x-simulate-failure'];
    const simulateFailure =
      typeof rawSim === 'string' ? rawSim.trim().toLowerCase() : null;

    const result = await executeTransfer({
      userId: req.user.id,
      idempotencyKey: req.idempotencyKey,
      payload: parsed.data,
      simulateFailure,
    });

    if (result.rawBody) {
      for (const [k, v] of Object.entries(result.headers || {})) {
        res.setHeader(k, v);
      }
      return res.status(result.statusCode).json(result.rawBody);
    }

    return sendSuccess(res, result.data, result.statusCode, result.headers);
  } catch (err) {
    return next(err);
  }
});

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const transactionId =
      typeof req.query.transaction_id === 'string' ? req.query.transaction_id.trim() : '';
    const reference =
      typeof req.query.reference === 'string' ? req.query.reference.trim() : '';
    const idempotencyKey =
      typeof req.query.idempotency_key === 'string' ? req.query.idempotency_key.trim() : '';

    const providedCount = [transactionId, reference, idempotencyKey].filter(Boolean).length;
    if (providedCount !== 1) {
      return next(
        new AppError(
          400,
          'VALIDATION_ERROR',
          'Provide exactly one of transaction_id, reference, or idempotency_key.',
          { query: 'Exactly one lookup parameter is required.' }
        )
      );
    }

    if (transactionId && !uuidSchema.safeParse(transactionId).success) {
      return next(new AppError(404, 'NOT_FOUND', 'Transfer not found.'));
    }
    if (idempotencyKey && !uuidSchema.safeParse(idempotencyKey).success) {
      return next(new AppError(404, 'NOT_FOUND', 'Transfer not found.'));
    }

    const status = await getTransferStatus({
      userId: req.user.id,
      transactionId: transactionId || null,
      reference: reference || null,
      idempotencyKey: idempotencyKey || null,
    });

    if (!status) {
      return next(new AppError(404, 'NOT_FOUND', 'Transfer not found.'));
    }

    return sendSuccess(res, status);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
