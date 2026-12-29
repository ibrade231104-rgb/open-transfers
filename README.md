# Open Space Transfer Integrity Assessment

An end-to-end, atomic, idempotent NGN wallet transfer flow (simulated funds only) from a React transfer screen, through an Express backend, into a PostgreSQL 17 double-entry ledger.

---

## 1. Tech Stack & Why Each Choice Was Made

- **React + Vite (JavaScript):** Fast local development, clean component state management for the four transfer states, and built-in dev proxying (`/auth`, `/transfers`) so no backend secrets or internal URLs live in frontend code.
- **Node.js + Express:** Lightweight, explicit HTTP routing and middleware pipeline that keeps authentication, idempotency-key checks, and error shaping easy to trace line by line.
- **PostgreSQL 17 (Docker Compose):** Mature ACID relational database with row-level locking (`SELECT ... FOR UPDATE`), `CHECK`/`UNIQUE`/foreign-key constraints, and triggers to enforce ledger immutability at the database layer.
- **`pg` (raw SQL, no ORM):** Keeps the single-client transaction boundary (`BEGIN` → `FOR UPDATE` → ledger writes → `COMMIT`/`ROLLBACK`) completely explicit with zero hidden auto-commits.
- **`zod`:** Declarative request schema validation with `.strict()` mode to reject unknown fields (including spoofed `sender_wallet_id`) and non-integer amounts before touching the database.
- **`jsonwebtoken` + `bcryptjs`:** Minimal server-side Bearer token authentication and salted password hashing for the seeded local test accounts.
- **Vitest + Supertest + React Testing Library:** One fast test runner covering direct PostgreSQL constraint tests, HTTP integration tests, security checks, money-parsing unit tests, and UI recovery tests.

---

## 2. Prerequisites & Quick Start (Fresh Clone to Running App)

**Prerequisites:** Node.js 20+, Docker Desktop (running).

```bash
# 1. Clone the repository and enter the folder
git clone <your-repo-url>
cd open-space-transfer

# 2. Create your local .env file from the template (never commit .env)
cp .env.example .env

# 3. Install workspace dependencies (root, backend, frontend)
npm install

# 4. Start PostgreSQL, wait until healthy, wipe & migrate from zero, and seed test accounts
npm run db:reset

# 5. Run all automated tests (backend DB, integration, security + frontend unit/UI tests)
npm test
```

### Running the App Locally (2 Terminals)

- **Terminal 1 (Backend on `http://localhost:4000`):**
  ```bash
  npm run backend:dev
  ```
- **Terminal 2 (Frontend on `http://localhost:5173`):**
  ```bash
  npm run frontend:dev
  ```
- **Build frontend production bundle:**
  ```bash
  npm run frontend:build
  ```

---

## 3. Seeded Local Test Accounts (Local Dev Only)

All starting balances are funded through a `FUNDING` transaction with matching `DEBIT` (System Wallet) and `CREDIT` (User Wallet) ledger entries—never by writing a balance directly.

| Email | Password (local only) | Wallet Number | Starting Balance |
|---|---|---|---|
| `alice@example.test` | `Password123!` | `1000000001` | ₦50,000.00 (`5000000` kobo) |
| `bob@example.test` | `Password123!` | `1000000002` | ₦10,000.00 (`1000000` kobo) |
| `mallory@example.test` | `Password123!` | `1000000003` | ₦1,000.00 (`100000` kobo) |
| *(System Funding Wallet)* | — | `0000000000` | -₦61,000.00 (`-6100000` kobo) |

**System Funding Wallet design:** Simulated money enters the system through wallet `0000000000` (`wallet_type = 'SYSTEM'`, `user_id IS NULL`). Its balance is the negative sum of all funds issued (`-6,100,000` kobo), keeping the double-entry ledger globally balanced (`SUM(DEBIT) === SUM(CREDIT)`).

