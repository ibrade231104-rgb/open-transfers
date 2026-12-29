const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Generates a human-readable transfer reference: OS-YYYYMMDD-XXXXXX.
 * Uniqueness is also enforced by the UNIQUE constraint on transactions(reference).
 */
function generateReference() {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');

  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }

  return `OS-${yyyy}${mm}${dd}-${suffix}`;
}

module.exports = { generateReference };
