-- Migration 001: Core transfer integrity schema
-- All monetary values are stored in integer kobo (BIGINT). ₦1.00 = 100 kobo.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users (seeded local accounts)
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Wallets (one NGN wallet per USER; one SYSTEM funding wallet with no owner)
CREATE TABLE wallets (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES users(id),
  wallet_number TEXT NOT NULL UNIQUE,
  wallet_type   TEXT NOT NULL DEFAULT 'USER' CHECK (wallet_type IN ('USER', 'SYSTEM')),
  currency      TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  balance       BIGINT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- USER wallets can never go negative; only SYSTEM wallet may go negative
  CONSTRAINT wallets_non_negative_user_balance
    CHECK (wallet_type = 'SYSTEM' OR balance >= 0),

  -- SYSTEM wallet has no owner; USER wallets must belong to a user
  CONSTRAINT wallets_owner_matches_type
    CHECK (
      (wallet_type = 'SYSTEM' AND user_id IS NULL) OR
      (wallet_type = 'USER' AND user_id IS NOT NULL)
    ),

  -- One NGN wallet per user
  CONSTRAINT wallets_one_per_user_currency
    UNIQUE (user_id, currency)
);

-- 3. Transactions (FUNDING or TRANSFER)
CREATE TABLE transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           TEXT NOT NULL UNIQUE,
  type                TEXT NOT NULL CHECK (type IN ('FUNDING', 'TRANSFER')),
  sender_wallet_id    UUID NOT NULL REFERENCES wallets(id),
  recipient_wallet_id UUID NOT NULL REFERENCES wallets(id),
  amount              BIGINT NOT NULL CHECK (amount > 0),
  total_debit         BIGINT NOT NULL CHECK (total_debit > 0),
  currency            TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  status              TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCESSFUL', 'FAILED')),
  narration           TEXT CHECK (narration IS NULL OR char_length(narration) <= 100),
  failure_reason      TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Prevent transferring to the same wallet
  CONSTRAINT transactions_distinct_wallets
    CHECK (sender_wallet_id <> recipient_wallet_id)
);

-- 4. Ledger entries (immutable double-entry postings)
CREATE TABLE ledger_entries (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES transactions(id),
  wallet_id      UUID NOT NULL REFERENCES wallets(id),
  direction      TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount         BIGINT NOT NULL CHECK (amount > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Prevent duplicate DEBIT or CREDIT for the same transaction and wallet
  CONSTRAINT ledger_entries_unique_posting
    UNIQUE (transaction_id, wallet_id, direction)
);

CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries are immutable and cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_ledger_mutation();

-- 5. Idempotency keys (per-user request de-duplication)
CREATE TABLE idempotency_keys (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  key             UUID NOT NULL,
  request_hash    TEXT NOT NULL,
  transaction_id  UUID REFERENCES transactions(id),
  response_status INTEGER,
  response_body   JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Per-user idempotency key uniqueness enforced by the database
  CONSTRAINT idempotency_keys_unique_user_key
    UNIQUE (user_id, key)
);

-- Indexes supporting real application and verification queries
CREATE INDEX idx_ledger_entries_wallet_id      ON ledger_entries (wallet_id);
CREATE INDEX idx_ledger_entries_transaction_id ON ledger_entries (transaction_id);
CREATE INDEX idx_transactions_sender_wallet    ON transactions (sender_wallet_id);
CREATE INDEX idx_transactions_recipient_wallet ON transactions (recipient_wallet_id);
CREATE INDEX idx_idempotency_keys_tx_id        ON idempotency_keys (transaction_id);
