import { expect, it } from "vitest";
import {
  bankReceiptMethodSchema,
  subledgerOperationRequestSchema,
  subledgerSettlementSchema,
} from "../../packages/contracts/src/index.js";

const receipt = {
  company_id: "company",
  type: "settlement",
  side: "receivable",
  party_id: "customer",
  bank_account_id: "bank",
  payment_currency: "USD",
  payment_amount: "100",
  date: "2026-12-07",
  reference: "Receipt mode",
  reason: "Customer receipt",
  allocations: [{ item_id: "invoice", amount: "100" }],
};

it.each(bankReceiptMethodSchema.options)("validates and retains %s on requests and stored receipts", (mode) => {
  expect(subledgerOperationRequestSchema.parse({ ...receipt, receipt_method: mode })).toHaveProperty(
    "receipt_method",
    mode,
  );
  expect(subledgerSettlementSchema.parse({ ...receipt, receipt_method: mode })).toHaveProperty("receipt_method", mode);
});
it("keeps older receipts compatible and rejects unknown modes", () => {
  expect(subledgerSettlementSchema.parse(receipt)).not.toHaveProperty("receipt_method");
  expect(subledgerOperationRequestSchema.safeParse({ ...receipt, receipt_method: "unknown" }).success).toBe(false);
});
