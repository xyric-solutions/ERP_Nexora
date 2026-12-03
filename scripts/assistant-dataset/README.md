# Assistant Scale Test dataset

Seeds the company **"Juniper Lantern Works — Scale Test"** (CO-003) in the local
synthetic tenant `nexora-assistant-synthetic`. It gives the Nexora Assistant a large,
realistic and fully deterministic dataset. This is Phase 1 of the assistant
phased development plan.

```powershell
# Local stack only (tmp/local-setup). Take a pg_dump restore point first.
npx tsx scripts/assistant-dataset/seed.ts --scale=0.05 --trial=7    # quick trial in its own company
npx tsx scripts/assistant-dataset/verify-dataset.ts --run=trial-7
npx tsx scripts/assistant-dataset/seed.ts                           # full volumes (about 17 minutes)
npx tsx scripts/assistant-dataset/verify-dataset.ts                 # compare expected results with Nexora
npx tsx scripts/assistant-dataset/verify-counts.ts                  # assistant counts against SQL count(*)
npx tsx scripts/assistant-dataset/ask.ts "How many approved sales orders are there?"   # ask the assistant
npx tsx scripts/assistant-dataset/bench.ts [--http] [--rounds=5]    # latency p50/p95, slowest SQL
npx tsx scripts/assistant-dataset/ask.ts --ai "How can we improve cash flow?"  # with Gemini (GEMINI_API_KEY in .env)
npx tsx scripts/assistant-dataset/evaluate-gemini.ts [--only=help]   # golden set against real Gemini
```

`evaluate-gemini.ts` asks the golden evaluation set (`tests/fixtures/assistant/golden-set.ts`,
over 200 prompts: off-topic, non-English, data, help, advice, greetings and prompt
injection) through the full pipeline with real Gemini and checks the Phase 5 exit
criteria. It makes real API calls (one or two per prompt); every answer is written
to `tmp/assistant-dataset/gemini-eval.json`.

`bench.ts` asks 52 realistic questions (records, directories, topics, reports),
reports p50/p95, the slowest questions, the answers that run the most SQL, and the
statements that took the most time, ready for `EXPLAIN ANALYZE`. With `--http`
each question goes through the Express app, including session loading and the
Redis rate limiter.

Before re-seeding into a restored database, move the old `progress-full.jsonl` and
`run-full.json` out of `tmp/assistant-dataset/`, or the run resumes from them.

Steps run in one global date order. A trial therefore cannot be extended with a new
module afterwards: use a fresh `--trial=N`, which gets its own company
("Juniper Lantern Works — Scale Trial N"), idempotency keys and progress log.

What gets seeded, in order:

1. **Company setup.** Chart of accounts, PKR base currency, USD with monthly rates,
   two fiscal years of open periods, and company access for the checker and poster.
2. **Masters and opening balances.** Projects, locations, warehouses, categories,
   banks, customers, suppliers and products; opening stock and capital; tax
   definitions and bills of materials.
3. **Dated timeline.** Sales, procurement, bank receipts, payments and transfers,
   manual journals, fixed-asset purchases and manufacturing, all in date order.
4. **After the timeline.** Asset capitalisation, monthly depreciation and disposals;
   budgets; HR (governed hires); fleet.

## Safety

- `guard.ts` refuses to run unless both database URLs point at
  `127.0.0.1:55435/nexora` with the expected roles and the synthetic tenant exists.
- CO-001 (the original synthetic company) and CO-002 (the isolation probe) are never written to.
- All writes go through the existing repositories and workflows: submit, approve, post.
  Raw SQL is used only where the existing seed already uses it, for company access rows.
- Every write has a deterministic idempotency key `asst-scale-<entity>-<n>[-<action>]`.
  Replaying a key with the same payload returns the stored result. The progress
  log under `tmp/assistant-dataset/` lets an interrupted run resume.

## Constraints from the ERP (why the seeder works the way it does)

### Company setup

The administration "create company" endpoint has no implementation. Use
`SourceChartTemplateRepository.initializeBusiness` **without** `company_id` instead.
It creates CO-003 with its chart, PKR base currency, AR/AP policy and transfer/FX policy.

That call does not create:

- **Fiscal calendars.** Create FY2025-26 and FY2026-27 with `SourceFiscalCalendarRepository.create`.
  Periods start as `soft_close`, so open them with `SourceFinancePeriodRepository.change`.
- **USD.** Activate it with `SourceFinanceCurrencyRepository.activateCompanyCurrency`.
- **Bank ledger nominals.** Create them through the governed bank nominal flow.

Other setup rules:

- **Exchange rates.** Rates are per company. Load **all** rates before creating any document;
  a rate added later makes reviews stale (`SALES_REVIEW_STALE`).
- **Company access for checker and poster.** Grant it with `is_default=false`. A second
  default row is silently skipped by a partial unique index.

### Ordering

