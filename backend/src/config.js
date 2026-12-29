const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function buildFallbackUrl(dbName) {
  const user = encodeURIComponent(process.env.POSTGRES_USER || 'app');
  const pass = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  const port = process.env.POSTGRES_PORT || '5433';
  return `postgres://${user}:${pass}@${host}:${port}/${dbName}`;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const databaseUrl =
  nodeEnv === 'test'
    ? process.env.TEST_DATABASE_URL || buildFallbackUrl('transfer_test')
    : process.env.DATABASE_URL || buildFallbackUrl(process.env.POSTGRES_DB || 'transfer');

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error('JWT_SECRET environment variable is required.');
}

module.exports = {
  nodeEnv,
  port: Number(process.env.PORT || process.env.BACKEND_PORT || 4000),
  jwtSecret,
  databaseUrl,
  isFailureSimulationEnabled() {
    return (
      process.env.ENABLE_FAILURE_SIMULATION === 'true' &&
      process.env.NODE_ENV !== 'production'
    );
  },
};
