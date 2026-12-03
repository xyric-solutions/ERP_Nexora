import { describe, expect, it } from "vitest";
import { forgotPasswordRequestSchema, resetPasswordRequestSchema } from "../../packages/contracts/src/auth/index.js";
import { readPasswordRecoveryConfig } from "../../server/api/src/modules/auth/password-recovery.js";
import { renderPasswordRecoveryEmail, renderPasswordChangedEmail } from "../../server/worker/src/email/templates.js";

describe("password recovery boundaries", () => {
  const configured = {
    PASSWORD_RECOVERY_ENABLED: "true",
    CREDENTIAL_EMAIL_ENABLED: "true",
    CREDENTIAL_EMAIL_PROVIDER: "smtp",
    CREDENTIAL_EMAIL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    CREDENTIAL_EMAIL_ORIGIN: "https://erp.example.test",
    SMTP_HOST: "smtp.example.test",
    SMTP_FROM: "erp@example.test",
    NODE_ENV: "production",
  };
  it("is disabled by default and fails explicitly on partial SMTP configuration", () => {
    expect(readPasswordRecoveryConfig({})).toBeNull();
    expect(() => readPasswordRecoveryConfig({ PASSWORD_RECOVERY_ENABLED: "true" })).toThrow();
    expect(readPasswordRecoveryConfig(configured)?.loginUrl).toBe("https://erp.example.test/login");
  });
  it("requires HTTPS for production links and rejects an invalid encryption key", () => {
    expect(() =>
      readPasswordRecoveryConfig({ ...configured, CREDENTIAL_EMAIL_ORIGIN: "http://erp.example.test" }),
    ).toThrow();
    expect(() => readPasswordRecoveryConfig({ ...configured, CREDENTIAL_EMAIL_ENCRYPTION_KEY: "invalid" })).toThrow();
  });
  it("does not accept caller-selected tenant or recipient overrides", () => {
    expect(forgotPasswordRequestSchema.safeParse({ email: "member@example.test", tenant_id: "other" }).success).toBe(
      false,
    );
    expect(
      forgotPasswordRequestSchema.safeParse({ email: "member@example.test", recipient: "other@example.test" }).success,
    ).toBe(false);
    expect(
      resetPasswordRequestSchema.safeParse({
        token: "x".repeat(43),
        new_password: "long enough password",
        user_id: "other",
      }).success,
    ).toBe(false);
    expect(resetPasswordRequestSchema.safeParse({ token: "short", new_password: "long enough password" }).success).toBe(
      false,
    );
  });
  it("escapes recovery email content and never includes a password in link or confirmation emails", () => {
    const input = {
      displayName: "Member <script>",
      organisationName: "Company <img>",
      email: "member@example.test",
      temporaryPassword: "Do not send this password",
      loginUrl: "https://erp.example.test/login",
      resetUrl: `https://erp.example.test/reset-password#token=${"a".repeat(43)}`,
      expiresAt: "2026-12-02T12:15:00Z",
    };
    const reset = renderPasswordRecoveryEmail(input),
      changed = renderPasswordChangedEmail(input);
    expect(reset.html).toContain("Member &lt;script&gt;");
    expect(reset.html).toContain('<a href="https://');
    expect(reset.text).toContain(input.resetUrl);
    expect(reset.text + reset.html + changed.text + changed.html).not.toContain(input.temporaryPassword);
    expect(changed.text).not.toContain(input.resetUrl);
  });
  it("rejects incomplete or non-HTTP recovery links", () => {
    const input = {
      displayName: "Member",
      organisationName: "Company",
      email: "member@example.test",
      temporaryPassword: "",
      loginUrl: "https://erp.example.test/login",
    };
    expect(() => renderPasswordRecoveryEmail(input)).toThrow();
    expect(() =>
      renderPasswordRecoveryEmail({ ...input, resetUrl: "javascript:alert(1)", expiresAt: "soon" }),
    ).toThrow();
  });
});
