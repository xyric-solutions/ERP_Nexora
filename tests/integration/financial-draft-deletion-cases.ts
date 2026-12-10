import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Pool } from "pg";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { DeleteFinancialDraftRequest, FinancialDraftDeletionResult } from "../../packages/contracts/src/index.js";

/** The same governed invariant is exercised using each real domain creation path. */
export function financialDraftDeletionCase(options: {
  table: string;
  childTable?: string;
  childKey?: string;
  pool: () => Pool;
  actor: () => BankingActorContext;
  create: () => Promise<{ id: string; version: number }>;
  remove: (
    actor: BankingActorContext,
    id: string,
    input: DeleteFinancialDraftRequest,
    key: string,
  ) => Promise<FinancialDraftDeletionResult>;
  read: (id: string) => Promise<unknown>;
}) {
  it("deletes only an authorized current draft, retains immutable evidence and replays without financial effects", async () => {
    const pool = options.pool(),
      actor = options.actor();
    const draft = await options.create();
    const before = (
      await pool.query(
        "select (select count(*) from journal_entry)::integer as journals,(select count(*) from accounting_event)::integer as events",
      )
    ).rows[0];
    const children = options.childTable
      ? (
          await pool.query(
            `select count(*)::integer as n from ${options.childTable} where tenant_id=$1 and ${options.childKey}=$2`,
            [actor.tenantId, draft.id],
          )
        ).rows[0].n
      : null;
    const input = { expected_version: draft.version, reason: "Delete governed draft test" };
    await expect(
      options.remove({ ...actor, actor: { ...actor.actor, permissions: [] } }, draft.id, input, randomUUID()),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      options.remove({ ...actor, impersonationRequestId: "test-impersonation" }, draft.id, input, randomUUID()),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      options.remove(actor, draft.id, { ...input, expected_version: draft.version + 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 412 });
    const key = randomUUID();
    const result = await options.remove(actor, draft.id, input, key);
    expect(result).toMatchObject({ id: draft.id, version: draft.version + 1, deleted: true, replayed: false });
    await expect(options.remove(actor, draft.id, input, key)).resolves.toEqual({ ...result, replayed: true });
    await expect(
      options.remove(actor, draft.id, { ...input, reason: "Changed deletion request" }, key),
    ).rejects.toMatchObject({ status: 409 });
    await expect(options.read(draft.id)).rejects.toMatchObject({ status: 404 });
    const header = (
      await pool.query(
        `select deleted_at,deleted_by,delete_reason,state from ${options.table} where tenant_id=$1 and id=$2`,
        [actor.tenantId, draft.id],
      )
    ).rows[0];
    expect(header).toMatchObject({ deleted_by: actor.actor.userId, delete_reason: input.reason, state: "draft" });
    expect(header.deleted_at).toBeTruthy();
    if (options.childTable)
      expect(
        (
          await pool.query(
            `select count(*)::integer as n from ${options.childTable} where tenant_id=$1 and ${options.childKey}=$2`,
            [actor.tenantId, draft.id],
          )
        ).rows[0].n,
      ).toBe(children);
    expect(
      (
        await pool.query(
          "select count(*)::integer as n from financial_draft_deletion_event where tenant_id=$1 and document_id=$2",
          [actor.tenantId, draft.id],
        )
      ).rows[0].n,
    ).toBe(1);
    await expect(
      pool.query(
        `update ${options.table} set deleted_at=null,deleted_by=null,delete_reason=null,${options.table === "finance_subledger_operation" ? "version=version+1" : "row_version=row_version+1"},updated_at=clock_timestamp() where tenant_id=$1 and id=$2`,
        [actor.tenantId, draft.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("delete from financial_draft_deletion_event where tenant_id=$1 and document_id=$2", [
        actor.tenantId,
        draft.id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      (
        await pool.query(
          "select (select count(*) from journal_entry)::integer as journals,(select count(*) from accounting_event)::integer as events",
        )
      ).rows[0],
    ).toEqual(before);
  });
}
