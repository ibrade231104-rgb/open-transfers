# Task 7: Written Questions

## Question 1: Atomicity
> How does your implementation guarantee that a transfer is atomic? Name the function and the transaction boundary, and explain why several separate database writes that each commit on their own would not be one transaction.


The executeTransfer() function in transferService.js guarantees atomicity by placing all transfer operations between BEGIN and COMMIT. If any operation fails, it executes ROLLBACK, undoing all changes. Separate database writes that commit independently are not atomic because one could succeed while another fails, leaving inconsistent wallet balances and ledger records.

## Question 2: Double-entry ledger
> Why does your system record a debit entry and a credit entry for every transfer instead of only updating balances? How would you prove that every balance is correct?

The system records both a DEBIT and a CREDIT entry to maintain a complete record of money leaving the sender's wallet and entering the recipient's wallet. Updating balances alone would not provide a reliable transaction history or audit trail. The two entries ensure that every transfer is recorded from both sides. To prove that balances are correct, I would calculate each wallet's balance using db/verify.sql (SUM(CREDIT) - SUM(DEBIT) in ledger_entries, since funding is also a ledger entry) then compare the result with the actual balance stored in the wallets table

## Question 3: Idempotency
> How does your implementation stop the same transfer from executing twice, and what part does the database constraint play? Why must a reused key with a different payload be rejected, and why is disabling the button in the frontend not enough?

to ensure the same transfer is not executed twice. The database has a unique constraint on (user_id, key), so the same user cannot register the same key more than once. If the key is reused with a different payload, the system rejects it because it may represent a different transfer and could cause incorrect results. Disabling the frontend button is not enough because users can refresh, retry requests, or send duplicate requests directly to the backend. Therefore, the backend and database enforce duplicate protection.

## Question 4: Failed transfers
> What does your system record when a transfer fails for insufficient funds, and when it fails partway through the transaction? Why are there no ledger entries in either case?

When a transfer fails due to insufficient funds, the system rejects it before creating the transaction and ledger entries. If it fails partway through the transaction, the system executes ROLLBACK, undoing all database changes made within that transaction. There are no ledger entries in either case because ledger entries are only committed when the entire transfer succeeds. The frontend receives an error and displays a failed transfer state.

## Question 5: Reversals (design only)
> A SUCCESSFUL transfer must be undone. Using your schema, explain how you would reverse it: which new transaction and ledger entries would you write, what happens to the original transaction and its entries, and how would you stop it being reversed twice? How is a reversed transfer different from a failed one?

To reverse a successful transfer, I would create a new transaction with a reversal type and link it to the original transaction. I would write two new ledger entries: a DEBIT from the original recipient and a CREDIT to the original sender. The original transaction and its ledger entries would remain unchanged for audit purposes. I would use a unique database constraint or reversal record linked to the original transaction to prevent it from being reversed twice. A reversed transfer was originally successful and later undone, while a failed transfer never successfully completed.

## Question 6: Reconciliation (design only)
> How would you reconcile your `transactions` table against your ledger? Name the mismatches you would look for (for example, a SUCCESSFUL transaction without both entries, or a balance that differs from its ledger sum), what should happen when one is found, and why reconciliation must never change financial records.

I would compare the transactions table with the ledger_entries table and the balances in the wallets table. I would look for successful transactions without matching DEBIT and CREDIT entries, missing or duplicate entries, unequal debit and credit amounts, and wallet balances that differ from their ledger calculations. Any mismatch should be flagged for investigation and reported to an administrator. Reconciliation must never change financial records because its purpose is to detect errors, not secretly modify transaction history or balances.

## Question 7: Lost response
> A transfer commits, but the frontend never receives the response. What does the user see, and how does your app find the real outcome without sending a second transfer?

If the transfer commits but the frontend does not receive the response, the user sees a pending confirmation state. The app uses the saved idempotency key to check the transfer status through the backend status endpoint. If the backend confirms that the transfer was successful, the frontend displays the successful transfer details and updated balance. It does not send another transfer request, preventing duplicate transactions.

## Question 8: Refresh during processing
> What happens when the user refreshes the page while a transfer is processing? Where is the idempotency key kept, and why there?

When the user refreshes the page, the app restores the authentication session and retrieves the pending transfer details and idempotency key from sessionStorage. It then checks the transfer status with the backend instead of submitting the transfer again. The key is kept in sessionStorage because it survives page refreshes within the browser tab but is cleared when the tab's session ends.

## Question 9: Why server-side
> Why must the balance check and the ledger writes run on the server (backend and database), even though your screen already validates the input?

The balance check and ledger writes must run on the backend because frontend validation can be bypassed or manipulated by users. The backend can securely verify the sender's balance using the database and prevent unauthorized changes. Database transactions and row locks also protect against simultaneous transfers that could cause incorrect balances. This ensures that financial operations are controlled by trusted server-side logic rather than the user's browser.

## Question 10: Testing approach
> How did you test that your transfer is atomic and idempotent? Name one test that would fail if the transfer were not atomic, and explain why it would fail.
I tested atomicity by simulating a failure after the DEBIT entry was written but before the CREDIT entry was created. The test checks that the transaction is rolled back and that neither ledger entry nor wallet balance update remains. Without atomicity, the debit could remain even though the credit failed, causing money to disappear from the sender's wallet. I also tested idempotency by submitting the same request with the same key and checking that it did not execute twice.