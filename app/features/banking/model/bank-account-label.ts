import type { BankStatementImportOptions } from "@nexora/contracts";

type AccountLabelFields = Pick<
  BankStatementImportOptions["bank_accounts"][number],
  "account_name" | "currency" | "account_number_masked"
>;

/** Internal account references are identifiers, not account numbers. */
export function bankAccountLabel(account: AccountLabelFields): string {
  return [account.account_name, account.currency, account.account_number_masked?.trim()].filter(Boolean).join(" · ");
}
