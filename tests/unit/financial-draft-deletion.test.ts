import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { deleteFinancialDraft, type FinancialDraftKind } from "../../server/api/src/modules/banking/draft-deletion.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";

const permissions = [
  "banking.payment.update",
  "banking.receipt.update",
  "banking.transfer.update",
  "banking.revaluation.update",
  "finance.subledger.manage",
];
const actor: BankingActorContext = {
  tenantId: "tenant",
  actor: {
    tenantId: "tenant",
    userId: "maker",
    email: "maker@example.test",
    displayName: "Maker",
    organizationName: "ERP",
    permissions,
    roles: [],
    sessionVersion: 1,
  },
};
function fixture(overrides: Record<string, unknown> = {}, allowed = true) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("select *,"))
      return {
        rows: [
          { company_id: "company", state: "draft", version: 1, deleted_at: null, maker_id: "maker", ...overrides },
        ],
      };
    if (sql.includes("bank_has_live_permission")) return { rows: [{ allowed }] };
    if (sql.includes("financial_draft_deletion_event")) return { rows: [{ id: "deletion-audit" }] };
    return { rows: [] };
  });
  // A narrow database double exercises authority and lifecycle gates; PostgreSQL integration tests cover persistence.
  const pool = { connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as Pool;
  return { pool, query };
}
const input = { expected_version: 1, reason: "Delete unused draft" };
describe("financial draft deletion authority", () => {
  it.each(["payment", "receipt", "transfer", "revaluation", "subledger"] as FinancialDraftKind[])(
    "refuses reviewed or stale %s documents before writing",
    async (kind) => {
      for (const state of ["submitted", "approved", "posted", "reversed", "rejected"]) {
        const { pool, query } = fixture({ state });
        await expect(
          deleteFinancialDraft(pool, actor, kind, "id", input, "key", "correlation", "company"),
        ).rejects.toMatchObject({ status: 409, code: "DOCUMENT_NOT_DRAFT" });
        expect(query.mock.calls.some(([sql]) => sql.startsWith("update "))).toBe(false);
      }
      await expect(
        deleteFinancialDraft(fixture({ version: 2 }).pool, actor, kind, "id", input, "key", "correlation", "company"),
      ).rejects.toMatchObject({ status: 412 });
    },
  );
  it("rechecks live company authority and maker ownership", async () => {
    await expect(
      deleteFinancialDraft(fixture({}, false).pool, actor, "payment", "id", input, "key", "correlation"),
    ).rejects.toMatchObject({ status: 403, code: "COMPANY_ACCESS_DENIED" });
    await expect(
      deleteFinancialDraft(
        fixture({ maker_id: "another-maker" }).pool,
        actor,
        "subledger",
        "id",
        input,
        "key",
        "correlation",
        "company",
      ),
    ).rejects.toMatchObject({ status: 403, code: "DRAFT_MAKER_REQUIRED" });
    await expect(
      deleteFinancialDraft(fixture().pool, actor, "payment", "id", input, "key", "correlation", "different-company"),
    ).rejects.toMatchObject({ status: 404 });
  });
});
