import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";
import type { TenantAuthApiService, TenantSessionApiService } from "../../server/api/src/modules/auth/tenant-router.js";
import type { SalesRepository } from "../../server/api/src/modules/sales/router.js";
import type { SourceAssistantConversationRepository } from "../../server/api/src/modules/assistant/conversations.js";
import type { SourceAssistantActionRepository } from "../../server/api/src/modules/assistant/actions/store.js";
import type { AssistantRateLimiter } from "../../server/api/src/modules/assistant/rate-limit.js";
import { GeminiClient } from "../../server/api/src/modules/assistant/gemini/client.js";
import { redactPersonalData } from "../../server/api/src/modules/assistant/gemini/redact.js";
import { processAssistantRetention } from "../../server/worker/src/jobs/assistant-retention.js";

/** Phase 8 security review: personal data, logs, CSRF and origin, rate limits and retention. */
const personal = {
  email: "ali.raza@lahoretraders.example",
  mobile: "+92 300 1234567",
  local: "0300-1234567",
  landline: "042 35761234",
  cnic: "35202-1234567-1",
  ntn: "1234567-8",
  iban: "PK36SCBL0000001123456702",
  card: "4111 1111 1111 1111",
};

describe("personal data never reaches Gemini", () => {
  it("redacts every kind of personal data and keeps amounts, codes and dates", () => {
    const text = Object.values(personal).join(" | ");
    const redacted = redactPersonalData(text);
    for (const value of Object.values(personal)) expect(redacted).not.toContain(value);
    expect(redacted).toBe(
      "[email] | [phone] | [phone] | [phone] | [national ID] | [tax number] | [bank account] | [card number]",
    );
    const business =
      "Invoice INV-702 for CUS-001 is PKR 1,250,000.50, due 2026-12-03; payment BP-2026-00000012 and journal MJ-2026-000253.";
    expect(redactPersonalData(business)).toBe(business);
  });

  it("sends only redacted text in both the instruction and the question", async () => {
    let sent = "";
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sent = String(init?.body);
      return new Response(
        JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"ok":true}' }] } }] }),
        { status: 200 },
      );
    });
    const client = new GeminiClient({
      apiKey: "test-key",
      model: "gemini-test",
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await client.generateJson({
      system: `Record facts: contact ${personal.email}, phone ${personal.mobile}.`,
      user: `Who is customer CUS-001? Their CNIC is ${personal.cnic} and IBAN ${personal.iban}.`,
      schema: { type: "object" },
      parse: (value) => value,
    });
    for (const value of Object.values(personal)) expect(sent).not.toContain(value);
    expect(sent).toContain("CUS-001");
    expect(sent).not.toContain("test-key");
  });
});

const company = "company-a";
const conversation = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";

function testApp(options: { csrf?: string; limited?: boolean; failing?: boolean } = {}) {
  const session = { tenantId: "tenant-a", userId: "user-a", activeCompanyId: company };
  const sessions = {
    get: vi.fn(async () => session),
    authorizeMutation: vi.fn(async (_token: string, csrf: string) =>
      csrf === "csrf-ok" ? { status: "ok", session } : { status: "invalid_csrf" },
    ),
  } as unknown as TenantSessionApiService;
  const authentication = {
    loadAuthenticatedAccount: vi.fn(async (tenantId: string, userId: string) => ({
      tenantId,
      userId,
      permissions: ["sales.document.read", "finance.subledger.manage"],
    })),
  } as unknown as TenantAuthApiService;
  const stored = {
    conversation: {
      id: conversation,
      company_id: company,
      title: null,
      archived: false,
      created_at: "2026-12-03T10:00:00.000Z",
      updated_at: "2026-12-03T10:00:00.000Z",
    },
  };
  const conversations = {
    create: vi.fn(async () => stored.conversation),
    update: vi.fn(async () => stored.conversation),
    remove: vi.fn(async () => true),
    context: vi.fn(async () => ({})),
    append: vi.fn(),
    replaceAnswer: vi.fn(),
  };
  const actions = {
    open: vi.fn(),
    get: vi.fn(async () => undefined),
    create: vi.fn(),
    update: vi.fn(),
    claim: vi.fn(),
    attachMessage: vi.fn(),
  };
  const take = vi.fn<AssistantRateLimiter["take"]>().mockResolvedValue(options.limited ? 30 : null);
  const logs = new PassThrough();
  let logged = "";
  logs.on("data", (chunk) => (logged += String(chunk)));
  const list = vi.fn(async () => {
    if (options.failing) throw new Error("database connection reset");
    return { items: [], total: 0 };
  });
  const app = createApp({
    config: { allowedOrigins: new Set(["https://nexora.example"]) },
    logger: createLogger(logs),
    metrics: createMetrics(),
    readiness: {},
    authService: authentication,
    sessionService: sessions,
    salesRepository: { list } as unknown as SalesRepository,
    assistantConversations: conversations as unknown as SourceAssistantConversationRepository,
    assistantActions: actions as unknown as SourceAssistantActionRepository,
    assistantRateLimiter: { take },
  });
  return { app, take, actions, logged: () => logged };
}

