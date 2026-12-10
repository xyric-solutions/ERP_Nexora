# Transaction currency and Journal cash-account support

The owner requested a Currency field between Date and Ref. No., consistently
across monetary transaction forms. Preserve the existing PKR Cash on Hand
nominal and its accounting history; do not create a replacement cash account.

## Behavior

- Use Date, Currency, Reference as the common header order. Retain native labels,
  tab order, responsive wrapping, shared controls and semantic theme tokens.
- Selectable currencies come from the authenticated company's active currencies.
  Account-specific receipts/payments derive currency from the chosen account;
  display it without allowing an inconsistent override. Transfers retain both
  source and destination currencies. Base-only workflows show their base currency.
- Manual Journals default to company base currency and allow a transaction
  currency. Selecting PKR exposes existing eligible PKR bank/cash nominals.
  All lines in a Manual Journal use its transaction currency. General nominal
  and same-currency bank eligibility remain server-authoritative.
- Resolve an effective company-owned exchange rate for the journal date. Store
  original amounts/currency and rate evidence. Use the shared Finance posting
  service to derive USD/base amounts, enforce precision/balance and post atomically.
  Refreshing a draft resolves rate evidence again. Changed evidence at submission
  or posting requires refresh/review rather than an implicit accounting change.
- Existing Journal records and older API callers retain base-currency behavior.
  Recurring templates remain base-currency workflows with a visible fixed currency.
  Approval, maker/checker, version, idempotency, audit and reversal rules remain.

## Implementation boundaries

Extend the shared Journal contracts and generated client compatibly; keep all
validation and posting in server/api. Add a Finance migration for nullable
transaction-currency/rate evidence and independent trigger enforcement. Never
rewrite historical Journal amounts, currencies or account configuration.

Share only the Currency presentation field across features. Existing feature
adapters retain ownership of currency selection and supported financial behavior.
Inventory entry forms, adapt monetary forms, and document screens whose currency
is inherited or fixed. Do not add financial inputs to unrelated master/detail pages.

## Validation and release

Cover backward-compatible USD entries, PKR Cash on Hand selection, missing or
changed company rates, scale and rounding, inactive/cross-company/cross-currency
accounts, draft/submit/post/replay/reversal, and immutable historical evidence.
Exercise real posting only in disposable test data. Verify contracts, integration,
unit, type, lint, theme and production build checks plus responsive light/dark
browser coverage. Use an additive migration and verified local release with rollback;
do not post or change any owner financial transaction during verification.
