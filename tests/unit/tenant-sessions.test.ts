import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  TenantSessionService,
  type TenantSessionRecord,
  type TenantSessionStore,
} from "../../packages/auth/src/index.js";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";

class MemoryTenantSessionStore implements TenantSessionStore {
  readonly records = new Map<string, TenantSessionRecord>();

  async create(record: TenantSessionRecord) {
    this.records.set(record.id, record);
  }

  async findByTokenHash(tokenHash: string) {
    return [...this.records.values()].find((record) => record.tokenHash === tokenHash) ?? null;
  }

  async touch(id: string, now: Date, idleExpiresAt: Date) {
    const record = this.records.get(id);
    if (!record || record.idleExpiresAt <= now || record.absoluteExpiresAt <= now) return null;
    const updated = { ...record, lastSeenAt: now, idleExpiresAt };
    this.records.set(id, updated);
    return updated;
  }

  async rotate(previousId: string, replacement: TenantSessionRecord, now: Date) {
    const previous = this.records.get(previousId);
    if (!previous || previous.idleExpiresAt <= now || previous.absoluteExpiresAt <= now) return false;
    this.records.delete(previousId);
    this.records.set(replacement.id, replacement);
    return true;
  }

  async revoke(id: string) {
    return this.records.delete(id);
  }

  async revokeByTokenHash(tokenHash: string) {
    const record = await this.findByTokenHash(tokenHash);
    return record ? this.records.delete(record.id) : false;
  }

  async revokeAll(tenantId: string, userId: string) {
    let count = 0;
    for (const [id, record] of this.records) {
      if (record.tenantId === tenantId && record.userId === userId) {
        this.records.delete(id);
        count += 1;
      }
    }
    return count;
  }

  async setImpersonation(id: string, context: TenantSessionRecord["impersonation"] | null) {
    const record = this.records.get(id);
    if (!record) return false;
    if (context) this.records.set(id, { ...record, impersonation: context });
    else {
      const remaining = { ...record };
      delete remaining.impersonation;
      this.records.set(id, remaining);
    }
    return true;
  }

  async setActiveCompany(id: string, companyId: string | null) {
    const record = this.records.get(id);
    if (!record) return false;
    this.records.set(id, { ...record, activeCompanyId: companyId });
    return true;
  }

  async enforceConcurrentLimit(tenantId: string, userId: string, maximum: number, keepId: string) {
    const records = [...this.records.values()]
      .filter((record) => record.tenantId === tenantId && record.userId === userId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const record of records.slice(0, Math.max(0, records.length - maximum)))
      if (record.id !== keepId) this.records.delete(record.id);
  }
}

