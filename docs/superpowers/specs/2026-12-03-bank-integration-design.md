# Bank integration and balance controls

## Goal

Connect posted banking movements from transfers, payments, receipts, sales and purchases to the bank account balances, and prevent outgoing transactions that exceed the source account's funds.

## Design

- Preserve the existing approval and posting stages and their authorization, audit and idempotency controls. Approval alone does not post a transaction.
- Trace each sales and purchase workflow to identify actual cash movements; invoices alone do not move bank funds.
- Use posted journal movements as the source of account balances. Correct integration gaps without duplicating existing accounting entries.
- Check outgoing movements against the source account's posted balance in its currency within the posting transaction. Coordinate concurrent postings so they cannot both spend the same funds. Include applicable charges and reversals where they withdraw funds.
- Keep tenant and company isolation and preserve existing currency conversion rules. Do not automatically post or alter historical approved transactions.
- Add focused coverage for posting, insufficient funds, concurrency, idempotency, reversals, and sales and purchase integration as applicable; run relevant checks and document limitations.

## Existing behavior observed

The transfer posting operation requires an approved transfer and invokes the finance posting service inside a transaction. The bank account directory calculates its ledger balance from posted or reversed journal entries in the bank account currency. The transfer shown as approved may therefore need a separate authorized posting operation before it affects balances.
