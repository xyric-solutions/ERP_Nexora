import { describe, expect, it } from "vitest";
import {
  hrLocalizationDecisionSchema,
  hrOvertimeMoneyDecisionSchema,
  hrPayrollPaymentActionSchema,
  hrPerformanceCommandSchema,
  hrSettlementBenefitActionSchema,
  hrSettlementEntitlementActionSchema,
} from "../../packages/contracts/src/hr/index.js";

const versioned = { company_id: "company", expected_version: 1, reason: "Delete unused draft" };
const hashed = { ...versioned, source_hash: "a".repeat(64) };

describe("Governed HR draft cancellation contracts", () => {
  it("accepts explicit versioned cancellation without financial mutation fields", () => {
    expect(hrLocalizationDecisionSchema.safeParse({ ...hashed, action: "cancel" }).success).toBe(true);
    expect(hrOvertimeMoneyDecisionSchema.safeParse({ ...hashed, kind: "policy", action: "cancel" }).success).toBe(true);
    expect(hrPayrollPaymentActionSchema.safeParse({ ...hashed, month: "2026-12-01", action: "cancel" }).success).toBe(
      true,
    );
    for (const action of ["cancel_review", "cancel_outcome"])
      expect(hrPerformanceCommandSchema.safeParse({ ...versioned, record_id: "record", action }).success).toBe(true);
    for (const schema of [hrSettlementBenefitActionSchema, hrSettlementEntitlementActionSchema])
      expect(schema.safeParse({ ...versioned, id: "rule", action: "cancel_rule" }).success).toBe(true);
  });

  it("rejects stale shape, cross-tenant overrides and injected bank confirmation terms", () => {
    const input = { ...hashed, month: "2026-12-01", action: "cancel" };
    for (const extra of [
      { tenant_id: "other" },
      { amount: "999" },
      { bank_payment_line_id: "line" },
      { source_hash: "bad" },
    ])
      expect(hrPayrollPaymentActionSchema.safeParse({ ...input, ...extra }).success).toBe(false);
    expect(hrLocalizationDecisionSchema.safeParse({ ...hashed, expected_version: 0, action: "cancel" }).success).toBe(
      false,
    );
  });
});
