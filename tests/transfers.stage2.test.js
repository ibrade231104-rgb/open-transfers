import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

process.env.NODE_ENV = 'test';

const require = createRequire(import.meta.url);
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../backend/src/app');
const config = require('../backend/src/config');
const { pool } = require('../backend/src/db');
const { resetDatabase, getTestDatabaseUrl } = require('../db/reset');

const testDbUrl = getTestDatabaseUrl();

async function loginAs(email, password = 'Password123!') {
  const res = await request(app).post('/auth/login').send({ email, password });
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

describe('Stage 2: Sign-in, Validation, and Atomic POST /transfers', () => {
  it('SEC-01: rejects missing, tampered, and expired bearer tokens with 401 UNAUTHENTICATED', async () => {
    const expiredToken = jwt.sign(
      { sub: crypto.randomUUID(), email: 'alice@example.test' },
      config.jwtSecret,
      { expiresIn: -10 }
    );

    for (const header of [null, 'Bearer tampered.token.value', `Bearer ${expiredToken}`]) {
      const req = request(app)
        .post('/transfers')
        .set('Idempotency-Key', crypto.randomUUID())
        .send({ recipient_wallet_number: '1000000002', amount: 10000, currency: 'NGN' });
      if (header) req.set('Authorization', header);

      const res = await req;
      expect(res.status).toBe(401);
      expect(res.body.data).toBeNull();
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }

    const txCount = await pool.query('SELECT COUNT(*)::INT AS c FROM transactions');
    expect(txCount.rows[0].c).toBe(3); // only the 3 FUNDING rows
  });

  it('IDM-03: rejects missing or malformed Idempotency-Key with 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    const token = await loginAs('alice@example.test');

    for (const badKey of [null, 'not-a-uuid', '12345']) {
      const req = request(app)
        .post('/transfers')
        .set('Authorization', `Bearer ${token}`)
        .send({ recipient_wallet_number: '1000000002', amount: 10000, currency: 'NGN' });
      if (badKey !== null) req.set('Idempotency-Key', badKey);

      const res = await req;
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    }
  });

  it('TXN-02 & TXN-03 & TXN-04: rejects invalid amounts, invalid fields, malformed JSON, and unknown/sender fields', async () => {
    const token = await loginAs('alice@example.test');

    const badPayloads = [
      { recipient_wallet_number: '1000000002', amount: 0, currency: 'NGN' },
      { recipient_wallet_number: '1000000002', amount: -500, currency: 'NGN' },
      { recipient_wallet_number: '1000000002', amount: 150.5, currency: 'NGN' },
      { recipient_wallet_number: '1000000002', amount: '1000', currency: 'NGN' },
      { recipient_wallet_number: '1000000002', amount: 50000001, currency: 'NGN' },
      { recipient_wallet_number: '1000000002', currency: 'NGN' },
      { recipient_wallet_number: '1000000002', amount: 10000, currency: 'USD' },
      { recipient_wallet_number: '1000000002', amount: 10000, currency: 'NGN', narration: 'a'.repeat(101) },
      { amount: 10000, currency: 'NGN' },
      { sender_wallet_id: 'fake-id', recipient_wallet_number: '1000000002', amount: 10000, currency: 'NGN' },
    ];

    for (const body of badPayloads) {
      const res = await request(app)
        .post('/transfers')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', crypto.randomUUID())
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }

    // Malformed JSON -> 400 VALIDATION_ERROR
    const badJson = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .set('Content-Type', 'application/json')
      .send('{"amount": 1000,');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('VALIDATION_ERROR');

    // Balances untouched
    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(5000000);
    expect(balances['1000000002']).toBe(1000000);
  });

  it('STS-02 & STS-03: rejects insufficient funds and invalid recipients with 422 and rolls back completely', async () => {
    const bobToken = await loginAs('bob@example.test');

    // Bob (₦10,000.00 = 1000000 kobo) tries to send ₦10,000.01 (1000001 kobo)
    const lowRes = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${bobToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ recipient_wallet_number: '1000000001', amount: 1000001, currency: 'NGN' });

    expect(lowRes.status).toBe(422);
    expect(lowRes.body.error.code).toBe('INSUFFICIENT_FUNDS');

    // Non-existent recipient, system wallet, and own wallet
    for (const badRecipient of ['9999999999', '0000000000', '1000000002']) {
      const recRes = await request(app)
        .post('/transfers')
        .set('Authorization', `Bearer ${bobToken}`)
        .set('Idempotency-Key', crypto.randomUUID())
        .send({ recipient_wallet_number: badRecipient, amount: 10000, currency: 'NGN' });

      expect(recRes.status).toBe(422);
      expect(recRes.body.error.code).toBe('INVALID_RECIPIENT');
    }

    // Zero TRANSFER transactions or extra ledger rows created; balances unchanged
    const txRes = await pool.query(`SELECT COUNT(*)::INT AS c FROM transactions WHERE type = 'TRANSFER'`);
    expect(txRes.rows[0].c).toBe(0);
    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(5000000);
    expect(balances['1000000002']).toBe(1000000);
  });

  it('TXN-01, TXN-06, LED-01, LED-02: Alice transfers ₦5,000.00 to Bob atomically with balanced double-entry ledger', async () => {
    const aliceToken = await loginAs('alice@example.test');

    const res = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({
        recipient_wallet_number: '1000000002',
        amount: 500000,
        currency: 'NGN',
        narration: 'Rent share',
      });

    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    expect(res.body.data).toMatchObject({
      status: 'SUCCESSFUL',
      amount: 500000,
      total_debit: 500000,
    });
    expect(res.body.data.transaction_id).toBeTruthy();
    expect(res.body.data.reference).toMatch(/^OS-\d{8}-[A-Z0-9]{6}$/);
    expect(res.body.data.created_at).toBeTruthy();

    // Verify balances
    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(4500000);
    expect(balances['1000000002']).toBe(1500000);

    // Verify exactly 1 DEBIT (Alice) and 1 CREDIT (Bob) of 500000 for this transaction
    const entries = await pool.query(
      `SELECT w.wallet_number, le.direction, le.amount
       FROM ledger_entries le
       JOIN wallets w ON w.id = le.wallet_id
       WHERE le.transaction_id = $1
       ORDER BY le.direction`,
      [res.body.data.transaction_id]
    );
    expect(entries.rows).toEqual([
      { wallet_number: '1000000002', direction: 'CREDIT', amount: '500000' },
      { wallet_number: '1000000001', direction: 'DEBIT', amount: '500000' },
    ]);

    // Verify db/verify.sql still balances with zero discrepancy
    const verifySql = fs.readFileSync(path.resolve(__dirname, '../db/verify.sql'), 'utf8');
    const statements = verifySql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.split('\n').every((l) => l.trim().startsWith('--') || l.trim() === ''));

    const walletCheck = await pool.query(statements[0]);
    for (const row of walletCheck.rows) {
      expect(row.discrepancy).toBe('0');
    }
    const globalCheck = await pool.query(statements[1]);
    expect(globalCheck.rows[0].global_discrepancy).toBe('0');
    expect(globalCheck.rows[0].total_debits).toBe('6600000');
  });
});
