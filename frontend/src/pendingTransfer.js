const STORAGE_KEY = 'open_space_pending_transfer';

export function savePendingTransfer(record) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(record));
}

export function loadPendingTransfer() {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.idempotencyKey !== 'string' || !parsed.payload) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingTransfer() {
  sessionStorage.removeItem(STORAGE_KEY);
}

export function generateIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
