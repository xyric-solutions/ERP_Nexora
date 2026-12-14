# Standard bank statement upload

Use `nexora-bank-statement-template.xlsx` for normal entry. It contains an empty
`Statement` sheet and a separate `Guide` with examples. Examples are never read
by the standard ERP import. The CSV alternative contains only the column headers.
Fill actual transactions before uploading either file.

1. On **Statement**, keep row 1 and enter transactions from row 2.
2. Enter dates as `yyyy-MM-dd`, for example `2026-12-14`.
3. **Payment** is money leaving the bank; **Receipt** is money entering it.
   Fill exactly one with a positive numeric amount. Leave the other blank or zero.
4. Fill **Ref No.** or **Detail** on every row. Do not add opening/closing balance
   lines, totals, bank titles or currency symbols to the transaction table.
5. Keep all headers, including optional columns. Use one account/currency per
   file, at most 1,000 transactions and 25 MiB. Correct red-highlighted cells.
6. In **Banking > Import Statement**, start a new import, select the bank, enter
   **Statement Ref. No.**, select **Standard columns** and **yyyy-MM-dd**, attach
   the completed file, and click **Upload**. Review and **Validate Statement**
   before finalization.

Running Balance is optional and ignored by Standard columns; use Edit mapping
to include that evidence if required. Account, Transaction Type and Payment Mode
are descriptive text; Account does not require a ledger code.

For CSV, keep UTF-8 encoding and comma separators. Quote any value containing a
comma. Excel entry validations do not apply to CSV. Pasting may bypass Excel
validation, so review the red highlights and the server preview.

## Verification

- Four existing statement importer test files: 56 tests passed.
- Both sheets were rendered and visually reviewed.
- The saved XLSX retains date/amount validation, error highlighting and frozen
  headers. No native Excel application interaction was performed.
- An independently filled copy passed the actual ERP parser and row validation
  with both payment and receipt transactions for all four supported date formats.
- The empty Statement sheet contained zero transactions; Guide examples and
  unused formatted rows were ignored.
- CSV passed the actual parser with ISO dates and quoted comma-containing text.

The reported recurring error has not yet been reproduced because its message
and failing file headers were not supplied. File templates cannot repair API,
permission or object-storage failures. No real bank data was imported, and no
application source or posting behavior was changed.
