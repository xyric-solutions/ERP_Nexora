import { randomUUID } from "node:crypto";
import { hashPassword, loginIdentifierHmac, type PasswordVerifiedAccount } from "@nexora/auth";
import { defaultTimeZone, monthlyFiscalPeriods, type RegisterOrganisationRequest } from "@nexora/contracts";
import {
  enqueueCredentialEmail,
  loginDirectorySecretVerifier,
  type CredentialEmailConfig,
  type DatabasePool,
} from "@nexora/db";
import type { PoolClient } from "pg";
import { appendSecurityAuditEvent, securityStateHash } from "../auth/security-audit.js";
import { SourceChartTemplateRepository } from "../finance/templates/source-repository.js";

const role = "super_administrator";

export class TenantBootstrapError extends Error {}
export class UnsupportedRegistrationCurrencyError extends Error {}
export class LinkedRegistrationError extends Error {
  constructor(readonly reason: "limit" | "stale") {
    super(reason);
  }
}

interface ProvisioningIdentity {
  tenantId: string;
  username: string;
  loginDirectorySecret: string;
  emailDelivery: CredentialEmailConfig | null;
}

type ProvisioningInput = ProvisioningIdentity &
  (
    | { registration: RegisterOrganisationRequest; linkedAccount?: never }
    | {
        registration: Omit<RegisterOrganisationRequest, "admin_password" | "admin_password_confirmation">;
        linkedAccount: Pick<PasswordVerifiedAccount, "tenantId" | "userId" | "passwordVersion">;
      }
  );

export type TenantProvisioningResult = {
  tenantId: string;
  userId: string;
  companyId: string;
  calendarId: string;
  credentialEmailQueued: boolean;
};

async function verifyLoginDirectory(client: PoolClient, secret: string) {
  const verifier = loginDirectorySecretVerifier(secret);
  await client.query("select pg_advisory_xact_lock(hashtextextended('nexora:security:login-directory-backfill',0))");
  await client.query(
    `insert into security_login_directory_state (singleton, secret_verifier, last_reconciled_at)
     values (true,$1,now()) on conflict (singleton) do nothing`,
    [verifier],
  );
  const {
    rows: [state],
  } = await client.query<{ secret_verifier: string }>(
    "select secret_verifier from security_login_directory_state where singleton",
  );
  if (state?.secret_verifier !== verifier)
    throw new TenantBootstrapError("Login-directory secret does not match the database");
}

async function grantInitialAdministrator(client: PoolClient, tenantId: string, userId: string, commandId: string) {
  const roleId = `role-${randomUUID()}`;
  const policyId = `policy-${randomUUID()}`;
  const assignmentId = `assignment-${randomUUID()}`;
  await client.query(
    `insert into security_tenant_role (tenant_id,role_id,role_code,display_name,description,lifecycle_state,created_by)
     values ($1,$2,$3,'Super Administrator','Tenant-wide administrator','active',$4)`,
    [tenantId, roleId, role, userId],
  );
  const policy = await client.query(
    `insert into security_role_policy
      (id,tenant_id,role,role_id,scope,permissions,field_rules,sod_rules,version,status,created_at,created_by)
     select $2,$1,$3,$4,'{"mode":"tenant"}'::jsonb,jsonb_agg(permission_key order by permission_key),
            '{"allow":null,"deny":[]}'::jsonb,'{"conflicting_roles":[],"distinct_actor_fields":[]}'::jsonb,
            1,'active',now(),$5
       from security_permission_definition where status='active'
     having bool_or(permission_key='security.authorization.administer')`,
    [tenantId, policyId, role, roleId, userId],
  );
  if (policy.rowCount !== 1) throw new TenantBootstrapError("Administrator permission catalog is unavailable");
  await client.query(
    `insert into security_role_permission_grant (tenant_id,role_policy_id,permission_key,field_allow_mode)
     select $1,$2,permission_key,'all' from security_permission_definition where status='active'`,
    [tenantId, policyId],
  );
  await client.query(
    `insert into security_role_scope_grant (tenant_id,role_policy_id,permission_key,scope_kind,scope_value)
     select tenant_id,role_policy_id,permission_key,'tenant',tenant_id
       from security_role_permission_grant where tenant_id=$1 and role_policy_id=$2`,
    [tenantId, policyId],
  );
  await client.query(
    `insert into security_user_role_assignment
      (tenant_id,user_id,role_policy_id,assigned_by,assigned_at,assignment_id,lifecycle_state,valid_from,approved_command_id)
     values ($1,$2,$3,$2,now(),$4,'active',now(),$5)`,
    [tenantId, userId, policyId, assignmentId, commandId],
  );
  await client.query(
    `insert into security_user_role_assignment_version
      (tenant_id,assignment_id,version,user_id,role_policy_id,lifecycle_state,valid_from,assigned_by,administration_command_id)
     values ($1,$2,1,$3,$4,'active',now(),$3,$5)`,
    [tenantId, assignmentId, userId, policyId, commandId],
  );
}