describe("TenantSessionService", () => {
  it("keeps the browser cookie through active use and enforces both session deadlines", async () => {
    const start = Date.now();
    let now = start;
    const idleTimeoutMs = 60_000;
    const absoluteTimeoutMs = 5 * idleTimeoutMs;
    const sessions = new TenantSessionService(
      new MemoryTenantSessionStore(),
      "s".repeat(32),
      { idleTimeoutMs, absoluteTimeoutMs },
      { loadSessionVersion: async () => 1 },
      () => new Date(now),
    );
    const account = {
      tenantId: "tenant-a",
      organizationName: "Tenant A",
      userId: "user-a",
      email: "user@example.test",
      displayName: "User A",
      roles: [],
      permissions: [],
      sessionVersion: 1,
      mustChangePassword: false,
      passwordVersion: 1,
    };
    const origin = "https://erp.example.test";
    const api = request(createApp({
      config: { allowedOrigins: new Set([origin]), nodeEnv: "production" },
      logger: createLogger(new PassThrough()),
      metrics: createMetrics(),
      authService: {
        verifyPasswordCredentials: async () => ({ status: "verified", accounts: [account] }),
        loadAuthenticatedAccount: async () => account,
        loadPasswordVerifiedAccount: async () => account,
        recordTrustedAuthenticationEvent: async () => undefined,
        changeInitialPassword: async () => null,
      },
      sessionService: sessions,
      readiness: {},
      version: "session-test",
    }));
    const login = () => api.post("/api/v1/auth/login").set("origin", origin)
      .send({ identifier: account.email, password: "fixture-password" }).expect(200);
    const restore = (cookie: string) => api.get("/api/v1/auth/session").set("cookie", cookie);
    const signedIn = await login();
    const [cookie] = signedIn.headers["set-cookie"] as string[];
    expect(cookie).toContain(`Expires=${new Date(start + absoluteTimeoutMs).toUTCString()}`);
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Strict");
    expect(signedIn.body.idle_expires_at).toBe(new Date(start + idleTimeoutMs).toISOString());

    now = start + 45_000;
    const touched = await restore(cookie!).expect(200);
    expect(touched.body.idle_expires_at).toBe(new Date(start + 105_000).toISOString());
    expect(touched.headers["set-cookie"]).toBeUndefined();

    now = start + 90_000;
    await restore(cookie!).expect(200);
    const rotated = await api.post("/api/v1/auth/session/rotate")
      .set("origin", origin).set("cookie", cookie!).set("x-csrf-token", signedIn.body.csrf_token).expect(200);
    const [rotatedCookie] = rotated.headers["set-cookie"] as string[];
    expect(rotatedCookie).not.toBe(cookie);
    expect(rotatedCookie).toContain(`Expires=${new Date(start + absoluteTimeoutMs).toUTCString()}`);
    const stale = await restore(cookie!).expect(401);
    expect(stale.headers["set-cookie"]).toBeUndefined();

    for (const offset of [135_000, 180_000, 225_000, 270_000]) {
      now = start + offset;
      const renewed = await restore(rotatedCookie!).expect(200);
      expect(renewed.body.idle_expires_at).toBe(new Date(Math.min(now + idleTimeoutMs, start + absoluteTimeoutMs)).toISOString());
    }
    now = start + absoluteTimeoutMs;
    await restore(rotatedCookie!).expect(401);

    const idleLogin = await login();
    const [idleCookie] = idleLogin.headers["set-cookie"] as string[];
    now += idleTimeoutMs;
    await restore(idleCookie!).expect(401);
  });

  it("applies active tenant timeout and concurrent-session limits", async () => {
    const store = new MemoryTenantSessionStore();
    const now = new Date("2026-10-16T12:00:00.000Z");
    const service = new TenantSessionService(
      store,
      "s".repeat(32),
      { idleTimeoutMs: 30 * 60_000, absoluteTimeoutMs: 8 * 3_600_000 },
      { loadSessionVersion: async () => 1 },
      () => now,
      undefined,
      {
        loadEffectiveSecurityPolicy: async () => ({
          passwordMinimumLength: 12,
          passwordRequireUppercase: true,
          passwordRequireLowercase: true,
          passwordRequireNumber: true,
          passwordRequireSymbol: true,
          sessionIdleMs: 10 * 60_000,
          sessionAbsoluteMs: 2 * 3_600_000,
          concurrentSessionLimit: 1,
          loginMaximumFailures: 4,
          loginWindowMs: 15 * 60_000,
          loginBlockMs: 30 * 60_000,
          delegationMaximumMs: 7 * 86_400_000,
          impersonationMaximumMs: 15 * 60_000,
        }),
      },
    );
    const first = await service.issue("tenant-a", "user-a");
    const second = await service.issue("tenant-a", "user-a");
    expect(await service.get(first.token)).toBeNull();
    expect((await service.get(second.token))?.idleExpiresAt.toISOString()).toBe("2026-10-16T12:10:00.000Z");
    expect((await service.get(second.token))?.absoluteExpiresAt.toISOString()).toBe("2026-10-16T14:00:00.000Z");
  });
  it("issues tenant-bound opaque sessions, prevents fixation, rotates, and revokes", async () => {
    const store = new MemoryTenantSessionStore();
    let currentSessionVersion = 1;
    const service = new TenantSessionService(
      store,
      "s".repeat(32),
      {
        idleTimeoutMs: 30 * 60 * 1_000,
        absoluteTimeoutMs: 8 * 60 * 60 * 1_000,
      },
      { loadSessionVersion: async () => currentSessionVersion },
    );
    const first = await service.issue("tenant-a", "user-a", {
      sourceIp: "203.0.113.10",
      userAgent: "test-agent",
    });

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(first.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...store.records.values()][0]).toMatchObject({ tenantId: "tenant-a", userId: "user-a" });
    expect([...store.records.values()][0]).toMatchObject({ sessionVersion: 1 });
    expect([...store.records.values()][0]?.tokenHash).not.toContain(first.token);

    const replacement = await service.issue("tenant-a", "user-a", {}, first.token);
    expect(await service.get(first.token)).toBeNull();
    expect(await service.get(replacement.token)).not.toBeNull();

    await expect(service.rotate(replacement.token, "wrong")).resolves.toEqual({ status: "invalid_csrf" });
    const rotated = await service.rotate(replacement.token, replacement.csrfToken);
    expect(rotated.status).toBe("ok");
    expect(await service.get(replacement.token)).toBeNull();
    if (rotated.status === "ok") {
      currentSessionVersion = 2;
      expect(await service.get(rotated.token)).toBeNull();
      const replacementAfterRevocation = await service.issue("tenant-a", "user-a");
      await expect(
        service.logoutAll(replacementAfterRevocation.token, replacementAfterRevocation.csrfToken),
      ).resolves.toEqual({ status: "ok" });
      expect(await service.get(replacementAfterRevocation.token)).toBeNull();
    }
  });

  it("records the company chosen after sign-in, keeps it across rotation, and clears it", async () => {
    const store = new MemoryTenantSessionStore();
    const service = new TenantSessionService(
      store,
      "s".repeat(32),
      { idleTimeoutMs: 30 * 60_000, absoluteTimeoutMs: 8 * 3_600_000 },
      { loadSessionVersion: async () => 1 },
    );
    const issued = await service.issue("tenant-a", "user-a");
    expect(issued.activeCompanyId).toBeNull();
    await expect(service.setActiveCompany(issued.token, "wrong", "company-1")).resolves.toEqual({
      status: "invalid_csrf",
    });
    const chosen = await service.setActiveCompany(issued.token, issued.csrfToken, "company-1");
    expect(chosen).toMatchObject({ status: "ok", session: { activeCompanyId: "company-1" } });
    expect((await service.get(issued.token))?.activeCompanyId).toBe("company-1");

    const rotated = await service.rotate(issued.token, issued.csrfToken);
    expect(rotated.status).toBe("ok");
    if (rotated.status !== "ok") return;
    expect(rotated.activeCompanyId).toBe("company-1");
    expect((await service.get(rotated.token))?.activeCompanyId).toBe("company-1");

    const left = await service.setActiveCompany(rotated.token, rotated.csrfToken, null);
    expect(left).toMatchObject({ status: "ok", session: { activeCompanyId: null } });
    expect((await service.get(rotated.token))?.activeCompanyId).toBeNull();
  });

  it("revalidates impersonation authority and both account session versions on every use", async () => {
    const store = new MemoryTenantSessionStore();
    const versions = new Map([
      ["real-user", 1],
      ["target-user", 3],
    ]);
    let contextActive = true;
    const service = new TenantSessionService(
      store,
      "s".repeat(32),
      { idleTimeoutMs: 60_000, absoluteTimeoutMs: 300_000 },
      { loadSessionVersion: async (_tenantId, userId) => versions.get(userId) ?? null },
      () => new Date("2026-10-16T12:00:00.000Z"),
      { validateImpersonationContext: async () => contextActive },
    );
    const issued = await service.issue("tenant-a", "real-user");
    const started = await service.startImpersonation(issued.token, {
      requestId: "impersonation-1",
      requestVersion: 4,
      targetUserId: "target-user",
      targetSessionVersion: 3,
      expiresAt: new Date("2026-10-16T12:10:00.000Z"),
    });
    expect(started?.impersonation?.targetUserId).toBe("target-user");
    contextActive = false;
    expect((await service.get(issued.token))?.impersonation).toBeUndefined();

    contextActive = true;
    const restarted = await service.startImpersonation(issued.token, {
      requestId: "impersonation-2",
      requestVersion: 2,
      targetUserId: "target-user",
      targetSessionVersion: 3,
      expiresAt: new Date("2026-10-16T12:10:00.000Z"),
    });
    expect(restarted).not.toBeNull();
    versions.set("target-user", 4);
    expect((await service.get(issued.token))?.impersonation).toBeUndefined();
  });
});
