const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { pool } = require('../db');
const config = require('../config');
const { AppError, sendSuccess } = require('../errors');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const loginSchema = z
  .object({
    email: z.string().trim().email(),
    password: z.string().min(1),
  })
  .strict();

router.post('/login', async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(
        new AppError(
          400,
          'VALIDATION_ERROR',
          'Valid email and password are required.',
          parsed.error.flatten().fieldErrors
        )
      );
    }

    const { email, password } = parsed.data;
    const result = await pool.query(
      `SELECT u.id, u.email, u.full_name, u.password_hash,
              w.wallet_number, w.balance, w.currency
       FROM users u
       JOIN wallets w ON w.user_id = u.id AND w.wallet_type = 'USER'
       WHERE LOWER(u.email) = LOWER($1)`,
      [email]
    );

    if (result.rowCount === 0) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Invalid email or password.'));
    }

    const user = result.rows[0];
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Invalid email or password.'));
    }

    const token = jwt.sign(
      { sub: user.id, email: user.email },
      config.jwtSecret,
      { expiresIn: '1h' }
    );

    return sendSuccess(res, {
      token,
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        wallet_number: user.wallet_number,
        balance: Number(user.balance),
        currency: user.currency,
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.email, u.full_name,
              w.wallet_number, w.balance, w.currency
       FROM users u
       JOIN wallets w ON w.user_id = u.id AND w.wallet_type = 'USER'
       WHERE u.id = $1`,
      [req.user.id]
    );

    if (result.rowCount === 0) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'User account not found.'));
    }

    const user = result.rows[0];
    return sendSuccess(res, {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      wallet_number: user.wallet_number,
      balance: Number(user.balance),
      currency: user.currency,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
