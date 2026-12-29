import crypto from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

process.env.NODE_ENV = 'test';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../backend/src/app');
const { pool } = require('../backend/src/db');
const { resetDatabase, getTestDatabaseUrl } = require('../db/reset');

const testDbUrl = getTestDatabaseUrl();

async function loginAs(email) {
  const res = await request(app)
    .post('/auth/login')
    .send({ email, password: 'Password123!' });
  expect(res.status).toBe(200);
  return res.body.data.token;
}

async function getWalletBalances() {
  const res = await pool.query(
    'SELECT wallet_number, balance FROM wallets ORDER BY wallet_number'
  );
  return Object.fromEntries(res.rows.map((r) => [r.wallet_number, Number(r.balance)]));
}

beforeEach(async () => {
  await resetDatabase(testDbUrl, { startDocker: false });
});

afterAll(async () => {
  await pool.end();
});

describe('Stage 3: Idempotency (IDM-01, IDM-02, IDM-07, IDM-08)', () => {
  it('IDM-01: same key and same payload replays original result with Idempotent-Replayed: true and debits only once', async () => {
    const aliceToken = await loginAs('alice@example.test');
    const key = crypto.randomUUID();

    const first = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({
        recipient_wallet_number: '1000000002',
        amount: 500000,
        currency: 'NGN',
        narration: 'Invoice 1',
      });

    // Send the logically identical payload with keys in a different order
    const replay = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({
        narration: 'Invoice 1',
        currency: 'NGN',
        amount: 500000,
        recipient_wallet_number: '1000000002',
      });

    expect(first.status).toBe(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);

    // Only 1 TRANSFER row, 1 DEBIT + 1 CREDIT for it, balances moved once
    const txCount = await pool.query(
      `SELECT COUNT(*)::INT AS c FROM transactions WHERE type = 'TRANSFER'`
    );
    expect(txCount.rows[0].c).toBe(1);

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(4500000);
    expect(balances['1000000002']).toBe(1500000);
  });

  it('IDM-02: reusing a key with a different payload returns 422 IDEMPOTENCY_KEY_MISMATCH and leaves balances unchanged', async () => {
    const aliceToken = await loginAs('alice@example.test');
    const key = crypto.randomUUID();

    const first = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000002', amount: 500000, currency: 'NGN' });
    expect(first.status).toBe(200);

    const mismatch = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000002', amount: 600000, currency: 'NGN' });

    expect(mismatch.status).toBe(422);
    expect(mismatch.body.data).toBeNull();
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    expect(mismatch.headers['idempotent-replayed']).toBeUndefined();

    const txCount = await pool.query(
      `SELECT COUNT(*)::INT AS c FROM transactions WHERE type = 'TRANSFER'`
    );
    expect(txCount.rows[0].c).toBe(1);

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(4500000);
    expect(balances['1000000002']).toBe(1500000);
  });

  it('IDM-07: idempotency keys are scoped per user (Bob can reuse a key value Alice already used)', async () => {
    const aliceToken = await loginAs('alice@example.test');
    const bobToken = await loginAs('bob@example.test');
    const sharedKey = crypto.randomUUID();

    const aliceRes = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', sharedKey)
      .send({ recipient_wallet_number: '1000000002', amount: 200000, currency: 'NGN' });
    expect(aliceRes.status).toBe(200);

    const bobRes = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${bobToken}`)
      .set('Idempotency-Key', sharedKey)
      .send({ recipient_wallet_number: '1000000003', amount: 100000, currency: 'NGN' });

    expect(bobRes.status).toBe(200);
    expect(bobRes.headers['idempotent-replayed']).toBeUndefined();
    expect(bobRes.body.data.transaction_id).not.toBe(aliceRes.body.data.transaction_id);

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(4800000); // 50k - 2k
    expect(balances['1000000002']).toBe(1100000); // 10k + 2k - 1k
    expect(balances['1000000003']).toBe(200000);  // 1k + 1k
  });

  it('IDM-08: rejected business failures roll back with no stored key and are re-evaluated on retry', async () => {
    const bobToken = await loginAs('bob@example.test');
    const key = crypto.randomUUID();

    // Attempt 1: insufficient funds (Bob has 1000000, tries 1000001)
    const first = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${bobToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000001', amount: 1000001, currency: 'NGN' });

    expect(first.status).toBe(422);
    expect(first.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    // Attempt 2 with same key: re-evaluated (not replayed), still 422
    const retry = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${bobToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000001', amount: 1000001, currency: 'NGN' });

    expect(retry.status).toBe(422);
    expect(retry.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(retry.headers['idempotent-replayed']).toBeUndefined();

    // Zero idempotency keys stored, zero TRANSFER rows, zero extra ledger entries
    const keyCount = await pool.query('SELECT COUNT(*)::INT AS c FROM idempotency_keys');
    expect(keyCount.rows[0].c).toBe(0);
    const txCount = await pool.query(
      `SELECT COUNT(*)::INT AS c FROM transactions WHERE type = 'TRANSFER'`
    );
    expect(txCount.rows[0].c).toBe(0);
  });
});