/** Every assistant route that changes something. */
const writes: readonly (readonly ["post" | "patch" | "delete", string, object])[] = [
  ["post", "/conversations", { company_id: company }],
  ["patch", `/conversations/${conversation}?company_id=${company}`, { title: "Renamed" }],
  ["delete", `/conversations/${conversation}?company_id=${company}`, {}],
  ["post", `/conversations/${conversation}/messages?company_id=${company}`, { question: "Show SO-001" }],
  ["post", `/actions/${conversation}/confirm?company_id=${company}`, { version: 1 }],
  ["post", `/actions/${conversation}/cancel?company_id=${company}`, { version: 1 }],
];

describe("assistant write routes", () => {
  it.each(writes)("%s %s needs the CSRF token and an allowed origin", async (method, path, body) => {
    const { app } = testApp();
    const call = () => request(app)[method](`/api/v1/assistant${path}`).set("cookie", "nexora_session=x");
    await call().set("x-csrf-token", "wrong").send(body).expect(403);
    await call().send(body).expect(403);
    await call().set("x-csrf-token", "csrf-ok").set("origin", "https://evil.example").send(body).expect(403);
  });

  it("limits confirmations like questions", async () => {
    const { app, take, actions } = testApp({ limited: true });
    const limited = await request(app)
      .post(`/api/v1/assistant/actions/${conversation}/confirm?company_id=${company}`)
      .set("cookie", "nexora_session=x")
      .set("x-csrf-token", "csrf-ok")
      .send({ version: 1 });
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("30");
    expect(take).toHaveBeenCalledWith("tenant-a", "user-a");
    expect(actions.get).not.toHaveBeenCalled();
  });

  it("never writes the question to the logs, even when answering fails", async () => {
    const { app, logged } = testApp({ failing: true });
    const ask = (question: string) =>
      request(app)
        .post("/api/v1/assistant/questions")
        .set("cookie", "nexora_session=x")
        .send({ company_id: company, question });
    // One question reaches a failing source; the other carries personal data.
    await ask("List the approved sales orders").expect(500);
    await ask(`Please call ${personal.email} on ${personal.mobile}`).expect(200);
    expect(logged()).toContain("request failed");
    expect(logged()).not.toContain("approved sales orders");
    expect(logged()).not.toContain(personal.email);
    expect(logged()).not.toContain("1234567");
  });
});

describe("conversation retention", () => {
  it("deletes conversations past the retention period, tenant by tenant, in batches", async () => {
    const repository = {
      activeTenants: vi.fn(async () => ["tenant-a", "tenant-b", "tenant-c"]),
      deleteBefore: vi.fn(async (tenant: string) => (tenant === "tenant-a" ? 3 : 1)),
    };
    const result = await processAssistantRetention(
      { now: new Date("2026-12-03T00:00:00Z"), retentionDays: 180, tenantLimit: 2, batchSize: 500 },
      repository,
    );
    expect(result).toEqual({ tenantsScanned: 2, conversationsDeleted: 4, tenantScanTruncated: true });
    expect(repository.deleteBefore).toHaveBeenCalledWith("tenant-a", new Date("2026-06-06T00:00:00Z"), 500);
    await expect(
      processAssistantRetention({ now: new Date(), retentionDays: 0, tenantLimit: 1, batchSize: 1 }, repository),
    ).rejects.toThrow("ASSISTANT_RETENTION_DAYS_INVALID");
  });
});
