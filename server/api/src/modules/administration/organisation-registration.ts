import { createHmac, randomUUID } from "node:crypto";

import {
  loginIdentifierHmac,
  normalizeLoginIdentifier,
  validatePassword,
  type LoginThrottleKey,
  type LoginThrottleStore,
  type PasswordVerifiedAccount,
} from "@nexora/auth";
import type { RegisterLinkedOrganisationRequest, RegisterOrganisationRequest } from "@nexora/contracts";
import type { DatabasePool } from "@nexora/db";

import { HttpError } from "../../http/errors.js";
import {
  LinkedRegistrationError,
  provisionTenant,
  TenantBootstrapError,
  UnsupportedRegistrationCurrencyError,
} from "./tenant-provisioning.js";

const windowMs = 15 * 60_000;
const attemptLimits = { network: 12, identifier: 4 } as const;
const lookupLimits = { network: 60, identifier: 12 } as const;
type RegistrationMode = "new" | "linked" | "email_check";
type RegistrationContext = { sourceIp: string; correlationId: string };

export class OrganisationRegistrationService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly throttle: LoginThrottleStore,
    private readonly throttleSecret: string,
    private readonly loginDirectorySecret: string,
  ) {}

  async checkEmail(
    emailAddress: string,
    sourceIp: string,
  ): Promise<{ retryAfterSeconds: number } | { existingAccount: boolean }> {
    const email = normalizeLoginIdentifier(emailAddress);
    const retryAfterSeconds = await this.throttleRegistration(email, sourceIp, new Date(), "email_check");
    if (retryAfterSeconds) return { retryAfterSeconds };
    const { rows } = await this.pool.query<{ existing_account: boolean }>(
      "select public.registration_email_exists($1) as existing_account",
      [loginIdentifierHmac(this.loginDirectorySecret, "email", email)],
    );
    return { existingAccount: rows[0]?.existing_account === true };
  }

  async register(
    registration: RegisterOrganisationRequest,
    context: RegistrationContext,
  ): Promise<{ retryAfterSeconds: number } | { existingAccount: boolean }> {
    const email = normalizeLoginIdentifier(registration.admin_email);
    const now = new Date();
    const retryAfterSeconds = await this.throttleRegistration(email, context.sourceIp, now, "new");
    if (retryAfterSeconds) return { retryAfterSeconds };

    try {
      validatePassword(registration.admin_password, email);
    } catch {
      throw new HttpError(
        400,
        "PASSWORD_POLICY_REJECTED",
        "Use a password of 8 to 128 characters that does not contain your email address.",
      );
    }

    try {
      const result = await provisionTenant(
        this.pool,
        {
          tenantId: `org-${randomUUID()}`,
          username: `admin-${randomUUID()}`,
          registration: { ...registration, admin_email: email },
          loginDirectorySecret: this.loginDirectorySecret,
          emailDelivery: null,
        },
        now,
        context.correlationId,
      );
      return { existingAccount: result === null };
    } catch (error) {
      if (error instanceof UnsupportedRegistrationCurrencyError) {
        throw new HttpError(400, "INVALID_REQUEST", error.message);
      }
      throw error;
    }
  }

  async registerLinked(
    input: RegisterLinkedOrganisationRequest,
    context: RegistrationContext,
    account: PasswordVerifiedAccount,
  ): Promise<{ retryAfterSeconds: number } | null> {
    const { request_id, current_password: _password, ...details } = input;
    void _password;
    const email = normalizeLoginIdentifier(details.admin_email);
    const now = new Date();
    const retryAfterSeconds = await this.throttleRegistration(email, context.sourceIp, now, "linked");
    if (retryAfterSeconds) return { retryAfterSeconds };
    const tenantId = `org-${createHmac("sha256", this.loginDirectorySecret)
      .update(`linked-organisation\0${email}\0${request_id}`)
      .digest("hex")
      .slice(0, 40)}`;
    try {
      await provisionTenant(
        this.pool,
        {
          tenantId,
          username: `admin-${tenantId}`,
          registration: { ...details, admin_email: email },
          linkedAccount: account,
          loginDirectorySecret: this.loginDirectorySecret,
          emailDelivery: null,
        },
        now,
        context.correlationId,
      );
    } catch (error) {
      if (error instanceof LinkedRegistrationError) {
        if (error.reason === "limit")
          throw new HttpError(
            409,
            "ORGANISATION_LINK_LIMIT",
            "This email has reached the sign-in limit of 16 organisations.",
          );
        throw new HttpError(401, "INVALID_CREDENTIALS", "Enter the current password for this email and try again.");
      }
      if (error instanceof UnsupportedRegistrationCurrencyError)
        throw new HttpError(400, "INVALID_REQUEST", error.message);
      if (error instanceof TenantBootstrapError && error.message.includes("different inputs")) {
        throw new HttpError(
          409,
          "REGISTRATION_REQUEST_CONFLICT",
          "This request already created an organisation. Start a new registration to create another.",
        );
      }
      throw error;
    }
    return null;
  }

  private async throttleRegistration(email: string, sourceIp: string, now: Date, mode: RegistrationMode) {
    const keys = [this.key("network", sourceIp, mode), this.key("identifier", email, mode)];
    const blockedUntil = await this.throttle.findBlockedUntil(keys, now);
    if (blockedUntil) return Math.max(1, Math.ceil((blockedUntil.getTime() - now.getTime()) / 1000));
    for (const key of keys) {
      const blocked = await this.throttle.recordFailure([key], now, {
        maximumFailures: (mode === "email_check" ? lookupLimits : attemptLimits)[key.scope],
        windowMs,
        blockMs: windowMs,
      });
      if (blocked) return Math.max(1, Math.ceil((blocked.getTime() - now.getTime()) / 1000));
    }
    return null;
  }

  private key(scope: LoginThrottleKey["scope"], value: string, mode: RegistrationMode): LoginThrottleKey {
    return {
      scope,
      keyHash: createHmac("sha256", this.throttleSecret)
        .update(`registration\0${mode}\0${scope}\0${value}`)
        .digest("hex"),
    };
  }
}
