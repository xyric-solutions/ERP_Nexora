import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { assistantUnavailableMessage, type SalesDocument } from "@nexora/contracts";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";
import type { TenantAuthApiService, TenantSessionApiService } from "../../server/api/src/modules/auth/tenant-router.js";
import type { SalesRepository } from "../../server/api/src/modules/sales/router.js";
import type { SourceAssistantConversationRepository } from "../../server/api/src/modules/assistant/conversations.js";
import type { AssistantRateLimiter } from "../../server/api/src/modules/assistant/rate-limit.js";

const company = "company-a";
const id = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const cookie = "nexora_session=conversation-test";
const order = {
  id: "order-1",
  code: "SO-032",
  state: "approved",
  kind: "order",
  currency: "PKR",
  total_amount: "10.00",
} as SalesDocument;
const conversation = {
  id,
  company_id: company,
  title: "Show SO-032",
  archived: false,
  created_at: "2026-12-02T10:00:00.000Z",
  updated_at: "2026-12-02T10:00:00.000Z",
};

function testApp(options: { impersonating?: boolean; csrf?: string } = {}) {
  const session = {
    tenantId: "tenant-a",
    userId: "user-a",
    activeCompanyId: company,
    ...(options.impersonating ? { impersonation: { targetUserId: "user-b", requestId: "request-1" } } : {}),
  };
  const sessions = {
    get: vi.fn(async () => session),
    authorizeMutation: vi.fn(async (_token: string, csrf: string) =>
      csrf === (options.csrf ?? "csrf-ok") ? { status: "ok", session } : { status: "invalid_csrf" },
    ),
  } as unknown as TenantSessionApiService;
  const authentication = {
    loadAuthenticatedAccount: vi.fn(async (tenantId: string, userId: string) => ({
      tenantId,
      userId,
      permissions: ["sales.document.read"],
    })),
  } as unknown as TenantAuthApiService;
  const list = vi.fn<SalesRepository["list"]>().mockResolvedValue({ items: [order], total: 1 });
  const repository = {
    list: vi.fn(async () => [conversation]),
    get: vi.fn(async () => ({ conversation, messages: [] })),
    create: vi.fn(async () => conversation),
    update: vi.fn(async () => conversation),
    remove: vi.fn(async () => true),
    context: vi.fn(async () => ({})),
    append: vi.fn(async (_owner, _id, question: string, answer) => ({
      conversation,
      messages: [
        { role: "user", sequence: 1, question, created_at: conversation.created_at },
        { role: "assistant", sequence: 2, answer, created_at: conversation.created_at },
      ],
    })),
  };
  const take = vi.fn<AssistantRateLimiter["take"]>().mockResolvedValue(null);
  const app = createApp({
    config: { allowedOrigins: new Set(["https://nexora.example"]) },
    logger: createLogger(new PassThrough()),
    metrics: createMetrics(),
    readiness: {},
    authService: authentication,
    sessionService: sessions,
    salesRepository: { list } as unknown as SalesRepository,
    assistantConversations: repository as unknown as SourceAssistantConversationRepository,
    assistantRateLimiter: { take },
  });
  const csrf = (call: request.Test) => call.set("cookie", cookie).set("x-csrf-token", "csrf-ok");
  return { app, repository, list, take, csrf };
}

const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };

