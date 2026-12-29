const { pool } = require('../db');
const config = require('../config');
const { AppError } = require('../errors');
const { hashCanonicalPayload } = require('../lib/hash');
const { generateReference } = require('../lib/reference');

function getSimulationDelayMs() {
  const custom = Number(process.env.FAILURE_SIMULATION_DELAY_MS);
  return Number.isFinite(custom) && custom >= 0 ? custom : 15000;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes an atomic, idempotent double-entry transfer inside ONE PostgreSQL
 * transaction using ONE client from the pool.
 */
async function executeTransfer({
  userId,
  idempotencyKey,
  payload,
  simulateFailure = null,
}) {
  const requestHash = hashCanonicalPayload(payload);
  const activeSimulation = config.isFailureSimulationEnabled()
    ? simulateFailure
    : null;
  const client = await pool.connect();

  let result;

  try {
    await client.query('BEGIN');

    // 1. Atomically claim (user_id, key) using the DB UNIQUE constraint.
    const claimRes = await client.query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, key) DO NOTHING
       RETURNING id`,
      [userId, idempotencyKey, requestHash]
    );

    if (claimRes.rowCount === 0) {
      const existingRes = await client.query(
        `SELECT request_hash, response_status, response_body
         FROM idempotency_keys
         WHERE user_id = $1 AND key = $2`,
        [userId, idempotencyKey]
      );
      await client.query('ROLLBACK');

      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_IN_PROGRESS',
          'A transfer with this idempotency key is currently in progress.'
        );
      }

      if (existing.request_hash !== requestHash) {
        throw new AppError(
          422,
          'IDEMPOTENCY_KEY_MISMATCH',
          'This idempotency key was already used with a different transfer payload.'
        );
      }

      return {
        statusCode: existing.response_status,
        headers: { 'Idempotent-Replayed': 'true' },
        rawBody: existing.response_body,
      };
    }

    const idempotencyRecordId = claimRes.rows[0].id;

    // 2. Find sender wallet from the authenticated user (must be a USER wallet)
    const senderLookup = await client.query(
      `SELECT id FROM wallets WHERE user_id = $1 AND wallet_type = 'USER'`,
      [userId]
    );
    if (senderLookup.rowCount === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Sender wallet not found.');
    }
    const senderWalletId = senderLookup.rows[0].id;

    // 3. Find recipient wallet (must exist and be a USER wallet — never SYSTEM)
    const recipientLookup = await client.query(
      `SELECT id FROM wallets WHERE wallet_number = $1 AND wallet_type = 'USER'`,
      [payload.recipient_wallet_number]
    );
    if (
      recipientLookup.rowCount === 0 ||
      recipientLookup.rows[0].id === senderWalletId
    ) {
      throw new AppError(
        422,
        'INVALID_RECIPIENT',
        'Recipient wallet does not exist or cannot be your own wallet.',
        { recipient_wallet_number: payload.recipient_wallet_number }
      );
    }
    const recipientWalletId = recipientLookup.rows[0].id;

    // 4. Lock both wallets in deterministic id order to prevent races and deadlocks
    const locked = await client.query(
      `SELECT id, balance
       FROM wallets
       WHERE id IN ($1, $2)
       ORDER BY id ASC
       FOR UPDATE`,
      [senderWalletId, recipientWalletId]
    );
    const senderWallet = locked.rows.find((w) => w.id === senderWalletId);

    // 5. Check sender balance inside the transaction
    if (BigInt(senderWallet.balance) < BigInt(payload.amount)) {
      throw new AppError(
        422,
        'INSUFFICIENT_FUNDS',
        'Insufficient balance to complete this transfer.',
        {
          available_balance: Number(senderWallet.balance),
          required_amount: payload.amount,
        }
      );
    }

    // 6. Insert transaction as PENDING, then update to PROCESSING
    const reference = generateReference();
    const txInsert = await client.query(
      `INSERT INTO transactions (
         reference, type, sender_wallet_id, recipient_wallet_id,
         amount, total_debit, currency, status, narration
       )
       VALUES ($1, 'TRANSFER', $2, $3, $4, $4, $5, 'PENDING', $6)
       RETURNING id`,
      [
        reference,
        senderWalletId,
        recipientWalletId,
        payload.amount,
        payload.currency,
        payload.narration ?? null,
      ]
    );
    const txId = txInsert.rows[0].id;

    await client.query(
      `UPDATE transactions SET status = 'PROCESSING', updated_at = NOW() WHERE id = $1`,
      [txId]
    );

    // 7. Write DEBIT ledger entry for sender
    await client.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount)
       VALUES ($1, $2, 'DEBIT', $3)`,
      [txId, senderWalletId, payload.amount]
    );

    // Dev-only failure simulation point: throw after DEBIT, before CREDIT -> full ROLLBACK
    if (activeSimulation === 'mid-transaction') {
      throw new Error('Simulated mid-transaction failure after DEBIT entry');
    }

    // 8. Write CREDIT ledger entry for recipient
    await client.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount)
       VALUES ($1, $2, 'CREDIT', $3)`,
      [txId, recipientWalletId, payload.amount]
    );

    // 9. Update both stored balances with the exact same amount
    await client.query(
      'UPDATE wallets SET balance = balance - $1 WHERE id = $2',
      [payload.amount, senderWalletId]
    );
    await client.query(
      'UPDATE wallets SET balance = balance + $1 WHERE id = $2',
      [payload.amount, recipientWalletId]
    );

    // 10. Mark transaction SUCCESSFUL and save response on the idempotency key row
    const finalRes = await client.query(
      `UPDATE transactions
       SET status = 'SUCCESSFUL', updated_at = NOW()
       WHERE id = $1
       RETURNING id, reference, status, amount, total_debit, created_at`,
      [txId]
    );
    const tx = finalRes.rows[0];

    const responseData = {
      transaction_id: tx.id,
      reference: tx.reference,
      status: tx.status,
      amount: Number(tx.amount),
      total_debit: Number(tx.total_debit),
      created_at: tx.created_at,
    };
    const responseBody = { data: responseData, error: null };

    await client.query(
      `UPDATE idempotency_keys
       SET transaction_id = $1,
           response_status = $2,
           response_body = $3
       WHERE id = $4`,
      [tx.id, 200, responseBody, idempotencyRecordId]
    );

    // 11. Commit everything atomically
    await client.query('COMMIT');

    result = {
      statusCode: 200,
      headers: {},
      data: responseData,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Dev-only failure simulation: wait after COMMIT so client times out while transfer succeeded
  if (activeSimulation === 'delay-after-commit') {
    await sleep(getSimulationDelayMs());
  }

  return result;
}

module.exports = { executeTransfer };
