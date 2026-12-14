import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { Redis } from "ioredis";
import {
  hashPassword,
  loginIdentifierHmac,
  verifyCompatiblePassword,
  TenantSessionService,
} from "../../packages/auth/src/index.js";
import {
  createDatabasePool,
  decryptCredentialEmail,
  migrateSourceSchema,
  migrateSourceModule,
  type DatabasePool,
} from "../../packages/db/src/index.js";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { PasswordRecoveryService, recoveryAccepted } from "../../server/api/src/modules/auth/password-recovery.js";
import { SourceTenantAuthenticationRepository } from "../../server/api/src/modules/auth/source-repository.js";
import { RedisLoginThrottleStore } from "../../server/api/src/modules/auth/redis-throttle-store.js";
import { RedisTenantSessionStore } from "../../server/api/src/modules/auth/redis-session-store.js";
import { PostgresCredentialEmailOutbox } from "../../server/worker/src/email/outbox-store.js";
import { SmtpEmailSender } from "../../server/worker/src/email/smtp.js";
import { processSendEmailBatch } from "../../server/worker/src/jobs/send-email.js";
import { createApp } from "../../server/api/src/app.js";

const run = process.env.TEST_SOURCE_DATABASE_URL && process.env.TEST_SOURCE_REDIS_URL ? describe : describe.skip;
run("SMTP password recovery", () => {
  const tenant = `recovery-${randomUUID()}`,
    secret = "recovery-directory-test-secret-32-bytes",
    key = randomBytes(32),
    prefix = `recovery-test:${randomUUID()}`;
  const config = { key, loginUrl: "https://erp.example.test/login" },
    initial = "Original access phrase 2026!";
  let db: DatabasePool,
    redis: Redis,
    sequence = 0;
  let service: PasswordRecoveryService;
  const databaseName = `recovery_${randomBytes(6).toString("hex")}`,
    runtimeRole = `recovery_role_${randomBytes(6).toString("hex")}`;
  let bootstrap: DatabasePool;
  beforeAll(async () => {
    const url = new URL(process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL ?? process.env.TEST_SOURCE_DATABASE_URL!);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.port !== "55433")
      throw new Error("Recovery tests require the disposable local test server");
    bootstrap = createDatabasePool(url.toString());
    await bootstrap.query(`create database "${databaseName}"`);
    await bootstrap.query(`create role "${runtimeRole}" nologin nosuperuser nobypassrls`);
    url.pathname = "/" + databaseName;
    db = createDatabasePool(url.toString());
    redis = new Redis(process.env.TEST_SOURCE_REDIS_URL!, { maxRetriesPerRequest: null });
    await migrateSourceSchema(db);
    await db.query(`grant select on security_password_recovery to "${runtimeRole}"`);
    await db.query(
      "insert into tenant(id,name,plan,region,status,default_locale) values($1,'Recovery tests','enterprise','test','active','en-US')",
      [tenant],
    );
    service = new PasswordRecoveryService(
      db,
      new RedisLoginThrottleStore(redis, prefix),
      "throttle-test-secret-32-bytes-long",
      secret,
      config,
    );
  }, 90_000);
  afterAll(async () => {
    if (redis) {
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
        cursor = next;
        if (keys.length) await redis.del(...keys);
      } while (cursor !== "0");
    }
    await Promise.allSettled([db?.end(), redis?.quit()]);
    if (bootstrap) {
      await bootstrap.query(`drop database if exists "${databaseName}"`);
      await bootstrap.query(`drop role if exists "${runtimeRole}"`);
      await bootstrap.end();
    }
  });
  async function user(status = "active", email?: string, scope = tenant) {
    const id = `recovery-user-${++sequence}`,
      address = email ?? `${id}-${tenant}@example.test`;
    await db.query(
      "insert into security_user_account(id,tenant_id,identity_subject,email,status,mfa_state,created_at,updated_at,display_name) values($1,$2,$1,$3,$4,'disabled',now(),now(),'Recovery User')",
      [id, scope, address, status],
    );
    await db.query(
      `insert into security_password_credential(tenant_id,user_id,username,argon2_hash,argon2_updated_at,updated_at,credential_status,must_change_password) values($1,$2,$2,$3,now(),now(),'active',false)`,
      [scope, id, await hashPassword(initial)],
    );
    await db.query(
      "insert into security_login_identifier(tenant_id,user_id,identifier_kind,identifier_hmac,lifecycle_state,source_reference) values($1,$2,'email',$3,'active','recovery-test')",
      [scope, id, loginIdentifierHmac(secret, "email", address)],
    );
    return { id, email: address };
  }
  async function link(account: { id: string; email: string }) {
    await service.request(account.email, randomUUID());
    const row = (
      await db.query(
        "select * from credential_email_outbox where tenant_id=$1 and user_id=$2 and template='password_recovery' order by created_at desc,id desc limit 1",
        [tenant, account.id],
      )
    ).rows[0];
    const payload = decryptCredentialEmail(key, tenant, row.id, row.payload);
    const token = new URLSearchParams(new URL(payload.resetUrl!).hash.slice(1)).get("token")!;
    return { token, row, payload };
  }
  it("migrates additively and reruns without changes", async () => {
    expect(await migrateSourceModule(db, "security", { throughVersion: 34 })).toBe(false);
    expect(await migrateSourceModule(db, "runtime", { throughVersion: 3 })).toBe(false);
  });
  it("moves a ledger that recorded small_table_statistics as runtime 3 to its renumbered version 7", async () => {
    const ledger = async () =>
      (
        await db.query<{ version: number; name: string }>(
          "select version,name from nexora_schema_migration where module_name='runtime' and version in (3,7) order by version",
        )
      ).rows;
    expect(await ledger()).toEqual([
      { version: 3, name: "password_recovery_email" },
      { version: 7, name: "small_table_statistics" },
    ]);
    // Reproduce the assistant-branch ledger: small_table_statistics took version 3.
    await db.query("delete from nexora_schema_migration where module_name='runtime' and version=3");
    await db.query("update nexora_schema_migration set version=3 where module_name='runtime' and version=7");
    try {
      // The ceiling stops before re-running version 3; reconciliation still happens first.
      expect(await migrateSourceModule(db, "runtime", { throughVersion: 2 })).toBe(false);
      expect(await ledger()).toEqual([{ version: 7, name: "small_table_statistics" }]);
    } finally {
      await db.query(
        "insert into nexora_schema_migration(module_name,version,name) values('runtime',3,'password_recovery_email') on conflict do nothing",
      );
    }
    expect(await migrateSourceModule(db, "runtime")).toBe(false);
  });
  it("returns one public response and queues no email for unknown or inactive accounts", async () => {
    const inactive = await user("inactive");
    expect(await service.request("absent@example.test", randomUUID())).toEqual(recoveryAccepted);
    expect(await service.request(inactive.email, randomUUID())).toEqual(recoveryAccepted);
    expect(
      (await db.query("select count(*)::int n from credential_email_outbox where tenant_id=$1", [tenant])).rows[0].n,
    ).toBe(0);
  });
  it("stores only a digest, encrypts the link, and leaves the password unchanged on request", async () => {
    const account = await user(),
      issued = await link(account);
    expect(issued.payload.resetUrl).toMatch(/^https:\/\/erp\.example\.test\/reset-password#token=/);
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.row.payload.toString()).not.toContain(issued.token);
    const record = (
      await db.query("select * from security_password_recovery where tenant_id=$1 and user_id=$2", [tenant, account.id])
    ).rows[0];
    expect(JSON.stringify(record)).not.toContain(issued.token);
    expect(record.token_hash).toMatch(/^[a-f0-9]{64}$/);
    const credential = await new SourceTenantAuthenticationRepository(db).findPasswordCredential(tenant, account.id);
    expect(await verifyCompatiblePassword(credential!.encodedPasswordHash, initial)).toBe(true);
  });
  it("updates the password once, ends old sessions, audits and queues a notification", async () => {
    const account = await user(),
      issued = await link(account),
      repo = new SourceTenantAuthenticationRepository(db);
    const sessions = new TenantSessionService(
      new RedisTenantSessionStore(redis, `${prefix}:sessions`),
      "session-test-secret-32-bytes-long",
      { idleTimeoutMs: 30 * 60_000, absoluteTimeoutMs: 8 * 60 * 60_000 },
      repo,
    );
    const session = await sessions.issue(tenant, account.id, { sourceIp: "127.0.0.1" });
    const password = "A different recovery phrase 2027!";
    expect(await service.reset(issued.token, password, randomUUID(), randomUUID())).toEqual({
      status: "password_reset",
    });
    await expect(service.reset(issued.token, password, randomUUID(), randomUUID())).rejects.toMatchObject({
      code: "INVALID_PASSWORD_RESET",
    });
    const credential = await repo.findPasswordCredential(tenant, account.id);
    expect(await verifyCompatiblePassword(credential!.encodedPasswordHash, password)).toBe(true);
    expect(await verifyCompatiblePassword(credential!.encodedPasswordHash, initial)).toBe(false);
    expect(await sessions.get(session.token)).toBeNull();
    expect(
      (
        await db.query(
          "select count(*)::int n from security_audit_event where tenant_id=$1 and entity_id=$2 and action='security.user.password.recovered'",
          [tenant, account.id],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await db.query(
          "select count(*)::int n from credential_email_outbox where tenant_id=$1 and user_id=$2 and template='password_changed'",
          [tenant, account.id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("rejects expired links and changed email addresses without changing credentials", async () => {
    const a = await user(),
      expired = await link(a);
    await db.query(
      "update security_password_recovery set created_at=now()-interval '16 minutes',expires_at=now()-interval '1 minute' where tenant_id=$1 and user_id=$2",
      [tenant, a.id],
    );
    await expect(
      service.reset(expired.token, "A valid new password 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
    const b = await user(),
      changed = await link(b);
    await db.query("update security_user_account set email=$3 where tenant_id=$1 and id=$2", [
      tenant,
      b.id,
      `changed-${randomUUID()}@example.test`,
    ]);
    await expect(
      service.reset(changed.token, "A valid new password 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
  });
  it("rejects a reused password without consuming the link", async () => {
    const a = await user(),
      issued = await link(a);
    await expect(service.reset(issued.token, initial, randomUUID(), randomUUID())).rejects.toMatchObject({
      code: "PASSWORD_POLICY_REJECTED",
    });
    await expect(
      service.reset(issued.token, "A different new password 2027!", randomUUID(), randomUUID()),
    ).resolves.toEqual({ status: "password_reset" });
  });
  it("allows exactly one concurrent consumption and invalidates other outstanding links", async () => {
    const a = await user(),
      one = await link(a),
      two = await link(a);
    const outcomes = await Promise.allSettled([
      service.reset(one.token, "Concurrent new password 2027!", randomUUID(), randomUUID()),
      service.reset(one.token, "Another concurrent password 2027!", randomUUID(), randomUUID()),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(
      service.reset(two.token, "Cannot use stale reset link 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
  });
  it("fails closed without email configuration and rejects untrusted origins", async () => {
    const unavailable = new PasswordRecoveryService(
      db,
      new RedisLoginThrottleStore(redis, `${prefix}:off`),
      "t".repeat(32),
      secret,
      null,
    );
    const app = createApp({
      config: { allowedOrigins: new Set(["https://erp.example.test"]) },
      logger: createLogger(new PassThrough()),
      metrics: createMetrics(),
      passwordRecoveryService: unavailable,
    });
    expect(
      (
        await request(app)
          .post("/api/v1/auth/forgot-password")
          .set("origin", "https://evil.example.test")
          .send({ email: "absent@example.test" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post("/api/v1/auth/forgot-password")
          .set("origin", "https://erp.example.test")
          .send({ email: "absent@example.test" })
      ).status,
    ).toBe(503);
  });
  it("completes the public API flow with a trusted origin and issues no authenticated cookie", async () => {
    const a = await user();
    const app = createApp({
      config: { allowedOrigins: new Set(["https://erp.example.test"]) },
      logger: createLogger(new PassThrough()),
      metrics: createMetrics(),
      passwordRecoveryService: service,
    });
    const accepted = await request(app)
      .post("/api/v1/auth/forgot-password")
      .set("origin", "https://erp.example.test")
      .send({ email: a.email });
    expect(accepted.status).toBe(202);
    expect(accepted.body).toEqual(recoveryAccepted);
    expect(accepted.headers["cache-control"]).toBe("no-store");
    const row = (
      await db.query(
        "select * from credential_email_outbox where tenant_id=$1 and user_id=$2 and template='password_recovery'",
        [tenant, a.id],
      )
    ).rows[0];
    const token = new URLSearchParams(
      new URL(decryptCredentialEmail(key, tenant, row.id, row.payload).resetUrl!).hash.slice(1),
    ).get("token")!;
    const reset = await request(app)
      .post("/api/v1/auth/reset-password")
      .set("origin", "https://erp.example.test")
      .send({ token, new_password: "HTTP recovered account phrase 2027!" });
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ status: "password_reset" });
    expect(reset.headers["set-cookie"]).toBeUndefined();
  });
  it("limits requests by email even when source IPs change", async () => {
    const email = `bounded-${randomUUID()}@example.test`;
    for (let i = 0; i < 5; i++) await service.request(email, randomUUID());
    await expect(service.request(email, randomUUID())).rejects.toMatchObject({ code: "PASSWORD_RECOVERY_THROTTLED" });
  });
  it("delivers the actual reset link over SMTP and clears the encrypted payload", async () => {
    // Isolate this lease batch from other intentionally pending test deliveries.
    await db.query("update credential_email_outbox set next_attempt_at=now()+interval '1 hour' where tenant_id=$1", [
      tenant,
    ]);
    const a = await user(),
      issued = await link(a),
      received: string[] = [];
    const server = createServer((socket) => {
      socket.write("220 recovery-test\r\n");
      let buffer = "",
        data = false,
        message = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        let index;
        while ((index = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (data) {
            if (line === ".") {
              data = false;
              received.push(message);
              socket.write("250 accepted\r\n");
            } else message += line + "\r\n";
          } else if (line.startsWith("EHLO")) socket.write("250 recovery-test\r\n");
          else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO")) socket.write("250 ok\r\n");
          else if (line === "DATA") {
            data = true;
            socket.write("354 continue\r\n");
          } else if (line === "QUIT") socket.end("221 bye\r\n");
          else socket.write("502 unsupported\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const sender = new SmtpEmailSender({
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        secure: false,
        user: null,
        password: null,
        from: "erp@example.test",
        timeoutMs: 5000,
      });
      const result = await processSendEmailBatch(
        { now: new Date(), batchSize: 1 },
        { store: new PostgresCredentialEmailOutbox(db, key), sender },
      );
      expect(result.sent).toBe(1);
      const bodies = received[0]!
        .split("Content-Transfer-Encoding: base64\r\n\r\n")
        .slice(1)
        .map((part) => Buffer.from(part.split("\r\n--")[0]!.replace(/\r\n/g, ""), "base64").toString())
        .join("\n");
      expect(bodies).toContain(issued.payload.resetUrl);
      expect(bodies).not.toContain(initial);
      expect(
        (await db.query("select payload,status from credential_email_outbox where id=$1", [issued.row.id])).rows[0],
      ).toMatchObject({ payload: null, status: "sent" });
      await expect(
        service.reset(issued.token, "SMTP delivered new phrase 2027!", randomUUID(), randomUUID()),
      ).resolves.toEqual({ status: "password_reset" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
  it("rejects links after an administrator changes credentials or locks the account", async () => {
    const a = await user(),
      issued = await link(a);
    await db.query(
      "update security_password_credential set password_version=password_version+1 where tenant_id=$1 and user_id=$2",
      [tenant, a.id],
    );
    await expect(
      service.reset(issued.token, "Different credentials phrase 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
    const b = await user(),
      locked = await link(b);
    await db.query("update security_user_account set status='locked' where tenant_id=$1 and id=$2", [tenant, b.id]);
    await expect(
      service.reset(locked.token, "Different credentials phrase 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
  });
  it("does not use a matching username to send recovery to a different registered email", async () => {
    const a = await user(),
      claimed = `alias-${randomUUID()}@example.test`;
    await db.query(
      "insert into security_login_identifier(tenant_id,user_id,identifier_kind,identifier_hmac,lifecycle_state,source_reference) values($1,$2,'username',$3,'active','recovery-test')",
      [tenant, a.id, loginIdentifierHmac(secret, "username", claimed)],
    );
    expect(await service.request(claimed, randomUUID())).toEqual(recoveryAccepted);
    expect(
      (
        await db.query("select count(*)::int n from security_password_recovery where tenant_id=$1 and user_id=$2", [
          tenant,
          a.id,
        ])
      ).rows[0].n,
    ).toBe(0);
  });
  it("keeps independent credentials separate across organisations with the same email", async () => {
    const other = `recovery-other-${randomUUID()}`;
    await db.query(
      "insert into tenant(id,name,plan,region,status,default_locale) values($1,'Other recovery organisation','enterprise','test','active','en-US')",
      [other],
    );
    const a = await user(),
      b = await user("active", a.email, other),
      issued = await link(a),
      next = "Independent organisation phrase 2027!";
    expect(
      (
        await db.query("select count(*)::int n from security_password_recovery where tenant_id=$1 and user_id=$2", [
          other,
          b.id,
        ])
      ).rows[0].n,
    ).toBe(1);
    await service.reset(issued.token, next, randomUUID(), randomUUID());
    const repo = new SourceTenantAuthenticationRepository(db),
      independent = await repo.findPasswordCredential(other, b.id);
    expect(await verifyCompatiblePassword(independent!.encodedPasswordHash, initial)).toBe(true);
    expect(await verifyCompatiblePassword(independent!.encodedPasswordHash, next)).toBe(false);
  });
  it("preserves explicitly shared credentials and invalidates linked sessions and reset links", async () => {
    const other = `recovery-shared-${randomUUID()}`;
    await db.query(
      "insert into tenant(id,name,plan,region,status,default_locale) values($1,'Linked recovery organisation','enterprise','test','active','en-US')",
      [other],
    );
    const a = await user(),
      b = await user("active", a.email, other),
      shared = randomUUID();
    await db.query("insert into security_shared_password(id,argon2_hash) values($1,$2)", [
      shared,
      await hashPassword(initial),
    ]);
    await db.query(
      `update security_password_credential set shared_password_id=$1,algorithm=null,iterations=null,salt=null,password_hash=null,argon2_hash=null,argon2_updated_at=null where (tenant_id=$2 and user_id=$3) or (tenant_id=$4 and user_id=$5)`,
      [shared, tenant, a.id, other, b.id],
    );
    const issued = await link(a),
      repo = new SourceTenantAuthenticationRepository(db);
    const linkedRow = (
      await db.query(
        "select * from credential_email_outbox where tenant_id=$1 and user_id=$2 and template='password_recovery' order by created_at desc limit 1",
        [other, b.id],
      )
    ).rows[0];
    const linkedToken = new URLSearchParams(
      new URL(decryptCredentialEmail(key, other, linkedRow.id, linkedRow.payload).resetUrl!).hash.slice(1),
    ).get("token")!;
    const sessions = new TenantSessionService(
        new RedisTenantSessionStore(redis, `${prefix}:linked-sessions`),
        "linked-session-secret-32-bytes-long",
        { idleTimeoutMs: 30 * 60_000, absoluteTimeoutMs: 8 * 60 * 60_000 },
        repo,
      ),
      session = await sessions.issue(other, b.id, { sourceIp: "127.0.0.1" });
    await service.reset(issued.token, "Updated shared organisation phrase 2027!", randomUUID(), randomUUID());
    expect(
      await verifyCompatiblePassword(
        (await repo.findPasswordCredential(other, b.id))!.encodedPasswordHash,
        "Updated shared organisation phrase 2027!",
      ),
    ).toBe(true);
    expect(await sessions.get(session.token)).toBeNull();
    await expect(
      service.reset(linkedToken, "Cannot reuse linked recovery 2027!", randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_RESET" });
  });
  it("rolls back password, token and queued notification when the audit insert fails", async () => {
    const a = await user(),
      issued = await link(a),
      name = `recovery_fail_${randomBytes(5).toString("hex")}`;
    await db.query(
      `create function ${name}() returns trigger language plpgsql as $$ begin if NEW.actor_id='${a.id}' and NEW.action='security.user.password.recovered' then raise exception 'Synthetic audit failure'; end if; return NEW; end $$`,
    );
    await db.query(
      `create trigger ${name} before insert on security_audit_event for each row execute function ${name}()`,
    );
    try {
      await expect(
        service.reset(issued.token, "A rolled back password phrase 2027!", randomUUID(), randomUUID()),
      ).rejects.toMatchObject({ code: "PASSWORD_RECOVERY_UNAVAILABLE" });
      expect(
        await verifyCompatiblePassword(
          (await new SourceTenantAuthenticationRepository(db).findPasswordCredential(tenant, a.id))!
            .encodedPasswordHash,
          initial,
        ),
      ).toBe(true);
      expect(
        (
          await db.query("select consumed_at from security_password_recovery where tenant_id=$1 and user_id=$2", [
            tenant,
            a.id,
          ])
        ).rows[0].consumed_at,
      ).toBeNull();
      expect(
        (
          await db.query(
            "select count(*)::int n from credential_email_outbox where tenant_id=$1 and user_id=$2 and template='password_changed'",
            [tenant, a.id],
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      await db.query(`drop trigger ${name} on security_audit_event`);
      await db.query(`drop function ${name}()`);
    }
    await expect(
      service.reset(issued.token, "A successful password phrase 2027!", randomUUID(), randomUUID()),
    ).resolves.toEqual({ status: "password_reset" });
  });
  it("enforces recovery row isolation with a non-superuser runtime role", async () => {
    const client = await db.connect();
    try {
      await client.query("begin read only");
      await client.query(`set local role "${runtimeRole}"`);
      expect((await client.query("select count(*)::int n from security_password_recovery")).rows[0].n).toBe(0);
      await client.query("select set_config('nexora.tenant_id',$1,true)", [tenant]);
      const rows = (await client.query("select distinct tenant_id from security_password_recovery")).rows;
      expect(rows).toEqual([{ tenant_id: tenant }]);
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
  it("enforces organisation password requirements without consuming a rejected link", async () => {
    const a = await user(),
      issued = await link(a);
    const configured = new PasswordRecoveryService(
      db,
      new RedisLoginThrottleStore(redis, `${prefix}:policy`),
      "t".repeat(32),
      secret,
      config,
      {
        async loadEffectiveSecurityPolicy() {
          return {
            passwordMinimumLength: 20,
            passwordRequireUppercase: true,
            passwordRequireLowercase: true,
            passwordRequireNumber: true,
            passwordRequireSymbol: true,
            sessionIdleMs: 1800000,
            sessionAbsoluteMs: 28800000,
            concurrentSessionLimit: 5,
            loginMaximumFailures: 5,
            loginWindowMs: 900000,
            loginBlockMs: 900000,
            delegationMaximumMs: 86400000,
            impersonationMaximumMs: 3600000,
          };
        },
      },
    );
    await expect(configured.reset(issued.token, "Shorter8!", randomUUID(), randomUUID())).rejects.toMatchObject({
      code: "PASSWORD_POLICY_REJECTED",
    });
    await expect(
      configured.reset(issued.token, "A strong organisation password 2027!", randomUUID(), randomUUID()),
    ).resolves.toEqual({ status: "password_reset" });
  });
});