describe("Nexora assistant conversations API", () => {
  it("lists, opens, renames and deletes the signed-in user's conversations in the session's company", async () => {
    const { app, repository, csrf } = testApp();
    const listed = await request(app)
      .get(`/api/v1/assistant/conversations?company_id=${company}`)
      .set("cookie", cookie);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ items: [conversation] });
    expect(listed.headers["cache-control"]).toBe("no-store");
    expect(repository.list).toHaveBeenCalledWith(owner, false);
    await request(app)
      .get(`/api/v1/assistant/conversations/${id}?company_id=${company}`)
      .set("cookie", cookie)
      .expect(200);
    expect(repository.get).toHaveBeenCalledWith(owner, id);
    await csrf(request(app).patch(`/api/v1/assistant/conversations/${id}?company_id=${company}`))
      .send({ title: "Renamed" })
      .expect(200);
    expect(repository.update).toHaveBeenCalledWith(owner, id, { title: "Renamed" });
    await csrf(request(app).delete(`/api/v1/assistant/conversations/${id}?company_id=${company}`)).expect(204);
    repository.remove.mockResolvedValueOnce(false);
    await csrf(request(app).delete(`/api/v1/assistant/conversations/${id}?company_id=${company}`)).expect(404);
    repository.get.mockResolvedValueOnce(undefined as never);
    await request(app)
      .get(`/api/v1/assistant/conversations/${id}?company_id=${company}`)
      .set("cookie", cookie)
      .expect(404);
  });

  it("refuses another company, missing CSRF tokens and writes while impersonating", async () => {
    const { app, repository } = testApp();
    await request(app).get(`/api/v1/assistant/conversations?company_id=company-b`).set("cookie", cookie).expect(403);
    await request(app)
      .post("/api/v1/assistant/conversations")
      .set("cookie", cookie)
      .set("x-csrf-token", "forged")
      .send({ company_id: company })
      .expect(403);
    expect(repository.create).not.toHaveBeenCalled();

    const impersonated = testApp({ impersonating: true });
    await request(impersonated.app)
      .post("/api/v1/assistant/conversations")
      .set("cookie", cookie)
      .set("x-csrf-token", "csrf-ok")
      .send({ company_id: company })
      .expect(403);
    // Reading is allowed, as the impersonated user.
    await request(impersonated.app)
      .get(`/api/v1/assistant/conversations?company_id=${company}`)
      .set("cookie", cookie)
      .expect(200);
    expect(impersonated.repository.list).toHaveBeenCalledWith({ ...owner, userId: "user-b" }, false);
  });

  it("answers with the stored follow-up context, never the client's, and stores the turn", async () => {
    const { app, repository, list, take, csrf } = testApp();
    repository.context.mockResolvedValueOnce({
      prior_questions: ["Show SO-032"],
      prior_record: { source: "sales-order", record_id: "order-1" },
    } as never);
    const turn = await csrf(
      request(app).post(`/api/v1/assistant/conversations/${id}/messages?company_id=${company}`),
    ).send({
      question: "And its status?",
    });
    expect(turn.status).toBe(201);
    expect(turn.body.messages[1]).toMatchObject({
      role: "assistant",
      answer: { status: "answered", evidence: [{ record_id: "order-1", detail: "Status: Approved" }] },
    });
    expect(repository.append).toHaveBeenCalledWith(
      owner,
      id,
      "And its status?",
      expect.objectContaining({ status: "answered" }),
    );
    expect(take).toHaveBeenCalledWith("tenant-a", "user-a");
    expect(list).toHaveBeenCalled();
    // A client cannot supply its own context: unknown fields are refused.
    await csrf(request(app).post(`/api/v1/assistant/conversations/${id}/messages?company_id=${company}`))
      .send({ question: "And its status?", prior_record: { source: "sales-order", record_id: "someone-elses" } })
      .expect(400);
    // Without stored context the follow-up has nothing to refer to.
    const lone = await csrf(
      request(app).post(`/api/v1/assistant/conversations/${id}/messages?company_id=${company}`),
    ).send({
      question: "And its status?",
    });
    expect(lone.body.messages[1].answer.status).toBe("not_understood");
  });

  it("does not answer for a conversation that is not the user's, and counts questions against the limit", async () => {
    const { app, repository, take, csrf } = testApp();
    repository.context.mockResolvedValueOnce(undefined as never);
    await csrf(request(app).post(`/api/v1/assistant/conversations/${id}/messages?company_id=${company}`))
      .send({ question: "Show SO-032" })
      .expect(404);
    expect(take).not.toHaveBeenCalled();
    take.mockResolvedValueOnce(30);
    const limited = await csrf(
      request(app).post(`/api/v1/assistant/conversations/${id}/messages?company_id=${company}`),
    ).send({
      question: "Show SO-032",
    });
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("30");
    expect(repository.append).not.toHaveBeenCalled();
  });

  it("keeps the stateless question route", async () => {
    const { app } = testApp();
    const answer = await request(app)
      .post("/api/v1/assistant/questions")
      .set("cookie", cookie)
      .send({ company_id: company, question: "Show SO-999" });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ status: "unavailable", message: assistantUnavailableMessage });
  });
});
