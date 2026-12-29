const path = require('path');
const dotenv = require('dotenv');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const SEED_ACCOUNTS = [
  {
    email: 'alice@example.test',
    password: 'Password123!',
    fullName: 'Alice Adebayo',
    walletNumber: '1000000001',
    amountKobo: 5000000, // ₦50,000.00
    reference: 'FUND-ALICE-001',
  },
  {
    email: 'bob@example.test',
    password: 'Password123!',
    fullName: 'Bob Balogun',
    walletNumber: '1000000002',
    amountKobo: 1000000, // ₦10,000.00
    reference: 'FUND-BOB-001',
  },
  {
    email: 'mallory@example.test',
    password: 'Password123!',
    fullName: 'Mallory Musa',
    walletNumber: '1000000003',
    amountKobo: 100000, // ₦1,000.00
    reference: 'FUND-MALLORY-001',
  },
];

function getDefaultDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const user = encodeURIComponent(process.env.POSTGRES_USER || 'app');
  const pass = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  const port = process.env.POSTGRES_PORT || '5433';
  const db = process.env.POSTGRES_DB || 'transfer';
  return `postgres://${user}:${pass}@${host}:${port}/${db}`;
}

async function seedDatabase(existingClient) {
  const client = existingClient || new Client({ connectionString: getDefaultDatabaseUrl() });
  const shouldClose = !existingClient;

  if (shouldClose) {
    await client.connect();
  }

  try {
    // 1. Create the system funding wallet (no owner, may go negative)
    const sysRes = await client.query(
      `INSERT INTO wallets (user_id, wallet_number, wallet_type, currency, balance)
       VALUES (NULL, '0000000000', 'SYSTEM', 'NGN', 0)
       RETURNING id`
    );
    const systemWalletId = sysRes.rows[0].id;

    // 2. Create each user + wallet, then fund each wallet in ONE DB transaction
    for (const acc of SEED_ACCOUNTS) {
      const passwordHash = await bcrypt.hash(acc.password, 10);

      await client.query('BEGIN');
      try {
        const userRes = await client.query(
          `INSERT INTO users (email, password_hash, full_name)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [acc.email, passwordHash, acc.fullName]
        );
        const userId = userRes.rows[0].id;

        const walletRes = await client.query(
          `INSERT INTO wallets (user_id, wallet_number, wallet_type, currency, balance)
           VALUES ($1, $2, 'USER', 'NGN', 0)
           RETURNING id`,
          [userId, acc.walletNumber]
        );
        const userWalletId = walletRes.rows[0].id;

        const txRes = await client.query(
          `INSERT INTO transactions (
             reference, type, sender_wallet_id, recipient_wallet_id,
             amount, total_debit, currency, status, narration
           )
           VALUES ($1, 'FUNDING', $2, $3, $4, $4, 'NGN', 'SUCCESSFUL', $5)
           RETURNING id`,
          [
            acc.reference,
            systemWalletId,
            userWalletId,
            acc.amountKobo,
            `Initial simulated funding for ${acc.email}`,
          ]
        );
        const txId = txRes.rows[0].id;

        // Double-entry ledger postings: DEBIT system wallet, CREDIT user wallet
        await client.query(
          `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount)
           VALUES
             ($1, $2, 'DEBIT',  $4),
             ($1, $3, 'CREDIT', $4)`,
          [txId, systemWalletId, userWalletId, acc.amountKobo]
        );

        // Update both stored balances with the exact same amounts
        await client.query(
          'UPDATE wallets SET balance = balance - $1 WHERE id = $2',
          [acc.amountKobo, systemWalletId]
        );
        await client.query(
          'UPDATE wallets SET balance = balance + $1 WHERE id = $2',
          [acc.amountKobo, userWalletId]
        );

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    if (shouldClose) {
      await client.end();
    }
  }
}

if (require.main === module) {
  seedDatabase()
    .then(() => {
      console.log('Seed complete: alice (5000000), bob (1000000), mallory (100000) kobo.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Seed failed:', err.message);
      process.exit(1);
    });
}

module.exports = { seedDatabase, SEED_ACCOUNTS, getDefaultDatabaseUrl };
