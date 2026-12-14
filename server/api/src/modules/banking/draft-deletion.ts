import { createHash } from "node:crypto";
import {
  deleteFinancialDraftRequestSchema,
  financialDraftDeletionResultSchema,
  type DeleteFinancialDraftRequest,
  type FinancialDraftDeletionResult,
} from "@nexora/contracts";
import type { Pool } from "pg";
import { BankingApiError, type BankingActorContext } from "./source-repository.js";

// SQL identifiers are exclusively these closed, server-owned domain configurations.
const resources = {
  payment: { table: "bank_payment", permission: "banking.payment.update", version: "row_version", owner: null },
  receipt: { table: "bank_receipt", permission: "banking.receipt.update", version: "row_version", owner: null },
  transfer: { table: "bank_transfer", permission: "banking.transfer.update", version: "row_version", owner: null },
  revaluation: {
    table: "bank_revaluation",
    permission: "banking.revaluation.update",
    version: "row_version",
    owner: null,
  },
  subledger: {
    table: "finance_subledger_operation",
    permission: "finance.subledger.manage",
    version: "version",
    owner: "maker_id",
  },
} as const;
export type FinancialDraftKind = keyof typeof resources;

/** Retire an unreviewed draft, retaining its header, children and immutable evidence. */
export async function deleteFinancialDraft(
  pool: Pool,
  context: BankingActorContext,
  kind: FinancialDraftKind,
  id: string,
  raw: DeleteFinancialDraftRequest,
  key: string,
  correlationId: string,
  companyId?: string,
): Promise<FinancialDraftDeletionResult> {
  const input = deleteFinancialDraftRequestSchema.parse({ expected_version: raw.expected_version, reason: raw.reason });
  const config = resources[kind];
  if (context.realActorId || context.impersonationRequestId)
    throw new BankingApiError(403, "IMPERSONATION_RESTRICTED", "Draft deletion is disabled during impersonation.");
  if (context.tenantId !== context.actor.tenantId || !context.actor.permissions.includes(config.permission))
    throw new BankingApiError(403, "PERMISSION_DENIED", "The required document permission is missing.");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/.test(key))
    throw new BankingApiError(400, "INVALID_IDEMPOTENCY_KEY", "Supply a valid idempotency key.");
  const fingerprint = createHash("sha256").update(JSON.stringify({ id, kind, input, companyId })).digest("hex");
  const path = `/financial-drafts/${kind}/${id}/delete`;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true),set_config('nexora.correlation_id',$3,true)",
      [context.tenantId, context.actor.userId, correlationId],
    );
    await client.query("select pg_advisory_xact_lock_shared(hashtextextended($1,0))", [
      `nexora:security:admin:${context.tenantId}`,
    ]);
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`nexora:banking:${context.tenantId}`]);
    if (kind === "subledger" && companyId) {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
        `operational:${context.tenantId}:${companyId}`,
      ]);
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
        `subledger:${context.tenantId}:${companyId}`,
      ]);
    }
    const row = (
      await client.query<{
        company_id: string;
        state: string;
        version: string | number;
        deleted_at: Date | null;
        maker_id?: string;
      }>(`select *,${config.version} as version from ${config.table} where tenant_id=$1 and id=$2 for update`, [
        context.tenantId,
        id,
      ])
    ).rows[0];
    if (!row || (companyId && row.company_id !== companyId))
      throw new BankingApiError(404, "DRAFT_NOT_FOUND", "The draft was not found in this company.");
    if (
      !(
        await client.query<{ allowed: boolean }>("select bank_has_live_permission($1,$2,$3,$4) as allowed", [
          context.tenantId,
          row.company_id,
          context.actor.userId,
          config.permission,
        ])
      ).rows[0]?.allowed
    )
      throw new BankingApiError(403, "COMPANY_ACCESS_DENIED", "Live document permission is required in this company.");
    if (config.owner && row.maker_id !== context.actor.userId)
      throw new BankingApiError(403, "DRAFT_MAKER_REQUIRED", "Only the maker may delete this draft.");
    const prior = (
      await client.query<{ request_fingerprint: string; response_body: unknown }>(
        "select request_fingerprint,response_body from platform_admin_idempotency where tenant_id=$1 and actor_id=$2 and method='POST' and path=$3 and idempotency_key=$4",
        [context.tenantId, context.actor.userId, path, key],
      )
    ).rows[0];
    if (prior) {
      if (prior.request_fingerprint !== fingerprint)
        throw new BankingApiError(409, "IDEMPOTENCY_CONFLICT", "This key was used for a different deletion.");
      await client.query("commit");
      return financialDraftDeletionResultSchema.parse({
        ...financialDraftDeletionResultSchema.parse(prior.response_body),
        replayed: true,
      });
    }
    if (row.deleted_at) throw new BankingApiError(404, "DRAFT_NOT_FOUND", "The draft is no longer available.");
    if (Number(row.version) !== input.expected_version)
      throw new BankingApiError(412, "DRAFT_VERSION_CONFLICT", "The document changed. Refresh before deleting.");
    if (row.state !== "draft")
      throw new BankingApiError(409, "DOCUMENT_NOT_DRAFT", "Only an unsubmitted draft may be deleted.");
    await client.query(
      `update ${config.table} set deleted_at=clock_timestamp(),deleted_by=$3,delete_reason=$4,${config.version}=${config.version}+1,updated_at=clock_timestamp() where tenant_id=$1 and id=$2`,
      [context.tenantId, id, context.actor.userId, input.reason],
    );
    const event = (
      await client.query<{ id: string }>(
        "select id from financial_draft_deletion_event where tenant_id=$1 and company_id=$2 and document_type=$3 and document_id=$4",
        [context.tenantId, row.company_id, config.table, id],
      )
    ).rows[0];
    if (!event) throw new BankingApiError(500, "DRAFT_AUDIT_MISSING", "Deletion audit evidence was not recorded.");
    const result: FinancialDraftDeletionResult = {
      id,
      deleted: true,
      version: Number(row.version) + 1,
      audit_event_id: event.id,
      replayed: false,
    };
    await client.query(
      "insert into platform_admin_idempotency(tenant_id,actor_id,method,path,idempotency_key,request_fingerprint,response_status,response_body,response_etag) values($1,$2,'POST',$3,$4,$5,200,$6,$7)",
      [context.tenantId, context.actor.userId, path, key, fingerprint, result, `"${result.version}"`],
    );
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    if (error instanceof BankingApiError) throw error;
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      ["23503", "23505", "23514", "40001", "40P01"].includes(String(error.code))
    )
      throw new BankingApiError(
        409,
        "DRAFT_DELETION_CONFLICT",
        "Linked evidence or a concurrent change prevents deletion. Refresh and retry.",
      );
    throw error;
  } finally {
    client.release();
  }
}
