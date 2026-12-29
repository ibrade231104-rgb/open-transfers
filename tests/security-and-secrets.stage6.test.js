import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

process.env.NODE_ENV = 'test';

const require = createRequire(import.meta.url);
const request = require('supertest');
const app = require('../backend/src/app');
const config = require('../backend/src/config');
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

describe('Stage 6: Security & Secret Hygiene (SET-05, SEC-02, SEC-03, SEC-04, LED-04)', () => {
  it('SET-05: .env.example documents all required variables with placeholders and frontend dist contains no secrets', () => {
    const envExample = fs.readFileSync(path.resolve(__dirname, '../.env.example'), 'utf8');
    for (const key of [
      'POSTGRES_USER',
      'POSTGRES_PASSWORD',
      'POSTGRES_DB',
      'POSTGRES_PORT',
      'DATABASE_URL',
      'TEST_DATABASE_URL',
      'NODE_ENV',
      'PORT',
      'JWT_SECRET',
      'ENABLE_FAILURE_SIMULATION',
    ]) {
      expect(envExample).toContain(`${key}=`);
    }

    // Ensure no real secret values appear in .env.example
    expect(envExample).not.toContain(config.jwtSecret);

    // If frontend/dist exists, scan every built asset to confirm JWT_SECRET never leaks into the bundle
    const distDir = path.resolve(__dirname, '../frontend/dist');
    if (fs.existsSync(distDir)) {
      const scanDir = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            scanDir(full);
          } else {
            const content = fs.readFileSync(full, 'utf8');
            expect(content).not.toContain(config.jwtSecret);
          }
        }
      };
      scanDir(distDir);
    }
  });

  it('SEC-02: Alice cannot change her balance directly via any non-transfer HTTP route', async () => {
    const aliceToken = await loginAs('alice@example.test');

    for (const [method, url] of [
      ['put', '/wallets/1000000001'],
      ['patch', '/wallets/1000000001'],
      ['post', '/wallets/balance'],
      ['put', '/auth/me'],
    ]) {
      const res = await request(app)[method](url)
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ balance: 999999999 });
      expect(res.status).toBe(404);
    }

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(5000000);
  });

  it('SEC-03 & LED-04: Alice cannot insert, update, or delete ledger entries via HTTP or DB mutation', async () => {
    const aliceToken = await loginAs('alice@example.test');

    for (const [method, url] of [
      ['post', '/ledger_entries'],
      ['put', '/ledger_entries/1'],
      ['delete', '/ledger_entries/1'],
    ]) {
      const res = await request(app)[method](url)
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ amount: 999999 });
      expect(res.status).toBe(404);
    }

    const before = await pool.query('SELECT id, amount FROM ledger_entries LIMIT 1');
    const row = before.rows[0];

    await expect(
      pool.query('UPDATE ledger_entries SET amount = 999 WHERE id = $1', [row.id])
    ).rejects.toThrow(/immutable/i);

    await expect(
      pool.query('DELETE FROM ledger_entries WHERE id = $1', [row.id])
    ).rejects.toThrow(/immutable/i);

    const after = await pool.query('SELECT amount FROM ledger_entries WHERE id = $1', [row.id]);
    expect(after.rows[0].amount).toBe(row.amount);
  });

  it('SEC-04: neither Alice nor a signed-out client can bypass POST /transfers or name Bob as sender', async () => {
    const aliceToken = await loginAs('alice@example.test');
    const bobWallet = (
      await pool.query(`SELECT id FROM wallets WHERE wallet_number = '1000000002'`)
    ).rows[0];

    // Alice tries to spoof Bob as sender_wallet_id
    const spoofed = await request(app)
      .post('/transfers')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({
        sender_wallet_id: bobWallet.id,
        recipient_wallet_number: '1000000001',
        amount: 100000,
        currency: 'NGN',
      });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body.error.code).toBe('VALIDATION_ERROR');

    // Signed-out client tries POST /transfers
    const signedOut = await request(app)
      .post('/transfers')
      .set('Idempotency-Key', crypto.randomUUID())
      .send({
        recipient_wallet_number: '1000000001',
        amount: 100000,
        currency: 'NGN',
      });
    expect(signedOut.status).toBe(401);
    expect(signedOut.body.error.code).toBe('UNAUTHENTICATED');

    const balances = await getWalletBalances();
    expect(balances['1000000001']).toBe(5000000);
    expect(balances['1000000002']).toBe(1000000);
  });
});
