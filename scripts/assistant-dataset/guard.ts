import assert from "node:assert/strict";
import { createDatabasePool } from "@nexora/db";

/**
 * The Scale Test seeder only ever writes to the isolated local database and the
 * synthetic assistant tenant. Every entry point imports this module first, so a
 * misconfigured environment stops the run before any pool is opened.
 */
process.loadEnvFile(new URL("../../tmp/local-setup/runtime.env", import.meta.url));

export const tenant = "nexora-assistant-synthetic";
export const localDatabase = { host: "127.0.0.1:55435", name: "/nexora" } as const;

for (const [variable, role] of [
  ["DATABASE_MIGRATION_URL", "nexora_migrator"],
  ["DATABASE_URL", "nexora_app"],
] as const) {
  const raw = process.env[variable];
  assert(raw, `${variable} must be set by tmp/local-setup/runtime.env`);
  const url = new URL(raw);
  assert.equal(url.protocol, "postgresql:", `${variable} must be a PostgreSQL URL`);
  assert.equal(url.host, localDatabase.host, `${variable} must target the isolated local database`);
  assert.equal(url.pathname, localDatabase.name, `${variable} must target the nexora database`);
  assert.equal(url.username, role, `${variable} must use the ${role} role`);
}

export const operator = createDatabasePool(process.env.DATABASE_MIGRATION_URL!);
export const pool = createDatabasePool(process.env.DATABASE_URL!);

/**
 * Read-only query scoped to the synthetic tenant. Tables use row-level security
 * keyed on `nexora.tenant_id`, so the setting is applied inside a transaction.
 * Company-scoped tables (sales, parties) also need `user`, a user with access to
 * the company, for `nexora.user_id`.
 */
export async function tenantQuery<T extends object>(sql: string, values: unknown[] = [], user?: string) {
  const client = await operator.connect();
  try {
    await client.query("begin read only");
    await client.query("select set_config('nexora.tenant_id',$1,true),set_config('nexora.user_id',$2,true)", [
      tenant,
      user ?? "",
    ]);
    const result = await client.query<T>(sql, values);
    await client.query("commit");
    return result.rows;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Confirms the synthetic tenant exists before anything is written to it. */
export async function assertSyntheticTenant() {
  const found = await tenantQuery<{ name: string }>("select name from tenant where id = $1", [tenant]);
  assert.equal(found.length, 1, `Tenant ${tenant} does not exist; run the synthetic bootstrap first.`);
  return found[0]!.name;
}

export async function closePools() {
  await Promise.all([operator.end(), pool.end()]);
}