export async function provisionTenant(
  pool: DatabasePool,
  config: ProvisioningInput,
  now: Date,
  registrationCorrelationId?: string,
): Promise<(TenantProvisioningResult & { status: "created" | "already_bootstrapped" }) | null> {
  const { tenantId, username, registration, loginDirectorySecret } = config;
  const { admin_email: email, admin_full_name: name, organisation_name: organisation } = registration;
  const isRegistration = registrationCorrelationId !== undefined;
  const linkedAccount = config.linkedAccount;
  const operation = linkedAccount
    ? "security.tenant.register_linked"
    : isRegistration
      ? "security.tenant.register"
      : "security.tenant.bootstrap";
  const source = linkedAccount
    ? "linked-organisation-registration"
    : isRegistration
      ? "organisation-registration"
      : "operator-tenant-bootstrap";
  const profile = {
    organisation,
    type: registration.organisation_type,
    organisationField: registration.organisation_field,
    country: registration.country_code,
    financialYearStartMonth: registration.financial_year_start_month,
    email,
    name,
    username,
    ...(linkedAccount ? { baseCurrency: registration.base_currency } : {}),
    // Only an explicit zone is part of the request identity, so replays of requests
    // made before time zones existed still match.
    ...(registration.time_zone ? { timeZone: registration.time_zone } : {}),
  };
  const fingerprint = securityStateHash(profile);
  // The contract has already checked an explicit zone against the country.
  const timeZone = registration.time_zone ?? defaultTimeZone(registration.country_code) ?? null;
  const passwordHash = config.linkedAccount ? null : await hashPassword(config.registration.admin_password);
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (!isRegistration || linkedAccount) {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`${source}:${tenantId}`]);
    }
    await client.query("select set_config('nexora.tenant_id',$1,true)", [tenantId]);
    const {
      rows: [existing],
    } = await client.query<{ request_fingerprint: string; result_projection: TenantProvisioningResult }>(
      `select request_fingerprint,result_projection from security_administration_command
        where tenant_id=$1 and operation=$2 and idempotency_key=$3 and outcome='completed'`,
      [tenantId, operation, tenantId],
    );
    if (existing) {
      if (existing.request_fingerprint !== fingerprint)
        throw new TenantBootstrapError("This tenant ID was bootstrapped with different inputs");
      await client.query("commit");
      return { ...existing.result_projection, status: "already_bootstrapped" };
    }
    if ((await client.query("select 1 from tenant where id=$1", [tenantId])).rowCount) {
      throw new TenantBootstrapError("This tenant ID is already in use");
    }

    if (!isRegistration) await verifyLoginDirectory(client, loginDirectorySecret);
    const userId = `user-${randomUUID()}`;
    const companyId = `company-${randomUUID()}`;
    const commandId = randomUUID();
    const correlationId = registrationCorrelationId ?? commandId;
    const result = { tenantId, userId, companyId, credentialEmailQueued: config.emailDelivery !== null };
    await client.query(
      `insert into tenant (id,name,plan,region,status,default_locale,organisation_type,country_code,
         financial_year_start_month,registered_at,registered_by,organisation_field,time_zone)
       values ($1,$2,'enterprise',$3,'active','en-US',$4,$3,$5,now(),$6,$7,$8)`,
      [
        tenantId,
        organisation,
        profile.country,
        profile.type,
        profile.financialYearStartMonth,
        userId,
        profile.organisationField ?? null,
        timeZone,
      ],
    );
    await client.query(
      `insert into organization_unit (tenant_id,id,type,code,name,status) values ($1,$2,'company','CO-001',$3,'active')`,
      [tenantId, companyId, organisation],
    );
    await client.query(
      `insert into security_user_account (tenant_id,id,identity_subject,email,status,mfa_state,created_at,display_name)
       values ($1,$2,$3,$4,'active','disabled',now(),$5)`,
      [tenantId, userId, `local:${userId}`, email, name],
    );
    await client.query(
      `insert into security_administration_command
        (tenant_id,command_id,actor_id,operation,correlation_id,idempotency_key,request_fingerprint)
       values ($1,$2,$3,$4,$5,$1,$6)`,
      [tenantId, commandId, userId, operation, correlationId, fingerprint],
    );
    const emailHash = loginIdentifierHmac(loginDirectorySecret, "email", email);
    const usernameHash = loginIdentifierHmac(loginDirectorySecret, "username", username);
    if (linkedAccount) {
      const { rows } = await client.query<{ result: "linked" | "limit" | "stale" }>(
        `select public.register_linked_organisation_password($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result`,
        [
          tenantId,
          userId,
          commandId,
          username,
          emailHash,
          usernameHash,
          loginDirectorySecretVerifier(loginDirectorySecret),
          linkedAccount.tenantId,
          linkedAccount.userId,
          linkedAccount.passwordVersion,
        ],
      );
      const result = rows[0]?.result;
      if (result !== "linked") throw new LinkedRegistrationError(result === "limit" ? "limit" : "stale");
    } else if (isRegistration) {
      const { rows } = await client.query<{ registered: boolean }>(
        `select public.register_organisation_login_identifiers($1,$2,$3,$4,$5,$6) as registered`,
        [tenantId, userId, commandId, emailHash, usernameHash, loginDirectorySecretVerifier(loginDirectorySecret)],
      );
      if (!rows[0]?.registered) {
        await client.query("rollback");
        return null;
      }
    } else {
      await client.query(
        `insert into security_login_identifier (tenant_id,user_id,identifier_kind,identifier_hmac,lifecycle_state,source_reference)
         values ($1,$2,'email',$3,'active',$5), ($1,$2,'username',$4,'active',$5)`,
        [tenantId, userId, emailHash, usernameHash, source],
      );
    }
    if (passwordHash) {
      await client.query(
        `insert into security_password_credential
          (tenant_id,user_id,username,updated_at,argon2_hash,argon2_updated_at,must_change_password,credential_status)
         values ($1,$2,$3,now(),$4,now(),$5,$6)`,
        [tenantId, userId, username, passwordHash, !isRegistration, isRegistration ? "active" : "reset_required"],
      );
    }
    await grantInitialAdministrator(client, tenantId, userId, commandId);
    await client.query(
      `insert into security_user_company_access
         (tenant_id,access_id,user_id,company_id,is_default,granted_by,source_kind,source_reference)
       values ($1,$2,$3,$4,true,$3,'governed_administration',$5)`,
      [tenantId, `access-${randomUUID()}`, userId, companyId, source],
    );
    const month = profile.financialYearStartMonth;
    const year = now.getUTCFullYear() - Number(now.getUTCMonth() + 1 < month);
    const start = `${year}-${String(month).padStart(2, "0")}-01`;
    const periods = monthlyFiscalPeriods(start);
    const calendarId = `fiscal-calendar-${randomUUID()}`;
    await client.query(
      `insert into fiscal_calendar (tenant_id,id,company_id,year,period_start,period_end,status)
       values ($1,$2,$3,$4,$5,$6,'active')`,
      [tenantId, calendarId, companyId, year, start, periods[11]!.period_end],
    );
    if (registration.base_currency) {
      const adopted = await client.query(
        `insert into currency (tenant_id,code,name,decimal_places,is_base,status,catalog_code,adopted_by,adopted_at)
         select $1,code,name,decimal_places,true,'active',code,$2,now()
         from currency_catalog where code=$3 and status='active'`,
        [tenantId, userId, registration.base_currency],
      );
      if (adopted.rowCount !== 1) throw new UnsupportedRegistrationCurrencyError("Choose a supported base currency.");
    }
    if (!isRegistration) {
      await client.query("select set_config('nexora.user_id',$1,true)", [userId]);
      const base = (
        await client.query<{ currency_code: string }>(
          "select currency_code from country_currency_catalog where country_code=$1 and status='active' order by is_primary desc,currency_code limit 1",
          [profile.country],
        )
      ).rows[0];
      if (!base) throw new TenantBootstrapError("The country has no supported base currency");
      const permissions = (
        await client.query<{ permission_key: string }>(
          "select permission_key from security_permission_definition where status='active'",
        )
      ).rows.map((p) => p.permission_key);
      await new SourceChartTemplateRepository(pool).initializeBusinessWithinTransaction(
        client,
        {
          tenantId,
          actor: {
            tenantId,
            userId,
            email,
            displayName: name,
            organizationName: organisation,
            roles: [role],
            permissions,
            sessionVersion: 1,
          },
        },
        {
          company_id: companyId,
          company_name: organisation,
          business_nature_key: ["non_profit", "government"].includes(profile.type) ? profile.type : "other",
          organisation_type: profile.type,
          country_code: profile.country,
          base_currency: base.currency_code,
          financial_year_start_month: month,
          accounting_method: "accrual",
        },
        `bootstrap-chart-${companyId}`,
        commandId,
      );
    }
    if (config.emailDelivery && !config.linkedAccount) {
      await enqueueCredentialEmail(client, config.emailDelivery, {
        tenantId,
        userId,
        template: "account_created",
        temporaryPassword: config.registration.admin_password,
      });
    }
    const auditId = await appendSecurityAuditEvent(client, {
      tenantId,
      actorId: isRegistration ? userId : source,
      correlationId,
      action: operation,
      entityType: "tenant",
      entityId: tenantId,
      before: null,
      after: { ...result, calendarId },
      sourceReference: source,
      occurredAt: now,
    });
    await client.query(
      `update security_administration_command set outcome='completed',completed_at=now(),result_projection=$3,
        audit_event_id=$4,row_version=row_version+1 where tenant_id=$1 and command_id=$2`,
      [tenantId, commandId, { ...result, calendarId }, auditId],
    );
    await client.query("commit");
    return { ...result, calendarId, status: "created" };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
