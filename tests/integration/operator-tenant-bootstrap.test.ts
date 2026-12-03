import { randomBytes, randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PasswordChangeService,
  TenantAuthenticationService,
  TenantSelectionService,
  TenantSessionService,
} from "../../packages/auth/src/index.js";
import { createDatabasePool, migrateSourceSchema, type DatabasePool } from "../../packages/db/src/index.js";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";
import { OrganisationRegistrationService } from "../../server/api/src/modules/administration/organisation-registration.js";
import {
  bootstrapTenant,
  readTenantBootstrapConfig,
} from "../../server/api/src/modules/administration/operator-tenant-bootstrap.js";
import { RedisLoginThrottleStore } from "../../server/api/src/modules/auth/redis-throttle-store.js";
import { RedisPasswordChangeTicketStore } from "../../server/api/src/modules/auth/redis-password-change-store.js";
import { RedisTenantSessionStore } from "../../server/api/src/modules/auth/redis-session-store.js";
import { RedisTenantSelectionStore } from "../../server/api/src/modules/auth/redis-tenant-selection-store.js";
import { SourceTenantAuthenticationRepository } from "../../server/api/src/modules/auth/source-repository.js";
import { PostgresCredentialEmailOutbox } from "../../server/worker/src/email/outbox-store.js";
import { processSendEmailBatch } from "../../server/worker/src/jobs/send-email.js";

const ownerUrl = process.env.TEST_OPERATOR_BOOTSTRAP_DATABASE_URL;
const runtimeUrl = process.env.TEST_OPERATOR_BOOTSTRAP_APP_DATABASE_URL;
const redisUrl = process.env.TEST_OPERATOR_BOOTSTRAP_REDIS_URL;
const run = ownerUrl && runtimeUrl && redisUrl ? describe : describe.skip;

