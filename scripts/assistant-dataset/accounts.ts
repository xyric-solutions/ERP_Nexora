import assert from "node:assert/strict";
import { tenant, tenantQuery } from "./guard.js";

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
}

/** Chart accounts of one company, looked up by their template code. */
export async function loadAccounts(companyId: string) {
  const rows = await tenantQuery<AccountRow>(
    "select id,code,name,type from account where tenant_id=$1 and company_id=$2 and status='active' and not is_header",
    [tenant, companyId],
  );
  const byCode = new Map(rows.map((row) => [row.code, row]));
  return (code: string) => {
    const account = byCode.get(code);
    assert(account, `Account ${code} is not active in company ${companyId}`);
    return account;
  };
}

export type AccountLookup = Awaited<ReturnType<typeof loadAccounts>>;

/** Accounts the dataset uses, by role, so every module agrees on them. */
export const accountCodes = {
  stock: "230101",
  receiptAccrual: "110101",
  capital: "310101",
  wip: "230601",
  stockVariance: "510401",
  costOfSales: "510401",
  /** Operating expenses used by bank payments, journals and budgets. */
  expenses: ["710302", "710402", "710403", "710502", "710503", "710201", "710203", "710103"] as const,
  /** Other income used by bank receipts. */
  otherIncome: ["420102", "420104", "420105"] as const,
  accruals: "110101",
  prepaid: "230701",
} as const;
