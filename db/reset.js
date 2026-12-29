const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const dotenv = require('dotenv');
const { Client } = require('pg');
const { seedDatabase, getDefaultDatabaseUrl } = require('./seed');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const MIGRATIONS_DIR = path.resolve(__dirname, 'migrations');

function getTestDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = new URL(getDefaultDatabaseUrl());
  base.pathname = '/transfer_test';
  return base.toString();
}

function ensureDockerDatabaseHealthy() {
  execSync('docker compose up -d --wait', {
    cwd: path.resolve(__dirname, '..'),
    stdio: 'inherit',
  });
}

async function ensureDatabaseExists(connectionString) {
  const targetUrl = new URL(connectionString);
  const dbName = targetUrl.pathname.replace(/^\//, '');
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = '/postgres';

  const adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  try {
    const exists = await adminClient.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName]
    );
    if (exists.rowCount === 0) {
      // Quote identifier safely after validating simple DB name characters
      if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
        throw new Error(`Unsafe database name: ${dbName}`);
      }
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await adminClient.end();
  }
}

async function applyMigrations(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [file]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
}

async function resetDatabase(connectionString, { startDocker = false } = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to reset database when NODE_ENV=production.');
  }

  if (startDocker) {
    ensureDockerDatabaseHealthy();
  }

  const targetUrl = connectionString || getDefaultDatabaseUrl();
  await ensureDatabaseExists(targetUrl);

  const client = new Client({ connectionString: targetUrl });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(client);
    await seedDatabase(client);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  resetDatabase(getDefaultDatabaseUrl(), { startDocker: true })
    .then(() => {
      console.log('Database reset, migrations applied, and seed data loaded.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('db:reset failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  resetDatabase,
  getDefaultDatabaseUrl,
  getTestDatabaseUrl,
};
