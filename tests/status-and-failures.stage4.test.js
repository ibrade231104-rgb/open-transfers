import crypto from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';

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
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_FAILURE_SIMULATION = 'false';
  delete process.env.FAILURE_SIMULATION_DELAY_MS;
  await resetDatabase(testDbUrl, { startDocker: false });
});

afterEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_FAILURE_SIMULATION = 'false';
  delete process.env.FAILURE_SIMULATION_DELAY_MS;
});

afterAll(async () => {
  await pool.end();
});

describe('Stage 4: Status Endpoint & Dev-Only Failure Simulation (STS-04..07, IDM-05, IDM-06, SEC-05)', () => {
  it('STS-04 & IDM-05: mid-transaction failure rolls back completely and retry with same key succeeds once', async () => {
    process.env.ENABLE_FAILURE_SIMULATION = 'true';
    const aliceToken = await loginAs('alice@example.test');
    const key = crypto.randomUUID();

    // 1. Trigger failure after DEBIT entry
    const failed = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .set('X-Simulate-Failure', 'mid-transaction')
      .send({ recipient_wallet_number: '1000000002', amount: 300000, currency: 'NGN' });

    expect(failed.status).toBe(500);
    expect(failed.body.data).toBeNull();
    expect(failed.body.error.code).toBe('INTERNAL_ERROR');
    // Must not leak SQL or internal error details
    expect(failed.body.error.message).not.toMatch(/SELECT|INSERT|DEBIT|stack|Simulated/i);

    // Everything rolled back: 0 TRANSFER rows, 0 idempotency keys, balances unchanged
    const txAfterFail = await pool.query(
      `SELECT COUNT(*)::INT AS c FROM transactions WHERE type = 'TRANSFER'`
    );
    expect(txAfterFail.rows[0].c).toBe(0);
    const keysAfterFail = await pool.query('SELECT COUNT(*)::INT AS c FROM idempotency_keys');
    expect(keysAfterFail.rows[0].c).toBe(0);
    const balancesAfterFail = await getWalletBalances();
    expect(balancesAfterFail['1000000001']).toBe(5000000);
    expect(balancesAfterFail['1000000002']).toBe(1000000);

    // Status lookup by rolled-back key returns 404 NOT_FOUND
    const statusAfterFail = await request(app)
      .get(`/transfers/status?idempotency_key=${key}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(statusAfterFail.status).toBe(404);
    expect(statusAfterFail.body.error.code).toBe('NOT_FOUND');

    // 2. Retry with the SAME key and no simulation -> executes cleanly once
    const retry = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000002', amount: 300000, currency: 'NGN' });

    expect(retry.status).toBe(200);
    expect(retry.body.data.status).toBe('SUCCESSFUL');
    expect(retry.headers['idempotent-replayed']).toBeUndefined();

    const balancesAfterRetry = await getWalletBalances();
    expect(balancesAfterRetry['1000000001']).toBe(4700000);
    expect(balancesAfterRetry['1000000002']).toBe(1300000);
  });

  it('STS-05 & IDM-06: delay-after-commit commits cleanly; status lookup returns SUCCESSFUL and retry replays with 1 debit', async () => {
    process.env.ENABLE_FAILURE_SIMULATION = 'true';
    process.env.FAILURE_SIMULATION_DELAY_MS = '250';

    const aliceToken = await loginAs('alice@example.test');
    const key = crypto.randomUUID();

    const start = Date.now();
    const delayed = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .set('X-Simulate-Failure', 'delay-after-commit')
      .send({ recipient_wallet_number: '1000000002', amount: 400000, currency: 'NGN' });
    const elapsed = Date.now() - start;

    expect(delayed.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(200);

    // Lookup by idempotency_key returns authoritative SUCCESSFUL status
    const statusRes = await request(app)
      .get(`/transfers/status?idempotency_key=${key}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data).toMatchObject({
      transaction_id: delayed.body.data.transaction_id,
      reference: delayed.body.data.reference,
      status: 'SUCCESSFUL',
      amount: 400000,
      total_debit: 400000,
      failure_reason: null,
    });
    expect(statusRes.body.data.updated_at).toBeTruthy();

    // Retry with same key replays original result with 1 debit
    const replay = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000002', amount: 400000, currency: 'NGN' });
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data.transaction_id).toBe(delayed.body.data.transaction_id);

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(4600000);
    expect(balances['1000000002']).toBe(1400000);
  });

  it('STS-06 & SEC-05: sender and recipient can view status; Mallory and unused keys get 404 NOT_FOUND', async () => {
    const aliceToken = await loginAs('alice@example.test');
    const bobToken = await loginAs('bob@example.test');
    const malloryToken = await loginAs('mallory@example.test');
    const key = crypto.randomUUID();

    const txRes = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({ recipient_wallet_number: '1000000002', amount: 500000, currency: 'NGN' });
    const { transaction_id, reference } = txRes.body.data;

    // Alice can look up by id, reference, and her own key
    for (const q of [
      `transaction_id=${transaction_id}`,
      `reference=${reference}`,
      `idempotency_key=${key}`,
    ]) {
      const r = await request(app)
        .get(`/transfers/status?${q}`)
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(r.status).toBe(200);
      expect(r.body.data.status).toBe('SUCCESSFUL');
    }

    // Bob (recipient) can look up by id and reference, but NOT Alice's idempotency_key
    const bobById = await request(app)
      .get(`/transfers/status?transaction_id=${transaction_id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobById.status).toBe(200);
    expect(bobById.body.data.status).toBe('SUCCESSFUL');

    const bobByAliceKey = await request(app)
      .get(`/transfers/status?idempotency_key=${key}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobByAliceKey.status).toBe(404);

    // Mallory (neither sender nor recipient) gets 404 NOT_FOUND
    const malloryById = await request(app)
      .get(`/transfers/status?transaction_id=${transaction_id}`)
      .set('Authorization', `Bearer ${malloryToken}`);
    expect(malloryById.status).toBe(404);
    expect(malloryById.body.error.code).toBe('NOT_FOUND');

    // Alice with unused key gets 404 NOT_FOUND
    const unusedKey = await request(app)
      .get(`/transfers/status?idempotency_key=${crypto.randomUUID()}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(unusedKey.status).toBe(404);

    // Zero or multiple query params -> 400 VALIDATION_ERROR
    const noParams = await request(app)
      .get('/transfers/status')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(noParams.status).toBe(400);
    expect(noParams.body.error.code).toBe('VALIDATION_ERROR');

    const twoParams = await request(app)
      .get(`/transfers/status?transaction_id=${transaction_id}&reference=${reference}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(twoParams.status).toBe(400);
    expect(twoParams.body.error.code).toBe('VALIDATION_ERROR');

    // Unauthenticated status call -> 401 UNAUTHENTICATED
    const unauth = await request(app).get(`/transfers/status?transaction_id=${transaction_id}`);
    expect(unauth.status).toBe(401);
  });

  it('STS-07: failure simulation header is ignored when flag is off or when NODE_ENV=production', async () => {
    const aliceToken = await loginAs('alice@example.test');

    // Flag is false (default)
    const r1 = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .set('X-Simulate-Failure', 'mid-transaction')
      .send({ recipient_wallet_number: '1000000002', amount: 100000, currency: 'NGN' });
    expect(r1.status).toBe(200);
    expect(r1.body.data.status).toBe('SUCCESSFUL');

    // Flag is true, but NODE_ENV=production -> MUST still be ignored
    process.env.ENABLE_FAILURE_SIMULATION = 'true';
    process.env.NODE_ENV = 'production';
    const r2 = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .set('X-Simulate-Failure', 'mid-transaction')
      .send({ recipient_wallet_number: '1000000002', amount: 100000, currency: 'NGN' });
    expect(r2.status).toBe(200);
    expect(r2.body.data.status).toBe('SUCCESSFUL');
  });
});
