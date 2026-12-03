import type pg from "pg";

/**
 * Assistant conversations are kept for a fixed time after their last message
 * (assistantConversationRetentionDays), then deleted with their messages and any
 * pending actions (foreign keys cascade). Each run works through every active
 * tenant inside that tenant's row-level security, deleting at most `batchSize`
 * conversations per tenant, oldest first; anything left is taken by the next run.
 */
export const ASSISTANT_RETENTION_JOB = "assistant-conversation-retention";

export interface AssistantRetentionOptions {
  now: Date;
  retentionDays: number;
  tenantLimit: number;
  batchSize: number;
}

export interface AssistantRetentionResult {
  tenantsScanned: number;
  conversationsDeleted: number;
  tenantScanTruncated: boolean;
}

export interface AssistantRetentionRepository {
  activeTenants(limit: number): Promise<string[]>;
  deleteBefore(tenantId: string, cutoff: Date, limit: number): Promise<number>;
}

export async function processAssistantRetention(
  options: AssistantRetentionOptions,
  repository: AssistantRetentionRepository,
): Promise<AssistantRetentionResult> {
  if (!Number.isInteger(options.retentionDays) || options.retentionDays < 1)
    throw new Error("ASSISTANT_RETENTION_DAYS_INVALID");
  const cutoff = new Date(options.now.getTime() - options.retentionDays * 86_400_000);
  const tenants = await repository.activeTenants(options.tenantLimit + 1);
  let conversationsDeleted = 0;
  for (const tenant of tenants.slice(0, options.tenantLimit))
    conversationsDeleted += await repository.deleteBefore(tenant, cutoff, options.batchSize);
  return {
    tenantsScanned: Math.min(tenants.length, options.tenantLimit),
    conversationsDeleted,
    tenantScanTruncated: tenants.length > options.tenantLimit,
  };
}

export class PostgresAssistantRetentionRepository implements AssistantRetentionRepository {
  constructor(private readonly pool: pg.Pool) {}

  async activeTenants(limit: number) {
    return (
      await this.pool.query<{ id: string }>("select id from tenant where status='active' order by id limit $1", [limit])
    ).rows.map((row) => row.id);
  }

  async deleteBefore(tenantId: string, cutoff: Date, limit: number) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [tenantId]);
      const deleted = await client.query(
        `delete from assistant_conversation where tenant_id=$1 and id in (
           select id from assistant_conversation where tenant_id=$1 and updated_at<$2 order by updated_at limit $3)`,
        [tenantId, cutoff, limit],
      );
      await client.query("commit");
      return deleted.rowCount ?? 0;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
