import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const { resetDatabase, getTestDatabaseUrl } = require('../db/reset');

const testDbUrl = getTestDatabaseUrl();
let client;

beforeEach(async () => {
  await resetDatabase(testDbUrl, { startDocker: false });
  if (client) {
    await client.end().catch(() => {});
  }
  client = new Client({ connectionString: testDbUrl });
  await client.connect();
});

afterAll(async () => {
  if (client) {
    await client.end().catch(() => {});
  }
});

describe('Stage 1 Database Tests (SET, LED-03, STS-01, IDM-04)', () => {
  it('SET-02 & SET-04: migrations apply from zero and seed balances come from FUNDING ledger entries', async () => {
    const walletsRes = await client.query(`
      SELECT w.wallet_number, w.wallet_type, w.balance, u.email
      FROM wallets w
      LEFT JOIN users u ON u.id = w.user_id
      ORDER BY w.wallet_number
    `);

    expect(walletsRes.rows).toEqual([
      { wallet_number: '0000000000', wallet_type: 'SYSTEM', balance: '-6100000', email: null },
      { wallet_number: '1000000001', wallet_type: 'USER', balance: '5000000', email: 'alice@example.test' },
      { wallet_number: '1000000002', wallet_type: 'USER', balance: '1000000', email: 'bob@example.test' },
      { wallet_number: '1000000003', wallet_type: 'USER', balance: '100000', email: 'mallory@example.test' },
    ]);

    // Each seeded user wallet must be backed by a FUNDING transaction with 1 DEBIT + 1 CREDIT
    const fundingTx = await client.query(
      `SELECT id, reference, type, status, amount FROM transactions ORDER BY reference`
    );
    expect(fundingTx.rowCount).toBe(3);
    for (const tx of fundingTx.rows) {
      expect(tx.type).toBe('FUNDING');
      expect(tx.status).toBe('SUCCESSFUL');
      const entries = await client.query(
        'SELECT direction, amount FROM ledger_entries WHERE transaction_id = $1 ORDER BY direction',
        [tx.id]
      );
      expect(entries.rows).toEqual([
        { direction: 'CREDIT', amount: tx.amount },
        { direction: 'DEBIT', amount: tx.amount },
      ]);
    }

    // Run db/verify.sql statements and assert zero discrepancies
    const verifySql = fs.readFileSync(path.resolve(__dirname, '../db/verify.sql'), 'utf8');
    const statements = verifySql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.split('\n').every((l) => l.trim().startsWith('--') || l.trim() === ''));

    const walletCheck = await client.query(statements[0]);
    for (const row of walletCheck.rows) {
      expect(row.discrepancy).toBe('0');
      expect(row.stored_balance).toBe(row.ledger_balance);
    }

    const globalCheck = await client.query(statements[1]);
    expect(globalCheck.rows[0].total_debits).toBe('6100000');
    expect(globalCheck.rows[0].total_credits).toBe('6100000');
    expect(globalCheck.rows[0].global_discrepancy).toBe('0');
  });

  it('SET-03: database constraints reject invalid amounts, statuses, directions, duplicate refs, second wallet, and negative user balance', async () => {
    const wallets = (
      await client.query(
        `SELECT id, user_id, wallet_number FROM wallets WHERE wallet_type = 'USER' ORDER BY wallet_number`
      )
    ).rows;
    const alice = wallets[0];
    const bob = wallets[1];

    // amount = 0
    await expect(
      client.query(
        `INSERT INTO transactions (reference, type, sender_wallet_id, recipient_wallet_id, amount, total_debit, status)
         VALUES ('BAD-ZERO', 'TRANSFER', $1, $2, 0, 100, 'PENDING')`,
        [alice.id, bob.id]
      )
    ).rejects.toThrow();

    // amount = -500
    await expect(
      client.query(
        `INSERT INTO transactions (reference, type, sender_wallet_id, recipient_wallet_id, amount, total_debit, status)
         VALUES ('BAD-NEG', 'TRANSFER', $1, $2, -500, 100, 'PENDING')`,
        [alice.id, bob.id]
      )
    ).rejects.toThrow();

    // status = DONE
    await expect(
      client.query(
        `INSERT INTO transactions (reference, type, sender_wallet_id, recipient_wallet_id, amount, total_debit, status)
         VALUES ('BAD-STATUS', 'TRANSFER', $1, $2, 100, 100, 'DONE')`,
        [alice.id, bob.id]
      )
    ).rejects.toThrow();

    // direction = X
    const existingTx = (await client.query('SELECT id FROM transactions LIMIT 1')).rows[0];
    await expect(
      client.query(
        `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount)
         VALUES ($1, $2, 'X', 100)`,
        [existingTx.id, alice.id]
      )
    ).rejects.toThrow();

    // duplicate reference
    await expect(
      client.query(
        `INSERT INTO transactions (reference, type, sender_wallet_id, recipient_wallet_id, amount, total_debit, status)
         VALUES ('FUND-ALICE-001', 'TRANSFER', $1, $2, 100, 100, 'PENDING')`,
        [alice.id, bob.id]
      )
    ).rejects.toThrow();

    // second NGN wallet for same user
    await expect(
      client.query(
        `INSERT INTO wallets (user_id, wallet_number, wallet_type, currency, balance)
         VALUES ($1, '9999999999', 'USER', 'NGN', 0)`,
        [alice.user_id]
      )
    ).rejects.toThrow();

    // negative stored balance on USER wallet
    await expect(
      client.query('UPDATE wallets SET balance = -1 WHERE id = $1', [alice.id])
    ).rejects.toThrow();
  });

  it('STS-01: setting a transaction status to COMPLETED is rejected by check constraint', async () => {
    const tx = (await client.query('SELECT id FROM transactions LIMIT 1')).rows[0];
    await expect(
      client.query(`UPDATE transactions SET status = 'COMPLETED' WHERE id = $1`, [tx.id])
    ).rejects.toThrow();
  });

  it('LED-03: duplicate ledger entry for same transaction, wallet, and direction is rejected (and ledger rows are immutable)', async () => {
    const entry = (
      await client.query(
        `SELECT id, transaction_id, wallet_id, direction, amount FROM ledger_entries WHERE direction = 'DEBIT' LIMIT 1`
      )
    ).rows[0];

    await expect(
      client.query(
        `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount)
         VALUES ($1, $2, $3, $4)`,
        [entry.transaction_id, entry.wallet_id, entry.direction, entry.amount]
      )
    ).rejects.toThrow();

    await expect(
      client.query('UPDATE ledger_entries SET amount = 1 WHERE id = $1', [entry.id])
    ).rejects.toThrow();

    await expect(
      client.query('DELETE FROM ledger_entries WHERE id = $1', [entry.id])
    ).rejects.toThrow();
  });

  it('IDM-04: inserting a second idempotency_keys row with the same (user_id, key) is rejected by unique constraint', async () => {
    const alice = (
      await client.query(`SELECT id FROM users WHERE email = 'alice@example.test'`)
    ).rows[0];
    const key = crypto.randomUUID();

    await client.query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash)
       VALUES ($1, $2, 'hash-1')`,
      [alice.id, key]
    );

    await expect(
      client.query(
        `INSERT INTO idempotency_keys (user_id, key, request_hash)
         VALUES ($1, $2, 'hash-2')`,
        [alice.id, key]
      )
    ).rejects.toThrow();
  });

  it('db:reset refuses to run when NODE_ENV=production', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(resetDatabase(testDbUrl, { startDocker: false })).rejects.toThrow(
        /production/i
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
