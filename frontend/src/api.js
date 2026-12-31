export class TimeoutError extends Error {
  constructor() {
    super('Request timed out waiting for server confirmation.');
    this.name = 'TimeoutError';
  }
}

export class NetworkError extends Error {
  constructor() {
    super('Network connection was lost before the response arrived.');
    this.name = 'NetworkError';
  }
}

export async function loginRequest(email, password) {
  const res = await fetch('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, body: await res.json() };
}

export async function fetchMeRequest(token) {
  const res = await fetch('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: await res.json() };
}

export async function submitTransferRequest({
  token,
  idempotencyKey,
  payload,
  timeoutMs = 8000,
  simulateFailure = null,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'Idempotency-Key': idempotencyKey,
  };
  if (simulateFailure) {
    headers['X-Simulate-Failure'] = simulateFailure;
  }

  try {
    const res = await fetch('/transfers', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return {
      status: res.status,
      body: await res.json(),
      replayed: res.headers.get('Idempotent-Replayed') === 'true',
    };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new TimeoutError();
    }
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTransferStatusByKey({ token, idempotencyKey }) {
  const params = new URLSearchParams({ idempotency_key: idempotencyKey });
  const res = await fetch(`/transfers/status?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: await res.json() };
}
