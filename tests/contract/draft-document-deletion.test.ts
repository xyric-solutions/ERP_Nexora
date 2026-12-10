import { expect, it } from "vitest";
import { z } from "zod";
import { buildOpenApiDocument } from "../../packages/contracts/src/openapi-c4";
import {
  deleteFinancialDraftRequestSchema,
  deleteSubledgerDraftRequestSchema,
} from "../../packages/contracts/src/finance/draft-deletion";

const paths: Record<string, unknown> = buildOpenApiDocument().paths;
const deletion = z.object({
  delete: z.object({
    operationId: z.string(),
    parameters: z.array(z.object({ in: z.string(), name: z.string(), required: z.boolean().optional() })),
    requestBody: z.object({ required: z.literal(true) }),
    responses: z.object({ "200": z.unknown(), "403": z.unknown(), "412": z.unknown(), "428": z.unknown() }),
  }),
});

it.each([
  "/banking/statement_imports/{id}",
  "/banking/reconciliations/{id}",
  "/banking/reconciliations/{id}/adjustments/{adjustmentId}",
  "/banking/payments/{paymentId}",
  "/banking/receipts/{receiptId}",
  "/banking/transfers/{transferId}",
  "/banking/revaluations/{revaluationId}",
  "/finance/subledger/operations/{operationId}",
  "/inventory/transfers/{id}",
  "/manufacturing/plans/{id}",
  "/manufacturing/orders/{id}",
  "/budget/versions/{id}",
  "/assets/records/{id}",
  "/assets/events/{id}",
  "/assets/depreciation/{id}",
])("documents governed draft deletion at %s", (path) => {
  const operation = deletion.parse(paths[path]).delete;
  for (const name of ["x-csrf-token", "idempotency-key", "if-match"])
    expect(operation.parameters).toContainEqual({ in: "header", name, required: true });
});

it("requires an explicit version, reason and company scope without accepting extra fields", () => {
  const input = { expected_version: 1, reason: "Discard unused draft" };
  expect(deleteFinancialDraftRequestSchema.safeParse(input).success).toBe(true);
  for (const invalid of [
    { ...input, expected_version: 0 },
    { ...input, reason: "" },
    { ...input, deleted: true },
  ])
    expect(deleteFinancialDraftRequestSchema.safeParse(invalid).success).toBe(false);
  expect(deleteSubledgerDraftRequestSchema.safeParse(input).success).toBe(false);
  expect(deleteSubledgerDraftRequestSchema.safeParse({ ...input, company_id: "company" }).success).toBe(true);
});
