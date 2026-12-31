import React, { useEffect, useRef, useState } from 'react';
import { formatKoboToNaira, validateTransferAmount } from './money';
import {
  clearPendingTransfer,
  generateIdempotencyKey,
  loadPendingTransfer,
  savePendingTransfer,
} from './pendingTransfer';
import {
  fetchMeRequest,
  fetchTransferStatusByKey,
  NetworkError,
  submitTransferRequest,
  TimeoutError,
} from './api';

const DEFAULT_API = {
  submitTransfer: submitTransferRequest,
  fetchStatusByKey: fetchTransferStatusByKey,
  fetchMe: fetchMeRequest,
};

export default function TransferScreen({
  token,
  user,
  onUserUpdated,
  onSignOut,
  api = DEFAULT_API,
  requestTimeoutMs = 8000,
  pollIntervalMs = 1500,
  maxPollAttempts = 6,
}) {
  const [recipientWallet, setRecipientWallet] = useState('1000000002');
  const [amountInput, setAmountInput] = useState('');
  const [narration, setNarration] = useState('');
  const [simulateFailure, setSimulateFailure] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // FORM | CONFIRM | PROCESSING | PENDING_CONFIRMATION | SUCCESSFUL | FAILED
  const [stage, setStage] = useState('FORM');
  const [pending, setPending] = useState(null); // { idempotencyKey, payload }
  const [resultData, setResultData] = useState(null);
  const [failureReason, setFailureReason] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [canRetrySameKey, setCanRetrySameKey] = useState(false);
  const [isPolling, setIsPolling] = useState(false);

  const submittingRef = useRef(false);
  const pollTimerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, []);

  // On page load, recover any unfinished transfer by its saved key (never submit again)
  useEffect(() => {
    const saved = loadPendingTransfer();
    if (saved) {
      setPending(saved);
      setRecipientWallet(saved.payload.recipient_wallet_number || '');
      setStage('PENDING_CONFIRMATION');
      setStatusMessage(
        'Unfinished transfer detected after reload. Checking status with the server...'
      );
      pollStatus(saved.idempotencyKey, 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshBalance() {
    if (!api.fetchMe || !onUserUpdated) return;
    try {
      const me = await api.fetchMe(token);
      if (mountedRef.current && me.status === 200 && me.body?.data) {
        onUserUpdated(me.body.data);
      }
    } catch {
      // Non-blocking
    }
  }

  function handleReview(e) {
    e.preventDefault();
    const errors = {};

    if (!recipientWallet.trim()) {
      errors.recipientWallet = 'Recipient wallet number is required.';
    } else if (user && recipientWallet.trim() === user.wallet_number) {
      errors.recipientWallet = 'Cannot transfer to your own wallet.';
    }

    const amountCheck = validateTransferAmount(amountInput);
    if (!amountCheck.valid) {
      errors.amountInput = amountCheck.error;
    }

    if (narration.length > 100) {
      errors.narration = 'Narration must be at most 100 characters.';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload = {
      recipient_wallet_number: recipientWallet.trim(),
      amount: amountCheck.kobo,
      currency: 'NGN',
    };
    if (narration.trim()) {
      payload.narration = narration.trim();
    }

    // Move to Confirmation — nothing is sent until the user clicks Confirm
    setPending({ idempotencyKey: null, payload });
    setStage('CONFIRM');
  }

  function handleCancel() {
    if (submittingRef.current) return;
    setPending(null);
    setStage('FORM');
  }

  async function pollStatus(idempotencyKey, attempt = 1) {
    if (!mountedRef.current) return;
    setIsPolling(true);

    try {
      const res = await api.fetchStatusByKey({ token, idempotencyKey });
      if (!mountedRef.current) return;

      if (res.status === 200 && res.body?.data) {
        const tx = res.body.data;
        if (tx.status === 'SUCCESSFUL') {
          clearPendingTransfer();
          setResultData(tx);
          setCanRetrySameKey(false);
          setIsPolling(false);
          setStage('SUCCESSFUL');
          refreshBalance();
          return;
        }
        if (tx.status === 'FAILED') {
          clearPendingTransfer();
          setFailureReason(tx.failure_reason || 'Transfer failed on the server.');
          setCanRetrySameKey(false);
          setIsPolling(false);
          setStage('FAILED');
          return;
        }
        // PENDING or PROCESSING — stay on Pending confirmation and keep polling
        setStatusMessage(
          `Server reports ${tx.status}. Waiting for final confirmation...`
        );
      } else if (res.status === 404) {
        // Transfer was not recorded (e.g. rolled back) — offer retry with the SAME key
        setIsPolling(false);
        setCanRetrySameKey(true);
        setStatusMessage(
          'The server has no recorded transfer for this key (it may have rolled back). You can check status again or safely retry with the same key.'
        );
        return;
      } else {
        setStatusMessage('Unable to confirm status right now. Retrying...');
      }
    } catch {
      if (!mountedRef.current) return;
      setStatusMessage('Network error while checking status. Retrying...');
    }

    if (attempt < maxPollAttempts) {
      pollTimerRef.current = setTimeout(() => {
        pollStatus(idempotencyKey, attempt + 1);
      }, pollIntervalMs);
    } else {
      setIsPolling(false);
      setCanRetrySameKey(true);
      setStatusMessage(
        'Outcome is still not confirmed. Check status again or retry using the same key.'
      );
    }
  }

  async function executeSend(record, simOverride = undefined) {
    if (submittingRef.current) return;
    submittingRef.current = true;
    const activeSim = simOverride !== undefined ? simOverride : simulateFailure;

    // Save key and payload in sessionStorage BEFORE sending
    savePendingTransfer(record);
    setPending(record);
    setCanRetrySameKey(false);
    setFailureReason('');
    setStatusMessage('Sending your transfer to the server...');
    setStage('PROCESSING');

    try {
      const res = await api.submitTransfer({
        token,
        idempotencyKey: record.idempotencyKey,
        payload: record.payload,
        timeoutMs: requestTimeoutMs,
        ...(activeSim ? { simulateFailure: activeSim } : {}),
      });

      if (!mountedRef.current) return;

      // Golden rule: Successful is shown ONLY when server returns SUCCESSFUL
      if (res.status === 200 && res.body?.data?.status === 'SUCCESSFUL') {
        clearPendingTransfer();
        setResultData(res.body.data);
        setStage('SUCCESSFUL');
        refreshBalance();
        return;
      }

      if (
        res.status === 200 &&
        (res.body?.data?.status === 'PENDING' ||
          res.body?.data?.status === 'PROCESSING')
      ) {
        setStage('PENDING_CONFIRMATION');
        setStatusMessage(
          `Transfer is ${res.body.data.status}. Polling server for final outcome...`
        );
        pollStatus(record.idempotencyKey, 1);
        return;
      }

      // 500 or 409: outcome is uncertain -> Pending confirmation and poll by key
      if (res.status >= 500 || res.status === 409) {
        setStage('PENDING_CONFIRMATION');
        setStatusMessage(
          'Server returned an uncertain error. Checking authoritative status by key...'
        );
        pollStatus(record.idempotencyKey, 1);
        return;
      }

      // Confirmed business/validation failure (400 / 422)
      clearPendingTransfer();
      const msg = res.body?.error?.message || 'Transfer could not be completed.';
      const code = res.body?.error?.code ? ` (${res.body.error.code})` : '';
      setFailureReason(`${msg}${code}`);
      setStage('FAILED');
    } catch (err) {
      if (!mountedRef.current) return;
      const reason =
        err instanceof TimeoutError || err instanceof NetworkError
          ? err.message
          : 'Connection interrupted.';
      // Timeout or lost response -> Pending confirmation, poll status by key
      setStage('PENDING_CONFIRMATION');
      setStatusMessage(`${reason} Checking transfer status with the server...`);
      pollStatus(record.idempotencyKey, 1);
    } finally {
      submittingRef.current = false;
    }
  }

  function handleConfirm() {
    if (submittingRef.current || !pending) return;
    // Create the idempotency key ONCE per transfer intent on Confirm
    const record = {
      idempotencyKey: pending.idempotencyKey || generateIdempotencyKey(),
      payload: pending.payload,
    };
    executeSend(record);
  }

  function handleRetrySameKey() {
    if (!pending?.idempotencyKey) return;
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    // Clear simulation on manual retry so the recovered retry runs normally with the SAME key
    setSimulateFailure('');
    executeSend(pending, '');
  }

  function handleCheckStatusAgain() {
    if (!pending?.idempotencyKey) return;
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    setCanRetrySameKey(false);
    pollStatus(pending.idempotencyKey, 1);
  }

  function handleStartNew({ keepForm = false } = {}) {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    clearPendingTransfer();
    setPending(null);
    setResultData(null);
    setFailureReason('');
    setStatusMessage('');
    setCanRetrySameKey(false);
    if (!keepForm) {
      setAmountInput('');
      setNarration('');
    }
    setStage('FORM');
  }

  const preview = validateTransferAmount(amountInput);

  return (
    <div className="card">
      <header className="card-header">
        <div>
          <h1>NGN Transfer</h1>
          <p className="subtitle">
            <strong>{user.email}</strong> · Wallet <code>{user.wallet_number}</code>
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={onSignOut}>
          Sign Out
        </button>
      </header>

      <div className="balance-bar">
        <span className="balance-label">Available Balance</span>
        <span className="balance-value" data-testid="wallet-balance">
          {formatKoboToNaira(user.balance)}
        </span>
      </div>

      {stage === 'FORM' && (
        <form onSubmit={handleReview} className="form" noValidate>
          <label className="field">
            <span>Recipient Wallet Number</span>
            <input
              type="text"
              value={recipientWallet}
              onChange={(e) => setRecipientWallet(e.target.value)}
              placeholder="e.g. 1000000002"
            />
            {fieldErrors.recipientWallet && (
              <span className="field-error" role="alert">
                {fieldErrors.recipientWallet}
              </span>
            )}
          </label>

          <label className="field">
            <span>Amount (₦)</span>
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="e.g. 5000 or 1500.50"
            />
            {preview.valid && (
              <span className="field-hint">
                {formatKoboToNaira(preview.kobo)} ({preview.kobo} kobo)
              </span>
            )}
            {fieldErrors.amountInput && (
              <span className="field-error" role="alert">
                {fieldErrors.amountInput}
              </span>
            )}
          </label>

          <label className="field">
            <span>Narration (optional, max 100 chars)</span>
            <input
              type="text"
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              placeholder="Optional note"
            />
            {fieldErrors.narration && (
              <span className="field-error" role="alert">
                {fieldErrors.narration}
              </span>
            )}
          </label>

          <button type="submit" className="btn btn-primary">
            Review Transfer
          </button>
        </form>
      )}

      {stage === 'CONFIRM' && pending && (
        <section aria-label="Transfer confirmation">
          <h2>Confirm Transfer</h2>
          <p className="subtitle">Nothing is sent until you click Confirm Transfer.</p>
          <dl className="summary-list">
            <div>
              <dt>Recipient</dt>
              <dd>
                <code>{pending.payload.recipient_wallet_number}</code>
              </dd>
            </div>
            <div>
              <dt>Amount</dt>
              <dd>{formatKoboToNaira(pending.payload.amount)}</dd>
            </div>
            <div>
              <dt>Fee</dt>
              <dd>₦0.00</dd>
            </div>
            <div className="summary-total">
              <dt>Total Debit</dt>
              <dd data-testid="confirm-total-debit">
                {formatKoboToNaira(pending.payload.amount)}
              </dd>
            </div>
            {pending.payload.narration && (
              <div>
                <dt>Narration</dt>
                <dd>{pending.payload.narration}</dd>
              </div>
            )}
          </dl>

          <div className="actions">
            <button type="button" className="btn btn-secondary" onClick={handleCancel}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleConfirm}>
              Confirm Transfer
            </button>
          </div>
        </section>
      )}

      {stage === 'PROCESSING' && pending && (
        <section className="status-panel status-processing" role="status">
          <span className="badge badge-processing">Processing</span>
          <div className="spinner" aria-hidden="true" />
          <h2>Processing transfer...</h2>
          <p>{statusMessage}</p>
          <p className="meta">
            Key: <code>{pending.idempotencyKey}</code>
          </p>
          <button type="button" className="btn btn-primary" disabled>
            Processing...
          </button>
        </section>
      )}

      {stage === 'PENDING_CONFIRMATION' && pending && (
        <section className="status-panel status-pending" role="status">
          <span className="badge badge-pending">Pending confirmation</span>
          <h2>Confirming your transfer</h2>
          <p>{statusMessage}</p>
          <p className="meta">
            Key: <code>{pending.idempotencyKey}</code>
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleCheckStatusAgain}
              disabled={isPolling}
            >
              {isPolling ? 'Checking Status...' : 'Check Status Again'}
            </button>
            {canRetrySameKey && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleRetrySameKey}
              >
                Retry Same Transfer
              </button>
            )}
          </div>
        </section>
      )}

      {stage === 'SUCCESSFUL' && resultData && (
        <section className="status-panel status-success" role="status">
          <span className="badge badge-success">Successful</span>
          <h2>Transfer Successful</h2>
          <p>Confirmed by the server.</p>
          <dl className="summary-list">
            <div>
              <dt>Reference</dt>
              <dd>
                <code>{resultData.reference}</code>
              </dd>
            </div>
            <div>
              <dt>Amount</dt>
              <dd>{formatKoboToNaira(resultData.amount)}</dd>
            </div>
            <div>
              <dt>Total Debit</dt>
              <dd>{formatKoboToNaira(resultData.total_debit)}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>{resultData.status}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => handleStartNew({ keepForm: false })}
          >
            Start New Transfer
          </button>
        </section>
      )}

      {stage === 'FAILED' && (
        <section className="status-panel status-failed" role="alert">
          <span className="badge badge-failed">Failed</span>
          <h2>Transfer Failed</h2>
          <p data-testid="failure-reason">{failureReason}</p>
          <p className="meta">No funds were debited.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => handleStartNew({ keepForm: true })}
          >
            Edit &amp; Try Again
          </button>
        </section>
      )}
    </div>
  );
}
