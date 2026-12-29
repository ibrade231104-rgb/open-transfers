const crypto = require('crypto');

/**
 * Hashes a validated transfer payload with fixed key order using SHA-256.
 * Guarantees logically identical JSON bodies always produce the same hash.
 */
function hashCanonicalPayload(payload) {
  const canonical = JSON.stringify({
    amount: payload.amount,
    currency: payload.currency,
    narration: payload.narration ?? null,
    recipient_wallet_number: payload.recipient_wallet_number,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

module.exports = { hashCanonicalPayload };
