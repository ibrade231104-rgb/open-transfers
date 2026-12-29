export const MIN_TRANSFER_KOBO = 100; // ₦1.00
export const MAX_TRANSFER_KOBO = 50000000; // ₦500,000.00

/**
 * Parses a Naira string into integer kobo WITHOUT floating-point arithmetic.
 * Accepts "1500.5", "1,500.50", "0.1", "19.99"; rejects "abc", "1.234", negatives.
 */
export function parseNairaToKobo(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    return { valid: false, error: 'Amount is required.' };
  }

  const cleaned = String(rawInput).trim().replace(/,/g, '');
  if (!cleaned) {
    return { valid: false, error: 'Amount is required.' };
  }

  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return {
      valid: false,
      error: 'Enter a valid Naira amount with at most 2 decimal places.',
    };
  }

  const [wholePart, fracPart = ''] = cleaned.split('.');
  const wholeInt = Number.parseInt(wholePart, 10);
  const fracInt = Number.parseInt(fracPart.padEnd(2, '0'), 10);

  if (!Number.isSafeInteger(wholeInt) || wholeInt > 90000000000000) {
    return { valid: false, error: 'Amount is too large.' };
  }

  return { valid: true, kobo: wholeInt * 100 + fracInt };
}

export function validateTransferAmount(rawInput) {
  const parsed = parseNairaToKobo(rawInput);
  if (!parsed.valid) return parsed;

  if (parsed.kobo < MIN_TRANSFER_KOBO) {
    return { valid: false, error: 'Minimum transfer amount is ₦1.00.' };
  }
  if (parsed.kobo > MAX_TRANSFER_KOBO) {
    return { valid: false, error: 'Maximum transfer amount is ₦500,000.00.' };
  }
  return parsed;
}

/**
 * Formats integer kobo as ₦ with thousands separators and exactly 2 decimals.
 * Uses integer division and modulo — no floating-point math.
 */
export function formatKoboToNaira(koboInput) {
  const kobo = Number(koboInput);
  if (!Number.isInteger(kobo)) return '₦0.00';

  const sign = kobo < 0 ? '-' : '';
  const abs = Math.abs(kobo);
  const naira = Math.floor(abs / 100).toLocaleString('en-NG');
  const rem = String(abs % 100).padStart(2, '0');
  return `${sign}₦${naira}.${rem}`;
}
