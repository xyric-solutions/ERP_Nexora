# Transaction currency implementation

1. Inventory monetary entry surfaces and record existing selection/derived/fixed
   currency behavior. Preserve the active working tree and local runtime baseline.
2. Extend Journal contracts, company currency options and server rate authority.
   Add nullable FX evidence and independent database guards; keep legacy records
   and recurring generation compatible.
3. Wire Manual Journal Date / Currency / Reference controls, company rate display,
   draft validation, persisted details, review and shared Finance posting/reversal.
4. Reuse a shared Currency field across monetary entry forms. Derive account-owned
   currencies and retain supported invoice, AP/AR, transfer and base-only semantics.
5. Test nominal eligibility, conversion, rate changes, scale, permissions,
   lifecycle and replay on disposable data; test headers and keyboard/responsive
   states. Generate/check API contracts and run type/lint/theme/build checks.
6. Verify a packaged local candidate, migrate additively with recorded local
   before/after invariants, activate with rollback and confirm the real API
   returns the existing PKR cash nominal without writing a financial transaction.
   Record coverage, evidence and remaining limitations in the existing runbook
   and UI migration checklist.