run("operator onboarding and credential delivery on PostgreSQL and Redis", () => {
  const prefix = `operator-bootstrap-${randomUUID()}`;
  const origin = "https://nexora.example.test";
  const directorySecret = process.env.TEST_OPERATOR_BOOTSTRAP_AUTH_DIRECTORY_SECRET ?? randomBytes(32).toString("hex");
  const emailKey = randomBytes(32);
  const tenantId = `t-${randomUUID()}`;
  const email = `${tenantId}@example.invalid`;
  const environment = {
    NODE_ENV: "production",
    NEXORA_BOOTSTRAP_ENABLED: "true",
    NEXORA_BOOTSTRAP_TENANT_ID: tenantId,
    NEXORA_BOOTSTRAP_ORGANISATION_NAME: "Synthetic Onboarding Organisation",
    NEXORA_BOOTSTRAP_COUNTRY_CODE: "PK",
    NEXORA_BOOTSTRAP_FINANCIAL_YEAR_START_MONTH: "7",
    NEXORA_BOOTSTRAP_ADMIN_FULL_NAME: "Synthetic Administrator",
    NEXORA_BOOTSTRAP_ADMIN_EMAIL: email,
    CREDENTIAL_EMAIL_ENABLED: "true",
    CREDENTIAL_EMAIL_ORIGIN: origin,
    CREDENTIAL_EMAIL_ENCRYPTION_KEY: emailKey.toString("base64"),
    DATABASE_MIGRATION_URL: ownerUrl,
    AUTH_LOGIN_DIRECTORY_SECRET: directorySecret,
  };
  let owner: DatabasePool;
  let runtime: DatabasePool;
  let redis: Redis;

  beforeAll(async () => {
    for (const url of [ownerUrl!, runtimeUrl!, redisUrl!]) {
      if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) {
        throw new Error("The operator bootstrap suite requires isolated loopback dependencies");
      }
    }
    owner = createDatabasePool(ownerUrl!);
    runtime = createDatabasePool(runtimeUrl!);
    redis = new Redis(redisUrl!);
    await migrateSourceSchema(owner);
  });

  afterAll(async () => {
    await Promise.allSettled([owner?.end(), runtime?.end(), redis?.quit()]);
  });

  async function authApp() {
    const repository = new SourceTenantAuthenticationRepository(runtime);
    return createApp({
      config: { allowedOrigins: new Set([origin]), nodeEnv: "production" },
      logger: createLogger(new PassThrough()),
      metrics: createMetrics(),
      readiness: {},
      authService: await TenantAuthenticationService.create({
        repository,
        loginDirectorySecret: directorySecret,
        throttleSecret: "t".repeat(32),
        throttleStore: new RedisLoginThrottleStore(redis, `${prefix}:throttle`),
      }),
      registrationService: new OrganisationRegistrationService(
        runtime,
        new RedisLoginThrottleStore(redis, `${prefix}:registration`),
        "r".repeat(32),
        directorySecret,
      ),
      passwordChangeService: new PasswordChangeService(
        new RedisPasswordChangeTicketStore(redis, `${prefix}:tickets`),
        "p".repeat(32),
      ),
      tenantSelectionService: new TenantSelectionService(
        new RedisTenantSelectionStore(redis, `${prefix}:selection`),
        "s".repeat(32),
      ),
      sessionService: new TenantSessionService(
        new RedisTenantSessionStore(redis, `${prefix}:sessions`),
        "s".repeat(32),
        { idleTimeoutMs: 30 * 60_000, absoluteTimeoutMs: 8 * 60 * 60_000 },
        repository,
      ),
      sessionCompanies: repository,
    });
  }

  it("creates the first administrator atomically, sends one email and opens a company session after password change", async () => {
    const config = readTenantBootstrapConfig(environment);
    const [first, replay] = await Promise.all([bootstrapTenant(owner, config), bootstrapTenant(owner, config)]);
    const created = [first, replay].find((result) => result.status === "created");
    expect(created).toMatchObject({ tenantId, credentialEmailQueued: true });
    expect([first.status, replay.status].sort()).toEqual(["already_bootstrapped", "created"]);
    expect(
      await owner.query("select count(*)::int as count from credential_email_outbox where tenant_id=$1", [tenantId]),
    ).toMatchObject({ rows: [{ count: 1 }] });
    await expect(runtime.query("select payload from credential_email_outbox")).rejects.toMatchObject({ code: "42501" });
    await expect(
      bootstrapTenant(
        owner,
        readTenantBootstrapConfig({ ...environment, NEXORA_BOOTSTRAP_ADMIN_FULL_NAME: "Different Administrator" }),
      ),
    ).rejects.toThrow("different inputs");

    const sender = { send: vi.fn(async () => ({ messageId: "synthetic-delivery" })) };
    const store = new PostgresCredentialEmailOutbox(runtime, emailKey);
    const competingStore = new PostgresCredentialEmailOutbox(runtime, emailKey);
    await Promise.all([
      processSendEmailBatch({ now: new Date(), batchSize: 1 }, { store, sender }),
      processSendEmailBatch({ now: new Date(), batchSize: 1 }, { store: competingStore, sender }),
    ]);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: email, text: expect.stringContaining(config.registration.admin_password) }),
    );
    expect(
      await owner.query("select status, payload from credential_email_outbox where tenant_id=$1", [tenantId]),
    ).toMatchObject({ rows: [{ status: "sent", payload: null }] });

    const app = await authApp();
    const login = await request(app)
      .post("/api/v1/auth/login")
      .set("origin", origin)
      .send({ identifier: email, password: config.registration.admin_password })
      .expect(200);
    expect(login.body.status).toBe("password_change_required");
    expect(login.headers["set-cookie"]).toBeUndefined();
    const changed = await request(app)
      .post("/api/v1/auth/change-initial-password")
      .set("origin", origin)
      .send({ ticket: login.body.ticket, new_password: randomBytes(24).toString("base64url") })
      .expect(200);
    expect(changed.body).toMatchObject({
      status: "authenticated",
      tenant_id: tenantId,
      user: {
        roles: ["super_administrator"],
        permissions: expect.arrayContaining(["security.authorization.administer"]),
      },
    });
    const cookie = String(changed.headers["set-cookie"]?.[0]);
    expect(cookie).toContain("__Host-nexora_session");
    const companies = await request(app).get("/api/v1/auth/companies").set("cookie", cookie.split(";")[0]!).expect(200);
    expect(companies.body.items).toEqual([expect.objectContaining({ id: created?.companyId, code: "CO-001" })]);
    await request(app)
      .put("/api/v1/auth/session/company")
      .set("origin", origin)
      .set("cookie", cookie.split(";")[0]!)
      .set("x-csrf-token", changed.body.csrf_token)
      .send({ company_id: created?.companyId })
      .expect(200);
  });

  it("registers an isolated organisation and directs duplicate registrations to their existing account", async () => {
    const app = await authApp();
    const address = `${randomUUID()}@example.test`;
    const password = randomBytes(24).toString("base64url");
    const payload = {
      organisation_type: "private_limited",
      organisation_field: "it_software_development",
      organisation_name: "Synthetic Public Registration",
      country_code: "PK",
      financial_year_start_month: 7,
      base_currency: "PKR",
      admin_full_name: "Synthetic Public Admin",
      admin_email: address,
      admin_password: password,
      admin_password_confirmation: password,
    };
    const register = (body: object) => request(app).post("/api/v1/auth/register").set("origin", origin).send(body);
    await request(app)
      .post("/api/v1/auth/register")
      .set("origin", "https://untrusted.example.test")
      .send(payload)
      .expect(403);
    await register({ ...payload, admin_password_confirmation: "does-not-match" }).expect(400);
    await register({ ...payload, organisation_field: "unknown" }).expect(400);
    // A time zone must be one of the country's.
    await register({ ...payload, time_zone: "America/Chicago" }).expect(400);
    const responses = await Promise.all([
      register(payload).expect(202),
      register({ ...payload, admin_email: address.toUpperCase() }).expect(202),
    ]);
    expect(responses.map((response) => response.body)).toEqual(
      expect.arrayContaining([
        { status: "accepted", next: "login" },
        { status: "existing_account", next: "verify_password" },
      ]),
    );

    const login = await request(app)
      .post("/api/v1/auth/login")
      .set("origin", origin)
      .send({ identifier: address, password })
      .expect(200);
    expect(login.body).toMatchObject({
      status: "authenticated",
      user: {
        roles: ["super_administrator"],
        permissions: expect.arrayContaining(["security.authorization.administer"]),
      },
    });
    const cookie = String(login.headers["set-cookie"]?.[0]).split(";")[0]!;
    const companies = await request(app).get("/api/v1/auth/companies").set("cookie", cookie).expect(200);
    expect(companies.body.items).toEqual([
      expect.objectContaining({ code: "CO-001", name: payload.organisation_name }),
    ]);
    await request(app)
      .put("/api/v1/auth/session/company")
      .set("cookie", cookie)
      .set("origin", origin)
      .set("x-csrf-token", login.body.csrf_token)
      .send({ company_id: companies.body.items[0].id })
      .expect(200);

    await expect(runtime.query("select identifier_hmac from security_login_identifier")).rejects.toMatchObject({
      code: "42501",
    });
    const audit = await runtime.connect();
    try {
      await audit.query("begin");
      await audit.query("select set_config('nexora.tenant_id',$1,true)", [login.body.tenant_id]);
      const result = await audit.query(
        "select action from security_audit_event where action='security.tenant.register'",
      );
      expect(result.rows).toEqual([{ action: "security.tenant.register" }]);
      expect(
        (await audit.query("select organisation_field,time_zone from tenant where id=$1", [login.body.tenant_id])).rows,
        // No zone was sent (an older client), so the country's default is stored.
      ).toEqual([{ organisation_field: payload.organisation_field, time_zone: "Asia/Karachi" }]);
      expect((await audit.query("select code from currency where is_base")).rows).toEqual([{ code: "PKR" }]);
      expect((await audit.query("select count(*)::int as count from accounting_period")).rows).toEqual([{ count: 0 }]);
      expect(
        (
          await audit.query(
            "select count(*)::int as count from financial_period where company_id=$1 and status='open'",
            [companies.body.items[0].id],
          )
        ).rows,
      ).toEqual([{ count: 12 }]);
    } finally {
      await audit.query("rollback");
      audit.release();
    }
    await register({ ...payload, organisation_name: "Attempted Duplicate" }).expect(202, {
      status: "existing_account",
      next: "verify_password",
    });
    const limited = await register(payload).expect(429);
    expect(limited.headers["retry-after"]).toBeTruthy();
  });

  it("links another organisation only with the current password and rotates the credential across both memberships", async () => {
    const app = await authApp();
    const address = `linked-${randomUUID()}@example.test`;
    const password = randomBytes(24).toString("base64url");
    const newPassword = randomBytes(24).toString("base64url");
    const profile = {
      organisation_type: "private_limited",
      organisation_name: "First Linked Organisation",
      country_code: "PK",
      financial_year_start_month: 7,
      admin_full_name: "Linked Administrator",
      admin_email: address,
    };
    const post = (path: string, body: object) =>
      request(app).post(`/api/v1/auth/${path}`).set("origin", origin).send(body);
    const login = (value: string) => post("login", { identifier: address, password: value });
    await post("registration-email", { email: address }).expect(200, { existing_account: false });
    await post("registration-email", { email: "invalid" }).expect(400);
    await request(app)
      .post("/api/v1/auth/registration-email")
      .set("origin", "https://untrusted.example.test")
      .send({ email: address })
      .expect(403);
    const cookie = (response: { headers: Record<string, unknown> }) =>
      (response.headers["set-cookie"] as string[])[0]!.split(";")[0]!;
    await post("register", { ...profile, admin_password: password, admin_password_confirmation: password }).expect(202);
    const lookup = await post("registration-email", { email: ` ${address.toUpperCase()} ` }).expect(200, {
      existing_account: true,
    });
    expect(lookup.headers["cache-control"]).toBe("no-store");
    const first = await login(password).expect(200);
    const firstCookie = cookie(first);
    const linked = {
      ...profile,
      organisation_name: "Second Linked Organisation",
      // A multi-zone country with the zone chosen explicitly.
      country_code: "US",
      time_zone: "America/Chicago",
      current_password: password,
      request_id: randomUUID(),
    };
    await post("register-linked", { ...linked, current_password: "wrong-password" }).expect(401);
    const registrations = await Promise.all([
      post("register-linked", linked).expect(202),
      post("register-linked", { ...linked, admin_email: address.toUpperCase() }).expect(202),
    ]);
    for (const response of registrations) expect(response.body).toEqual({ status: "accepted", next: "login" });

    const chooser = await login(password).expect(200);
    expect(chooser.body.status).toBe("tenant_selection_required");
    expect(chooser.body.choices.map((item: { organization_name: string }) => item.organization_name).sort()).toEqual([
      "First Linked Organisation",
      "Second Linked Organisation",
    ]);
    const secondChoice = chooser.body.choices.find(
      (item: { organization_name: string }) => item.organization_name === linked.organisation_name,
    );
    const second = await post("select-tenant", { ticket: chooser.body.ticket, choice_id: secondChoice.id }).expect(200);
    const secondCookie = cookie(second);
    const companies = await request(app).get("/api/v1/auth/companies").set("cookie", secondCookie).expect(200);
    expect(companies.body.items).toEqual([expect.objectContaining({ name: linked.organisation_name })]);
    const zone = await runtime.connect();
    try {
      await zone.query("begin");
      await zone.query("select set_config('nexora.tenant_id',$1,true)", [second.body.tenant_id]);
      expect((await zone.query("select country_code,time_zone from tenant")).rows).toEqual([
        { country_code: "US", time_zone: "America/Chicago" },
      ]);
    } finally {
      await zone.query("rollback");
      zone.release();
    }
    const firstCompanies = await request(app).get("/api/v1/auth/companies").set("cookie", firstCookie).expect(200);
    expect(firstCompanies.body.items).toEqual([expect.objectContaining({ name: profile.organisation_name })]);
    await request(app)
      .put("/api/v1/auth/session/company")
      .set("cookie", secondCookie)
      .set("origin", origin)
      .set("x-csrf-token", second.body.csrf_token)
      .send({ company_id: firstCompanies.body.items[0].id })
      .expect(403);

    const stale = await login(password).expect(200);
    await post("change-password", { current_password: password, new_password: newPassword })
      .set("cookie", secondCookie)
      .set("x-csrf-token", second.body.csrf_token)
      .expect(200);
    await request(app).get("/api/v1/auth/session").set("cookie", firstCookie).expect(401);
    await request(app).get("/api/v1/auth/session").set("cookie", secondCookie).expect(401);
    await post("select-tenant", { ticket: stale.body.ticket, choice_id: stale.body.choices[0].id }).expect(401);
    await login(password).expect(401);
    const rotated = await login(newPassword).expect(200);
    expect(rotated.body.choices).toHaveLength(2);
    for (let attempt = 0; attempt < 9; attempt++) {
      await post("registration-email", { email: address }).expect(200, { existing_account: true });
    }
    const limited = await post("registration-email", { email: address }).expect(429);
    expect(limited.headers["retry-after"]).toBeTruthy();
    await expect(runtime.query("select argon2_hash from security_shared_password")).rejects.toMatchObject({
      code: "42501",
    });
  });
});
