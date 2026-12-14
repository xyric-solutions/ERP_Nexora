import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolClient } from "pg";
import {
  encodePbkdf2Sha256Credential,
  hashPassword,
  loginIdentifierHmac,
  normalizeLoginIdentifier,
  PasswordPolicyError,
  validatePassword,
  verifyCompatiblePassword,
  type LoginThrottleStore,
  type TenantSecurityPolicyAuthority,
} from "@nexora/auth";
import {
  enqueuePasswordRecoveryEmail,
  readCredentialEmailConfig,
  type CredentialEmailConfig,
  type DatabasePool,
} from "@nexora/db";
import { HttpError } from "../../http/errors.js";
import { SourceTenantAuthenticationRepository } from "./source-repository.js";
import { appendSecurityAuditEvent } from "./security-audit.js";

const lifetime = 15 * 60_000;
export const recoveryAccepted = {
  status: "accepted" as const,
  message: "If an eligible account matches that email, a password reset link will be sent.",
};
export function recoveryTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export function readPasswordRecoveryConfig(environment: NodeJS.ProcessEnv = process.env): CredentialEmailConfig | null {
  if (environment.PASSWORD_RECOVERY_ENABLED !== "true") return null;
  const config = readCredentialEmailConfig(environment);
  if (
    !config ||
    environment.CREDENTIAL_EMAIL_PROVIDER !== "smtp" ||
    !environment.SMTP_HOST?.trim() ||
    !environment.SMTP_FROM?.trim()
  )
    throw new Error("Password recovery requires encrypted email and SMTP configuration");
  return config;
}
interface UserRow {
  email: string;
  display_name: string;
  organisation_name: string;
  username: string;
  credential_version: string;
  session_version: string;
  shared_password_id: string | null;
  argon2_hash: string | null;
  iterations: number | null;
  salt: Buffer | null;
  password_hash: Buffer | null;
}
function unavailable() {
  return new HttpError(
    503,
    "PASSWORD_RECOVERY_UNAVAILABLE",
    "Password recovery is temporarily unavailable. Contact your administrator.",
  );
}
function invalid() {
  return new HttpError(
    400,
    "INVALID_PASSWORD_RESET",
    "This reset link is invalid, expired or already used. Request a new link.",
  );
}

