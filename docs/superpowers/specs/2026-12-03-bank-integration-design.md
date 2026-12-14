# Bank integration and balance controls

## Goal

Connect posted banking movements from transfers, payments, receipts, sales and purchases to the bank account balances, and prevent outgoing transactions that exceed the source account's funds.

## Design

- Per the user's updated requirement, provide an explicit Approve & Post action for transfers when the approver has both approval and posting permissions. The versioned decision request accepts optional `post_on_approval: true`; approval, immutable journal, audit, funds checks and final posted state commit atomically. Failure rolls everything back to submitted.
- Preserve company-scoped permissions, assigned approval, maker separation and governed global-administrator overrides. For the combined action, an independent approver with posting authority may also be the poster; standalone posting retains its independent-poster rule. Approval-only users retain the separate authorized posting workflow. Older clients omitting the optional flag preserve their existing behavior.
- Trace each sales and purchase workflow to identify actual cash movements; invoices alone do not move bank funds.
- Use posted journal movements as the source of account balances. Correct integration gaps without duplicating existing accounting entries.
- Check outgoing movements against the source account's posted balance in its currency within the posting transaction. Coordinate concurrent postings so they cannot both spend the same funds. Include applicable charges and reversals where they withdraw funds.
- Keep tenant and company isolation and preserve existing currency conversion rules. Do not automatically post or alter historical approved transactions.
- Add focused coverage for posting, insufficient funds, concurrency, idempotency, reversals, and sales and purchase integration as applicable; run relevant checks and document limitations.

## Existing behavior observed

The transfer posting operation requires an approved transfer and invokes the finance posting service inside a transaction. The bank account directory calculates its ledger balance from posted or reversed journal entries in the bank account currency. Historical approved transfers still require an explicit authorized Post action. New Approve & Post decisions create their journals in the approval transaction and immediately affect balances.
