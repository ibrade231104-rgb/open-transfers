# Transfer Lifecycle

## 1. Sequence Diagram

```mermaid
sequenceDiagram
    participant A as Alice
    participant F as Frontend (TransferScreen)
    participant Auth as Auth Middleware
    participant B as Backend (POST /transfers)
    participant DB as PostgreSQL (Transaction)

    A->>F: confirms ₦5,000 transfer to Bob
    F->>F: creates & saves Idempotency-Key in sessionStorage
    F->>B: POST /transfers (token, Idempotency-Key, details)
    B->>Auth: verify JWT token
    Auth-->>B: authenticated user (Alice)
    B->>B: checks idempotency key & input validation
    B->>DB: BEGIN + claim key in idempotency_keys
    DB->>DB: lock wallets (FOR UPDATE), check recipient & balance
    DB->>DB: insert transactions (PENDING -> PROCESSING)
    DB->>DB: write DEBIT & CREDIT in ledger_entries + update wallets
    DB-->>B: set SUCCESSFUL, save response to idempotency_keys, COMMIT
    B-->>F: 200 OK (SUCCESSFUL)
    F-->>A: clears saved key & shows Transfer Successful

    opt Recovery (timeout, lost response, or refresh)
        F->>B: GET /transfers/status?idempotency_key=...
        B->>DB: look up status in idempotency_keys & transactions
        DB-->>B: authoritative status (SUCCESSFUL or not found)
        B-->>F: 200 status (or 404 to retry with same key)
    end
```
## 2. Successful Transfer Walkthrough
Step 1 — Confirm Transfer
- Files & functions: TransferScreen.jsx (handleConfirm, executeSend), pendingTransfer.js (generateIdempotencyKey, savePendingTransfer), api.js (submitTransferRequest).
- Read/written: A unique idempotency key and pending transfer details are saved in sessionStorage, then a POST request carrying the transfer details and key is sent to the backend.
- Alice's screen: She sees a processing/loading screen while the transfer is being handled.
Step 2 — Backend Authentication & Validation
- Files & functions: auth.js (requireAuth), idempotencyKey.js (requireIdempotencyKey), transfers.js (transferBodySchema.safeParse).
- Read/checked: The backend checks the authorization header for a valid JWT, verifies the idempotency key header and validates the request body, including recipient, amount and currency.
- Alice's screen: She still sees the processing/loading screen while the backend validates her request.
Step 3 — Opening DB Transaction, Claiming Key & Locking Wallets
- Files & functions: hash.js (hashCanonicalPayload), transferService.js (executeTransfer).
- Read/written: The backend hashes the transfer payload, executes BEGIN, inserts the unique key into idempotency_keys using ON CONFLICT DO NOTHING, then reads and locks both wallet records using SELECT ... FOR UPDATE and checks that Alice has sufficient balance.
- Alice's screen: She still sees the processing/loading screen while the database verifies and prepares the transfer.
Step 4 — Recording the Transfer, Ledger Entries, Balance Updates & COMMIT
- Files & functions:
- backend/src/lib/reference.js — generateReference
- backend/src/services/transferService.js — executeTransfer
- What is written:
1. A reference is generated for the transfer.
2. A record is created in transactions, moving through PENDING → PROCESSING → SUCCESSFUL.
3. Two entries are written to ledger_entries: DEBIT for Alice and CREDIT for the recipient.
4. Both wallet balances are updated.
5. The response is saved in idempotency_keys.
6. COMMIT saves all the changes together in PostgreSQL.
- What does Alice see?

  Alice still sees the processing/loading screen while the backend completes the transfer. She does not see the individual database operations.
Step 5 — Returning the Response & Showing Success
Files & functions:
- backend/src/routes/transfers.js — sendSuccess
- frontend/src/TransferScreen.jsx — executeSend, refreshBalance
- frontend/src/pendingTransfer.js — clearPendingTransfer
- What is read/written:
1. The backend returns a 200 OK response containing the successful transaction details in JSON.
2. The frontend receives the response.
3. clearPendingTransfer removes the saved pending transfer details and idempotency key from sessionStorage.
4. refreshBalance retrieves the updated wallet balance.
- What does Alice finally see?
Alice sees the successful transfer screen, with the transaction details and updated wallet balance.
## 3. Failure Paths
1. Insufficient funds
- Backend: executeTransfer checks Alice's balance. If it is insufficient, the transaction is rolled back and the backend returns 422 INSUFFICIENT_FUNDS.
- Frontend: clearPendingTransfer removes the saved transfer details from sessionStorage.
- What Alice sees: The Failed screen, explaining that she has insufficient funds. She can return to the transfer form and enter a smaller amount or add funds.
2. Error partway through (mid-transaction)
- Backend: The simulated error occurs after the DEBIT entry. ROLLBACK reverses the database changes, including the DEBIT, transaction record and idempotency record.
- Frontend: Alice enters Pending confirmation. The status check returns 404 because the rolled-back transfer record does not exist.
- What Alice sees: The exact button and final screen depend on how the frontend handles a 404 response. I can't confidently name the button without checking that part of TransferScreen.jsx.
Important: A 404 here does not mean the transfer succeeded. The database transaction was rolled back.
3. Response lost after COMMIT (delay-after-commit)
- Backend: The transfer has already been committed successfully, but the response arrives too late.
- Frontend: The 8-second timeout causes Alice to enter Pending confirmation. The status endpoint then finds the transaction and returns 200 SUCCESSFUL.
- What Alice finally sees: The Successful transfer screen, showing the transaction details and updated balance.
4. Page refresh while processing
- Frontend: App.jsx restores Alice's JWT. TransferScreen.jsx loads the saved transfer details using loadPendingTransfer() and checks the existing transaction's status.
- Backend: The status endpoint checks the existing idempotency key. No new transfer is submitted.
- What Alice finally sees: If the status check confirms success, she sees the Successful transfer screen with the transaction details and updated balance.
## 4. Status Visibility Outside the Database
PENDING: This status is created inside the database transaction after BEGIN. Other database sessions cannot see it because it has not been committed.

2. PROCESSING: The transaction is updated to PROCESSING, but this update is also uncommitted. Therefore, other sessions still cannot see it.

3. SUCCESSFUL: This becomes visible to other database sessions only after COMMIT. At that point, the successful transaction and its related ledger and wallet changes become visible together.

4. FAILED: Under the documented rollback policy, a failed transfer is rolled back rather than saved with a FAILED status. Therefore, other sessions do not see a persisted FAILED transaction record. The frontend receives an error response and displays the failure to Alice.