export class PasswordRecoveryService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly throttle: LoginThrottleStore,
    private readonly throttleSecret: string,
    private readonly directorySecret: string,
    private readonly config: CredentialEmailConfig | null,
    private readonly policy?: TenantSecurityPolicyAuthority,
    private readonly clock: () => Date = () => new Date(),
  ) {}
  private async limit(scope: string, identifier: string, sourceIp: string) {
    const now = this.clock();
    const digest = (value: string) =>
      createHmac("sha256", this.throttleSecret).update(`password-recovery:${scope}:${value}`).digest("hex");
    const block = await this.throttle.recordFailure([{ scope: "network", keyHash: digest(`ip:${sourceIp}`) }], now, {
      maximumFailures: scope === "request" ? 21 : 31,
      windowMs: lifetime,
      blockMs: lifetime,
    });
    const addressBlock = await this.throttle.recordFailure(
      [{ scope: "identifier", keyHash: digest(`identifier:${identifier}`) }],
      now,
      { maximumFailures: scope === "request" ? 6 : 11, windowMs: lifetime, blockMs: lifetime },
    );
    if (block || addressBlock)
      throw new HttpError(
        429,
        "PASSWORD_RECOVERY_THROTTLED",
        "Too many password recovery attempts. Try again in fifteen minutes.",
      );
  }
  private async user(client: PoolClient, tenant: string, user: string, lock = false): Promise<UserRow | undefined> {
    return (
      await client.query<UserRow>(
        `select a.email,coalesce(a.display_name,a.email) as display_name,t.name as organisation_name,c.username,
     c.password_version+coalesce(shared.version-1,0) as credential_version,
     a.session_version+coalesce(shared.version-1,0) as session_version,shared.shared_id as shared_password_id,
     coalesce(shared.argon2_hash,c.argon2_hash) as argon2_hash,c.iterations,c.salt,c.password_hash
    from security_user_account a join tenant t on t.id=a.tenant_id and t.status='active'
    join security_password_credential c on (c.tenant_id,c.user_id)=(a.tenant_id,a.id)
    left join lateral read_shared_organisation_password(a.tenant_id,a.id) shared on true
    where a.tenant_id=$1 and a.id=$2 and a.status='active' and c.credential_status in('active','reset_required')
    ${lock ? "for update of a,c" : ""}`,
        [tenant, user],
      )
    ).rows[0];
  }
  async request(emailInput: string, sourceIp: string) {
    const start = performance.now();
    try {
      if (!this.config) throw unavailable();
      const email = normalizeLoginIdentifier(emailInput);
      await this.limit("request", email, sourceIp);
      const repository = new SourceTenantAuthenticationRepository(this.pool);
      const candidates = await repository.resolveLoginCandidates({
        emailHmac: loginIdentifierHmac(this.directorySecret, "email", email),
        usernameHmac: loginIdentifierHmac(this.directorySecret, "username", email),
        limit: 17,
      });
      if (candidates.length > 16) return recoveryAccepted;
      for (const candidate of candidates) {
        const client = await this.pool.connect();
        try {
          await client.query("begin");
          await client.query("select set_config('nexora.tenant_id',$1,true)", [candidate.tenantId]);
          const user = await this.user(client, candidate.tenantId, candidate.userId, true);
          if (user && normalizeLoginIdentifier(user.email) === email) {
            const token = randomBytes(32).toString("base64url"),
              id = randomUUID(),
              now = this.clock(),
              expires = new Date(now.getTime() + lifetime);
            await client.query(
              `insert into security_password_recovery(id,tenant_id,user_id,token_hash,email,credential_version,created_at,expires_at)
        values($1,$2,$3,$4,$5,$6,$7,$8)`,
              [
                id,
                candidate.tenantId,
                candidate.userId,
                recoveryTokenHash(token),
                user.email,
                user.credential_version,
                now,
                expires,
              ],
            );
            const link = new URL("/reset-password", this.config.loginUrl);
            link.hash = `token=${token}`;
            await enqueuePasswordRecoveryEmail(client, this.config, {
              tenantId: candidate.tenantId,
              userId: candidate.userId,
              credentialVersion: Number(user.credential_version),
              deliveryId: id,
              template: "password_recovery",
              expiresAt: expires,
              payload: {
                recipient: user.email,
                displayName: user.display_name,
                organisationName: user.organisation_name,
                temporaryPassword: "",
                loginUrl: this.config.loginUrl,
                resetUrl: link.toString(),
                expiresAt: expires.toISOString(),
              },
            });
          }
          await client.query("commit");
        } catch (error) {
          await client.query("rollback");
          throw error;
        } finally {
          client.release();
        }
      }
      return recoveryAccepted;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw unavailable();
    } finally {
      await delay(Math.max(0, 300 - (performance.now() - start)));
    }
  }
  async reset(token: string, password: string, sourceIp: string, correlation: string) {
    if (!this.config) throw unavailable();
    await this.limit("reset", recoveryTokenHash(token), sourceIp);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
    const client = await this.pool.connect();
    try {
      await client.query("begin isolation level serializable");
      const scope = (
        await client.query<{ tenant_id: string; user_id: string }>("select * from resolve_password_recovery($1)", [
          recoveryTokenHash(token),
        ])
      ).rows[0];
      if (!scope) throw invalid();
      await client.query("select set_config('nexora.tenant_id',$1,true)", [scope.tenant_id]);
      const record = (
        await client.query<{ id: string; email: string; credential_version: string }>(
          "select id,email,credential_version from security_password_recovery where token_hash=$1 and consumed_at is null and expires_at>now() for update",
          [recoveryTokenHash(token)],
        )
      ).rows[0];
      const user = await this.user(client, scope.tenant_id, scope.user_id, true);
      if (
        !record ||
        !user ||
        record.email !== user.email ||
        Number(record.credential_version) !== Number(user.credential_version)
      )
        throw invalid();
      const policy = await this.policy?.loadEffectiveSecurityPolicy(scope.tenant_id);
      const rules = policy
        ? {
            minimumLength: policy.passwordMinimumLength,
            requireUppercase: policy.passwordRequireUppercase,
            requireLowercase: policy.passwordRequireLowercase,
            requireNumber: policy.passwordRequireNumber,
            requireSymbol: policy.passwordRequireSymbol,
          }
        : undefined;
      validatePassword(password, user.username, rules);
      validatePassword(password, user.email, rules);
      const current =
        user.argon2_hash ??
        (user.iterations && user.salt && user.password_hash
          ? encodePbkdf2Sha256Credential(user.iterations, user.salt, user.password_hash)
          : null);
      if (current && (await verifyCompatiblePassword(current, password)))
        throw new PasswordPolicyError(["PASSWORD_REUSED"]);
      const encoded = await hashPassword(password),
        now = this.clock();
      if (user.shared_password_id) {
        const result = await client.query<{ changed: boolean }>(
          "select change_shared_organisation_password($1,$2,$3,$4,$5) as changed",
          [scope.tenant_id, scope.user_id, Number(user.credential_version), encoded, now],
        );
        if (!result.rows[0]?.changed) throw invalid();
      } else {
        await client.query(
          `update security_password_credential set algorithm=null,iterations=null,salt=null,password_hash=null,
     argon2_hash=$3,argon2_updated_at=$4,password_version=password_version+1,password_changed_at=$4,updated_at=$4,
     must_change_password=false,credential_status='active' where tenant_id=$1 and user_id=$2`,
          [scope.tenant_id, scope.user_id, encoded, now],
        );
        await client.query(
          "update security_user_account set session_version=session_version+1,updated_at=$3 where tenant_id=$1 and id=$2",
          [scope.tenant_id, scope.user_id, now],
        );
      }
      await client.query(
        "update security_password_recovery set consumed_at=$3 where tenant_id=$1 and user_id=$2 and consumed_at is null",
        [scope.tenant_id, scope.user_id, now],
      );
      await appendSecurityAuditEvent(client, {
        tenantId: scope.tenant_id,
        actorId: scope.user_id,
        correlationId: correlation,
        action: "security.user.password.recovered",
        entityType: "security_user_account",
        entityId: scope.user_id,
        before: { password_version: Number(user.credential_version), session_version: Number(user.session_version) },
        after: {
          password_version: Number(user.credential_version) + 1,
          session_version: Number(user.session_version) + 1,
        },
        sourceReference: "auth.password_recovery",
        occurredAt: now,
      });
      await enqueuePasswordRecoveryEmail(client, this.config, {
        tenantId: scope.tenant_id,
        userId: scope.user_id,
        credentialVersion: Number(user.credential_version) + 1,
        deliveryId: randomUUID(),
        template: "password_changed",
        expiresAt: new Date(now.getTime() + 12 * 60 * 60_000),
        payload: {
          recipient: user.email,
          displayName: user.display_name,
          organisationName: user.organisation_name,
          temporaryPassword: "",
          loginUrl: this.config.loginUrl,
        },
      });
      await client.query("commit");
      return { status: "password_reset" as const };
    } catch (error) {
      await client.query("rollback");
      if (error instanceof HttpError) throw error;
      if (error instanceof Error && "code" in error && error.code === "PASSWORD_POLICY_REJECTED")
        throw new HttpError(
          400,
          "PASSWORD_POLICY_REJECTED",
          "Choose a different password that meets your organisation’s password policy.",
        );
      if (error instanceof Error && "code" in error && error.code === "40001") throw invalid();
      throw unavailable();
    } finally {
      client.release();
    }
  }
}
