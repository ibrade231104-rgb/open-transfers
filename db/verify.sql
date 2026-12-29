-- Ledger Verification Query (Task 2c.3 / LED-02)
-- 1. Every wallet's stored balance must equal SUM(CREDIT) - SUM(DEBIT).
SELECT
  w.wallet_number,
  w.wallet_type,
  w.balance AS stored_balance,
  COALESCE(
    SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END),
    0
  )::BIGINT AS ledger_balance,
  (w.balance - COALESCE(
    SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END),
    0
  ))::BIGINT AS discrepancy
FROM wallets w
LEFT JOIN ledger_entries le ON le.wallet_id = w.id
GROUP BY w.id, w.wallet_number, w.wallet_type, w.balance
ORDER BY w.wallet_number;

-- 2. Across the entire ledger, total DEBITs must equal total CREDITs.
SELECT
  COALESCE(SUM(CASE WHEN direction = 'DEBIT'  THEN amount ELSE 0 END), 0)::BIGINT AS total_debits,
  COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0)::BIGINT AS total_credits,
  (
    COALESCE(SUM(CASE WHEN direction = 'DEBIT'  THEN amount ELSE 0 END), 0) -
    COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0)
  )::BIGINT AS global_discrepancy
FROM ledger_entries;