Every rule below that involves dates is satisfied by running all steps in date order.

| Area | Rule |
|---|---|
| Fiscal periods | Every posting needs one open period covering its date. |
| Bank settlements | Rejected if the bank's ledger has later-dated posted activity (`BANK_DATE_CONFLICT`). |
| Stock movements | Must be chronological per product and warehouse (`STOCK_DATE_CUTOFF`). |
| Opening stock | Only one opening per product and warehouse. |
| Purchase bills | Tracked goods need **posted stock receipts** dated on or before the bill. Post the receipt first, then recognise the bill. |
| Supplier payments | Checked against the all-time bank balance, so banks must be funded first. |
| Fleet fuel and maintenance | Dates must be no later than today. Each fuel odometer must be strictly greater than the vehicle's last reading. |
| Fixed assets | The creator can never approve or activate (`ASSET_SELF_APPROVAL_DENIED`). Disposal dates must be no later than today. |

### Lifecycles

**Sales**

1. Approve the document (the maker may approve when there is no named approver).
2. `subledger.prepareSales` → submit (maker) → approve (checker) → post (poster).

Further rules:

- Customers need `configureParty` with a large `credit_limit` before posting.
- To control ageing, give invoices an explicit `due_date` with `payment_term: null`.
- **Customer payments** are subledger `settlement` operations allocated to invoice
  open items. The open item id equals the posting operation id. Bank receipts
  cannot touch accounts receivable.
- **Credit notes** create a separate negative open item. Post an `offset` to
  reduce the invoice balance.
- **Deliveries** need stock on hand and `sales.prepareStock`, then the stock
  submit → approve → post chain.

**Procurement**

1. Request → RFQ → order → receipt → bill. Each step: submit, then the assigned approver approves.
2. Set the approver on the request; later documents inherit it.
3. Goods receipt: a stock movement of kind `receipt`, then submit → approve → post.
4. Bill: `subledger.preparePurchase`, then the same chain.
5. Payment: needs `payment_details.bank_account_id`, then `preparePurchase`, then the same chain.

**Banking**

- Bank payments are not checked against the balance, so the plan keeps accounts
  funded itself. The Head Office Cash account only pays petty expenses (one line of
  PKR 500–25,000). Before any day on which a non-operating account would fall below
  its floor (PKR 100,000 for cash, PKR 1,000,000 for banks), the plan adds a top-up
  transfer from the Operating Bank, dated the day before. Fixed assets are paid
  from the Operating Bank. `verify-dataset.ts` checks that no account is ever
  overdrawn in the plan.
- Receipts and payments post to nominal accounts only.
- The approver is set at submit.
- Maker, checker and poster must all be different users.

**Manual journals**

- Use chart-managed nominals only.
- `decide(action: "post")` approves and posts in one step.

**Other modules**

- **Manufacturing.** Material issues must match the approved recipe's product
  *and warehouse*, so BOM lines carry each component's warehouse. Only one BOM is
  allowed per finished product.
- **Budgets.** Allocations must use periods of the plan's own fiscal calendar. The
  assistant compares actuals with allocations per account per month.
- **Fixed assets.** Use `calculation_basis: "legacy_monthly"`. Make cost a whole
  multiple of the useful life and start depreciation on the 1st of a month, so
  straight-line monthly depreciation is exact.
- **HR.** A branch's parent is a division and a department's parent is a branch.
  The working pattern must be one of `on_site`, `hybrid`, `remote` or `client_site`.
- **Customers.** Finance terms (`configureParty`) can only be set on active customers.

### ERP bugs found by verification

- **Budget report crash** (fixed in `8e6958e`). A purchase commitment on an
  unbudgeted account made the budget report, and the assistant's budget answer, fail
  schema validation.
- **Depreciation runs could not post more than about 12 assets** (fixed in
  `38f95ad`). Posting copied every asset's run detail into `payloadHashMaterial`,
  which the finance posting service caps at 4 KB. The run was created and approved,
  then failed at post. It now hashes a digest of the details. The seeder still
  depreciates in runs of 8 assets, which is harmless and keeps its idempotency keys
  stable.
- **An approved depreciation run cannot be rejected or cancelled** (open). If posting
  fails for any other reason, the run stays approved and keeps reserving its assets
  for that period.

### Known assistant behaviours this dataset exposes (Phase 2 work)

- Fixed in Phase 2: `belowLowStockLevel` ignored tracked products with no stock
  entries (NULL on-hand), and counts with a status or date filter, or on lists
  without a total, failed beyond 400 records. `verify-counts.ts` covers the latter.
- Every seeded order is created (entered in Nexora) on the day the seeder runs,
  whatever its order date. Questions about sales orders in a period (`ordersInPeriod`)
  answer with both counts, by creation date and by order date, and say which is which.
- The budget "exceeded" answer only reviews plans whose fiscal year contains today.
- Evidence lists are capped at 21 rows.
