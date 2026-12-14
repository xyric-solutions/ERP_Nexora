import type { PoolClient } from "pg";
import {
  groupedTotals,
  totalsFilters,
  type AssistantTotals,
  type AssistantTotalsQuery,
} from "../shared/assistant-totals.js";

/**
 * Grouped totals of bank payments, receipts and transfers, for the Nexora assistant
 * only (assistant plan, Phase F4). Read-only: the calling repository method checks the
 * read permission and company scope first and runs this inside its read-only
 * transaction. Amounts are given in each document's own currency and in the company's
 * base currency at the rate stored on the document; nothing is converted here.
 */
export type BankTotalsState = "draft" | "submitted" | "approved" | "rejected" | "posted" | "reversed";
export type BankDocumentGroup = "none" | "bank_account" | "nominal_account" | "method" | "payer" | "month" | "document";
export type BankTransferGroup = "none" | "from_account" | "to_account" | "account_pair" | "month" | "document";
export type BankTotalsQuery<Group extends string = BankDocumentGroup> = AssistantTotalsQuery<Group, BankTotalsState>;
export type BankTotals = AssistantTotals;

type Family = {
  document: "bank_payment" | "bank_receipt";
  line: "bank_payment_line" | "bank_receipt_line";
  key: "payment_id" | "receipt_id";
  method: "payment_method" | "receipt_method";
  payer: string | null;
};
const families: Record<"payment" | "receipt", Family> = {
  payment: {
    document: "bank_payment",
    line: "bank_payment_line",
    key: "payment_id",
    method: "payment_method",
    payer: null,
  },
  receipt: {
    document: "bank_receipt",
    line: "bank_receipt_line",
    key: "receipt_id",
    method: "receipt_method",
    payer: "line.payer_name",
  },
};

/** Bank payments or receipts grouped as asked. */
export function bankDocumentTotals(
  client: PoolClient,
  tenantId: string,
  kind: "payment" | "receipt",
  query: BankTotalsQuery,
): Promise<BankTotals> {
  const family = families[kind];
  const values: unknown[] = [tenantId, query.company_id];
  const where = totalsFilters(values, query, "doc", "posting_date");
  const group = query.group_by === "payer" && !family.payer ? "none" : query.group_by;
  const [key, label, code, record] = {
    none: ["'all'", "'All'", "null", "null"],
    bank_account: ["doc.bank_account_id", "bank.account_name", "bank.reference", "doc.bank_account_id"],
    nominal_account: ["line.nominal_account_id", "account.name", "account.code", "line.nominal_account_id"],
    method: [`line.${family.method}`, `line.${family.method}`, "null", "null"],
    payer: [`lower(btrim(${family.payer}))`, `btrim(${family.payer})`, "null", "null"],
    month: ["to_char(doc.posting_date,'YYYY-MM')", "to_char(doc.posting_date,'YYYY-MM')", "null", "null"],
    document: ["doc.id", "doc.reference", "doc.reference", "doc.id"],
  }[group];
  const lines = `select ${key}::text as key,${label}::text as label,${code}::text as code,${record}::text as record_id,
         doc.id as doc,doc.transaction_currency as currency,doc.base_currency,line.amount,
         line.amount*doc.exchange_rate_value as base,null::numeric as quantity
    from ${family.document} doc
    join ${family.line} line on line.tenant_id=doc.tenant_id and line.company_id=doc.company_id and line.${family.key}=doc.id
    join bank_account bank on bank.tenant_id=doc.tenant_id and bank.company_id=doc.company_id and bank.id=doc.bank_account_id
    left join account on account.tenant_id=line.tenant_id and account.id=line.nominal_account_id
   where ${where}`;
  return groupedTotals(client, lines, values, query.order, query.limit);
}

/** Bank transfers grouped as asked. */
export function bankTransferTotals(
  client: PoolClient,
  tenantId: string,
  query: BankTotalsQuery<BankTransferGroup>,
): Promise<BankTotals> {
  const values: unknown[] = [tenantId, query.company_id];
  const where = totalsFilters(values, query, "doc", "posting_date");
  const [key, label, code, record] = {
    none: ["'all'", "'All'", "null", "null"],
    from_account: ["line.from_bank_account_id", "source.account_name", "source.reference", "line.from_bank_account_id"],
    to_account: ["line.to_bank_account_id", "target.account_name", "target.reference", "line.to_bank_account_id"],
    account_pair: [
      "line.from_bank_account_id||'>'||line.to_bank_account_id",
      "source.account_name||' → '||target.account_name",
      "null",
      "null",
    ],
    month: ["to_char(doc.posting_date,'YYYY-MM')", "to_char(doc.posting_date,'YYYY-MM')", "null", "null"],
    document: ["doc.id", "doc.reference", "doc.reference", "doc.id"],
  }[query.group_by];
  // Grouped by receiving account, the amounts are what arrived there; otherwise what left the source account.
  const side = query.group_by === "to_account" ? "destination" : "source";
  const lines = `select ${key}::text as key,${label}::text as label,${code}::text as code,${record}::text as record_id,
         doc.id as doc,line.${side}_currency as currency,doc.base_currency,line.${side}_amount as amount,
         line.${side}_base_amount as base,null::numeric as quantity
    from bank_transfer doc
    join bank_transfer_line line on line.tenant_id=doc.tenant_id and line.company_id=doc.company_id and line.transfer_id=doc.id
    join bank_account source on source.tenant_id=line.tenant_id and source.company_id=line.company_id and source.id=line.from_bank_account_id
    join bank_account target on target.tenant_id=line.tenant_id and target.company_id=line.company_id and target.id=line.to_bank_account_id
   where ${where}`;
  return groupedTotals(client, lines, values, query.order, query.limit);
}