To verify the ledger directly in PostgreSQL at any time:
```bash
docker compose exec -T db psql -U app -d transfer < db/verify.sql
```

---

## 4. API Contract (`BASE_URL = http://localhost:4000`)

All responses use the standard envelope:
- Success: `{ "data": { ... }, "error": null }`
- Failure: `{ "data": null, "error": { "code": "...", "message": "...", "details": { ... } } }`

| Endpoint | Auth | Description |
|---|---|---|
| `POST /auth/login` | Public | Body `{ "email", "password" }` → returns short-lived Bearer JWT (`1h`) and user wallet info. |
| `GET /auth/me` | Bearer JWT | Returns the authenticated user's profile and live wallet balance. |
| `POST /transfers` | Bearer JWT + `Idempotency-Key` (UUID) | Executes one atomic, idempotent NGN transfer. Replays return the exact original status & body plus `Idempotent-Replayed: true`. |
| `GET /transfers/status` | Bearer JWT | Query with **exactly one** of `transaction_id`, `reference`, or `idempotency_key`. Only sender or recipient can view (`idempotency_key` is scoped to caller's own keys); all others get `404 NOT_FOUND`. |

---

## 5. Database Schema Constraints & Indexes (`db/migrations/001_schema.sql`)

### Constraints
- `users(email) UNIQUE`: Prevents duplicate user accounts with the same email.
- `wallets(wallet_number) UNIQUE`: Guarantees every wallet has a unique account number.
- `wallets(currency) CHECK (currency = 'NGN')`: Restricts wallets to Nigerian Naira only.
- `wallets(wallet_type) CHECK (wallet_type IN ('USER', 'SYSTEM'))`: Separates customer wallets from the system funding wallet.
- `wallets_non_negative_user_balance CHECK (wallet_type = 'SYSTEM' OR balance >= 0)`: Guarantees no user wallet can ever go below ₦0.00 while allowing the system funding wallet to be negative.
- `wallets_owner_matches_type CHECK (...)`: Guarantees the system wallet has no owner and every user wallet belongs to a user.
- `wallets_one_per_user_currency UNIQUE (user_id, currency)`: Enforces at most one NGN wallet per user.
- `transactions(reference) UNIQUE`: Guarantees every transfer/funding reference is globally unique.
- `transactions(type) CHECK (type IN ('FUNDING', 'TRANSFER'))`: Restricts transaction types to valid operations.
- `transactions(amount) CHECK (amount > 0)` & `transactions(total_debit) CHECK (total_debit > 0)`: Blocks zero or negative monetary amounts.
- `transactions(currency) CHECK (currency = 'NGN')`: Restricts transactions to NGN.
- `transactions(status) CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCESSFUL', 'FAILED'))`: Enforces the exact four allowed lifecycle states.
- `transactions(narration) CHECK (char_length(narration) <= 100)`: Enforces the 100-character narration limit at the database layer.
- `transactions_distinct_wallets CHECK (sender_wallet_id <> recipient_wallet_id)`: Prevents a wallet from transferring to itself.
- `transactions` foreign keys (`sender_wallet_id`, `recipient_wallet_id` → `wallets(id)`): Guarantees every transaction references real wallets.
- `ledger_entries(direction) CHECK (direction IN ('DEBIT', 'CREDIT'))`: Restricts postings to valid double-entry directions.
- `ledger_entries(amount) CHECK (amount > 0)`: Blocks zero or negative ledger postings.
- `ledger_entries_unique_posting UNIQUE (transaction_id, wallet_id, direction)`: Prevents duplicate DEBIT or CREDIT entries for the same transaction and wallet.
- `ledger_entries` foreign keys (`transaction_id` → `transactions(id)`, `wallet_id` → `wallets(id)`): Preserves referential integrity of the ledger.
- `trg_ledger_entries_immutable` (`BEFORE UPDATE OR DELETE` trigger): Enforces append-only ledger immutability in PostgreSQL.
- `idempotency_keys_unique_user_key UNIQUE (user_id, key)`: Enforces per-user idempotency key uniqueness at the database level (no check-then-insert race).
- `idempotency_keys` foreign keys (`user_id` → `users(id)`, `transaction_id` → `transactions(id)`): Links every key to its owner and committed transaction.

### Indexes
- `idx_ledger_entries_wallet_id` on `ledger_entries(wallet_id)`: Accelerates per-wallet ledger sums in `db/verify.sql`.
- `idx_ledger_entries_transaction_id` on `ledger_entries(transaction_id)`: Accelerates fetching the DEBIT/CREDIT pair for a transaction.
- `idx_transactions_sender_wallet` on `transactions(sender_wallet_id)`: Accelerates sender authorization checks in `GET /transfers/status`.
- `idx_transactions_recipient_wallet` on `transactions(recipient_wallet_id)`: Accelerates recipient authorization checks in `GET /transfers/status`.
- `idx_idempotency_keys_tx_id` on `idempotency_keys(transaction_id)`: Accelerates joins between `idempotency_keys` and `transactions`.
- *(Additional B-tree indexes are automatically created by PostgreSQL for every `PRIMARY KEY` and `UNIQUE` constraint above, including `transactions(reference)` and `idempotency_keys(user_id, key)`.)*

---

## 6. Documented Design & Policy Decisions

1. **Rejected-request & failed-outcome policy (Task 3b.3 & Task 4c.2):** Every business rejection (`INSUFFICIENT_FUNDS`, `INVALID_RECIPIENT`) and mid-transaction error (`INTERNAL_ERROR`) rolls back the entire database transaction—leaving **no** `transactions` row, **no** `ledger_entries`, and **no** stored `idempotency_keys` row. Retrying with the same key re-evaluates the request cleanly and never creates partial records.
2. **Sender derivation & unknown fields (Task 2a.2):** The sender wallet is always derived from the verified JWT (`req.user.id`). `zod.object(...).strict()` rejects any unknown body field—including `sender_wallet_id` or `user_id`—with `400 VALIDATION_ERROR`.
3. **Status visibility (`PENDING` / `PROCESSING`):** Inside `executeTransfer()`, the transaction row is inserted as `PENDING`, updated to `PROCESSING`, and updated to `SUCCESSFUL` inside the single `BEGIN ... COMMIT` transaction. Because uncommitted writes are invisible under PostgreSQL's Read Committed isolation, external sessions only observe committed `SUCCESSFUL` transactions.
4. **Dev-only failure simulation (Task 4d):** `X-Simulate-Failure: mid-transaction` (throws after `DEBIT` entry) and `X-Simulate-Failure: delay-after-commit` (sleeps 15s after `COMMIT`) are active **only** when `ENABLE_FAILURE_SIMULATION=true` **and** `NODE_ENV !== 'production'`. Otherwise the header is ignored.
5. **Security boundary (Section 3.6):** Clients can only reach financial tables through the authenticated Express API (`POST /transfers`, `GET /transfers/status`). No direct database client, PostgREST endpoint, or callable transfer RPC is exposed to browsers.

---

## 7. Testing & Scenario-to-Test Map

Run every automated test (PostgreSQL DB tests, backend integration/security tests, and frontend unit/UI tests) with one command:
```bash
npm test
```
Tests run against the separate `TEST_DATABASE_URL` (`transfer_test`) so your local development database is untouched.

| Scenario ID | Coverage / Method | Location |
|---|---|---|
| `SET-01` | Manual (fresh clone + README commands + `npm run frontend:build`) | This README |
| `SET-02` | Automated DB test + `npm run db:reset` | `tests/db.test.js` |
| `SET-03` | Automated DB test | `tests/db.test.js` |
| `SET-04` | Automated DB test | `tests/db.test.js` |
| `SET-05` | Automated secret & `.env.example` check | `tests/security-and-secrets.stage6.test.js` |
| `SET-06` | Manual review of migrations & Section 5 above | `db/migrations/001_schema.sql`, `README.md` |
| `TXN-01` | Automated integration test | `tests/transfers.stage2.test.js` |
| `TXN-02` | Automated integration test | `tests/transfers.stage2.test.js` |
| `TXN-03` | Automated integration test | `tests/transfers.stage2.test.js` |
| `TXN-04` | Automated integration test | `tests/transfers.stage2.test.js` |
| `TXN-05` | Code review (single `client`, single `BEGIN...COMMIT`) | `backend/src/services/transferService.js` |
| `TXN-06` | Automated integration test | `tests/transfers.stage2.test.js` |
| `IDM-01` | Automated integration test | `tests/idempotency.stage3.test.js` |
| `IDM-02` | Automated integration test | `tests/idempotency.stage3.test.js` |
| `IDM-03` | Automated integration test | `tests/transfers.stage2.test.js` |
| `IDM-04` | Automated DB test | `tests/db.test.js` |
| `IDM-05` | Automated integration test (failure simulation) | `tests/status-and-failures.stage4.test.js` |
| `IDM-06` | Automated integration test (failure simulation) | `tests/status-and-failures.stage4.test.js` |
| `IDM-07` | Automated integration test | `tests/idempotency.stage3.test.js` |
| `IDM-08` | Automated integration test | `tests/idempotency.stage3.test.js` |
| `LED-01` | Automated integration + DB assertion | `tests/transfers.stage2.test.js` |
| `LED-02` | Automated DB test running `db/verify.sql` | `tests/db.test.js`, `tests/transfers.stage2.test.js` |
| `LED-03` | Automated DB test | `tests/db.test.js` |
| `LED-04` | Automated security + DB immutability test | `tests/security-and-secrets.stage6.test.js` |
| `STS-01` | Automated DB test | `tests/db.test.js` |
| `STS-02` | Automated integration + DB assertion | `tests/transfers.stage2.test.js` |
| `STS-03` | Automated integration + DB assertion | `tests/transfers.stage2.test.js` |
| `STS-04` | Automated integration test (`mid-transaction`) | `tests/status-and-failures.stage4.test.js` |
| `STS-05` | Automated integration test (`delay-after-commit`) | `tests/status-and-failures.stage4.test.js` |
| `STS-06` | Automated integration test | `tests/status-and-failures.stage4.test.js` |
| `STS-07` | Automated integration test | `tests/status-and-failures.stage4.test.js` |
| `SEC-01` | Automated integration test | `tests/transfers.stage2.test.js`, `tests/status-and-failures.stage4.test.js` |
| `SEC-02` | Automated security test | `tests/security-and-secrets.stage6.test.js` |
| `SEC-03` | Automated security + DB test | `tests/security-and-secrets.stage6.test.js` |
| `SEC-04` | Automated security test | `tests/security-and-secrets.stage6.test.js` |
| `SEC-05` | Automated integration test | `tests/status-and-failures.stage4.test.js` |
| `FE-01` | Automated UI test | `frontend/src/TransferScreen.test.jsx` |
| `FE-02` | Automated unit test (money helpers) | `frontend/src/TransferScreen.test.jsx` |
| `FE-03` | Automated UI test | `frontend/src/TransferScreen.test.jsx` |
| `FE-04` | Automated UI test | `frontend/src/TransferScreen.test.jsx` |
| `FE-05` | Automated UI test | `frontend/src/TransferScreen.test.jsx` |
| `FE-06` | Automated integration (`STS-05`/`IDM-06`) + manual with `delay-after-commit` | `tests/status-and-failures.stage4.test.js` |
| `FE-07` | Automated UI recovery test + manual browser refresh test | `frontend/src/TransferScreen.test.jsx` |
| `FE-08` | Automated UI test | `frontend/src/TransferScreen.test.jsx` |
