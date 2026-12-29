const { pool } = require('../db');

/**
 * Looks up the authoritative status of a transfer from PostgreSQL.
 * - By transaction_id or reference: caller must be sender or recipient.
 * - By idempotency_key: strictly scoped to the caller's own keys.
 * Returns null if not found or caller is not authorized (endpoint returns 404).
 */
async function getTransferStatus({ userId, transactionId, reference, idempotencyKey }) {
  const walletRes = await pool.query(
    `SELECT id FROM wallets WHERE user_id = $1 AND wallet_type = 'USER'`,
    [userId]
  );
  if (walletRes.rowCount === 0) {
    return null;
  }
  const callerWalletId = walletRes.rows[0].id;

  let txRes;

  if (transactionId) {
    txRes = await pool.query(
      `SELECT id, reference, status, amount, total_debit,
              failure_reason, created_at, updated_at
       FROM transactions
       WHERE id = $1
         AND (sender_wallet_id = $2 OR recipient_wallet_id = $2)`,
      [transactionId, callerWalletId]
    );
  } else if (reference) {
    txRes = await pool.query(
      `SELECT id, reference, status, amount, total_debit,
              failure_reason, created_at, updated_at
       FROM transactions
       WHERE reference = $1
         AND (sender_wallet_id = $2 OR recipient_wallet_id = $2)`,
      [reference, callerWalletId]
    );
  } else if (idempotencyKey) {
    txRes = await pool.query(
      `SELECT t.id, t.reference, t.status, t.amount, t.total_debit,
              t.failure_reason, t.created_at, t.updated_at
       FROM idempotency_keys ik
       JOIN transactions t ON t.id = ik.transaction_id
       WHERE ik.user_id = $1
         AND ik.key = $2`,
      [userId, idempotencyKey]
    );
  } else {
    return null;
  }

  if (txRes.rowCount === 0) {
    return null;
  }

  const tx = txRes.rows[0];
  return {
    transaction_id: tx.id,
    reference: tx.reference,
    status: tx.status,
    amount: Number(tx.amount),
    total_debit: Number(tx.total_debit),
    failure_reason: tx.failure_reason,
    created_at: tx.created_at,
    updated_at: tx.updated_at,
  };
}

module.exports = { getTransferStatus };
