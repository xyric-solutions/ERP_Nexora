import { checkDatabase, createDatabasePool, readCredentialEmailEncryptionKey } from "@nexora/db";
import { createLogger } from "@nexora/observability";
import { readCredentialEmailSender, startCredentialEmailDelivery } from "./email/credential-delivery.js";

// Deliberately excludes all financial schedulers and job processors.
const logger = createLogger();
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
if (!readCredentialEmailSender() || !readCredentialEmailEncryptionKey())
  throw new Error("SMTP delivery and encrypted outbox configuration are required");
const pool = createDatabasePool(process.env.DATABASE_URL);
await checkDatabase(pool);
const schema = await pool.query<{ ready: boolean }>(
  `select
 to_regprocedure('public.claim_credential_email(uuid,integer)') is not null
 and (not $1::boolean or (
  exists(select 1 from nexora_schema_migration where module_name='runtime' and version=3 and name='password_recovery_email')
  and exists(select 1 from nexora_schema_migration where module_name='security' and version=34)
 )) as ready`,
  [process.env.PASSWORD_RECOVERY_ENABLED === "true"],
);
if (!schema.rows[0]?.ready) {
  await pool.end();
  throw new Error("The email outbox and password recovery migrations are required");
}
const stop = startCredentialEmailDelivery(pool, logger);
if (!stop) {
  await pool.end();
  throw new Error("Credential email delivery is unavailable");
}
logger.info("Email-only worker ready");
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await stop?.();
  await pool.end();
}
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());
