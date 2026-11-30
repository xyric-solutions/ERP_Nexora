import { validatePassword } from "@nexora/auth";
import { registerOrganisationRequestSchema } from "@nexora/contracts";
import { readCredentialEmailConfig, type DatabasePool } from "@nexora/db";
import { generateOneTimePassword } from "../security/source-user-administration.js";
import { provisionTenant, TenantBootstrapError, type TenantProvisioningResult } from "./tenant-provisioning.js";

export { TenantBootstrapError } from "./tenant-provisioning.js";

export function readTenantBootstrapConfig(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.NEXORA_BOOTSTRAP_ENABLED !== "true") {
    throw new TenantBootstrapError("Set NEXORA_BOOTSTRAP_ENABLED=true before running the operator bootstrap");
  }
  const tenantId = environment.NEXORA_BOOTSTRAP_TENANT_ID?.trim() ?? "";
  if (!/^[a-z][a-z0-9-]{2,63}$/.test(tenantId)) {
    throw new TenantBootstrapError("NEXORA_BOOTSTRAP_TENANT_ID must be a lowercase tenant slug");
  }
  const username = environment.NEXORA_BOOTSTRAP_ADMIN_USERNAME?.trim().toLowerCase() || `admin-${tenantId}`;
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(username)) {
    throw new TenantBootstrapError("NEXORA_BOOTSTRAP_ADMIN_USERNAME is invalid");
  }
  const emailDelivery = readCredentialEmailConfig(environment);
  const manualPassword = environment.NEXORA_BOOTSTRAP_ADMIN_PASSWORD || undefined;
  if (!manualPassword && !emailDelivery) {
    throw new TenantBootstrapError("Configure credential email or set NEXORA_BOOTSTRAP_ADMIN_PASSWORD");
  }
  const password = manualPassword ?? generateOneTimePassword();
  const registration = registerOrganisationRequestSchema.safeParse({
    organisation_type: environment.NEXORA_BOOTSTRAP_ORGANISATION_TYPE || "other",
    organisation_name: environment.NEXORA_BOOTSTRAP_ORGANISATION_NAME,
    country_code: environment.NEXORA_BOOTSTRAP_COUNTRY_CODE,
    financial_year_start_month: Number(environment.NEXORA_BOOTSTRAP_FINANCIAL_YEAR_START_MONTH),
    admin_full_name: environment.NEXORA_BOOTSTRAP_ADMIN_FULL_NAME,
    admin_email: environment.NEXORA_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase(),
    admin_password: password,
    admin_password_confirmation: password,
  });
  if (!registration.success) {
    throw new TenantBootstrapError(
      `Check bootstrap fields: ${registration.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  }
  try {
    validatePassword(password, username, {
      minimumLength: 16,
      requireUppercase: false,
      requireLowercase: false,
      requireNumber: false,
      requireSymbol: false,
    });
    validatePassword(password, registration.data.admin_email);
  } catch {
    throw new TenantBootstrapError(
      "Use a new temporary password of at least 16 characters that does not contain the login identifier",
    );
  }
  const databaseUrl = environment.DATABASE_MIGRATION_URL;
  const loginDirectorySecret = environment.AUTH_LOGIN_DIRECTORY_SECRET;
  if (!databaseUrl || !loginDirectorySecret || Buffer.byteLength(loginDirectorySecret) < 32) {
    throw new TenantBootstrapError("DATABASE_MIGRATION_URL and AUTH_LOGIN_DIRECTORY_SECRET are required");
  }
  return {
    databaseUrl,
    loginDirectorySecret,
    tenantId,
    username,
    registration: registration.data,
    emailDelivery: manualPassword ? null : emailDelivery,
  };
}

type BootstrapConfig = ReturnType<typeof readTenantBootstrapConfig>;

export async function bootstrapTenant(
  pool: DatabasePool,
  config: BootstrapConfig,
  now = new Date(),
): Promise<TenantProvisioningResult & { status: "created" | "already_bootstrapped" }> {
  const result = await provisionTenant(pool, config, now);
  if (!result) throw new TenantBootstrapError("Operator bootstrap did not create an administrator");
  return result;
}
