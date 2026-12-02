import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";
import type { TenantAuthApiService, TenantSessionApiService } from "../../server/api/src/modules/auth/tenant-router.js";
import type { SourceAssistantConversationRepository } from "../../server/api/src/modules/assistant/conversations.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  definitionForActionType,
  matchActionRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import type {
  ActionChange,
  PendingAction,
  SourceAssistantActionRepository,
} from "../../server/api/src/modules/assistant/actions/store.js";
import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";

const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const manager = (permissions = ["finance.subledger.manage", "finance.subledger.read"]): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", permissions },
  }) as unknown as BankingActorContext;

/** The pending-action table in memory, with the same version and state rules. */
class MemoryActions implements Pick<
  SourceAssistantActionRepository,
  "open" | "get" | "create" | "update" | "claim" | "attachMessage"
> {
  rows = new Map<string, PendingAction>();
  async open(_owner: unknown, conversation: string) {
    return [...this.rows.values()].find(
      (row) =>
        row.conversationId === conversation && ["collecting", "awaiting_confirmation", "executing"].includes(row.state),
    );
  }
  async get(_owner: unknown, id: string) {
    return this.rows.get(id);
  }
  async create(_owner: unknown, conversation: string, input: Parameters<SourceAssistantActionRepository["create"]>[2]) {
    const row: PendingAction = {
      id: randomUUID(),
      conversationId: conversation,
      action: input.action,
      state: input.state,
      values: input.values,
      ...(input.target ? { target: input.target } : {}),
      asking: input.asking,
      result: null,
      messageSequence: null,
      version: 1,
      expiresAt: "",
      updatedAt: "",
    };
    this.rows.set(row.id, row);
    return row;
  }
  async update(_owner: unknown, current: PendingAction, change: ActionChange) {
    const row = this.rows.get(current.id);
    if (!row || row.version !== current.version) return undefined;
    const next = {
      ...row,
      state: change.state ?? row.state,
      values: change.values ?? row.values,
      asking: change.asking === undefined ? row.asking : change.asking,
      result: change.result === undefined ? row.result : change.result,
      version: row.version + 1,
    };
    this.rows.set(row.id, next);
    return next;
  }
  async claim(_owner: unknown, id: string, version: number) {
    const row = this.rows.get(id);
    if (!row || row.version !== version || row.state !== "awaiting_confirmation") return undefined;
    const next = { ...row, state: "executing" as const, version: row.version + 1 };
    this.rows.set(id, next);
    return next;
  }
  attachMessage = vi.fn(async (_owner: unknown, id: string, sequence: number) => {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, messageSequence: sequence });
    return undefined as never;
  });
}

const existing = {
  id: "customer-7",
  code: "CUS-007",
  name: "Karachi Mills",
  tax_id: "NTN-1",
  email: "old@mills.example",
  phone: "021 111",
  address: "Port Road",
  status: "active" as const,
  default_currency: "USD",
  version: 3,
  profile: {
    contact_name: "Imran",
    bank_accounts: [
      { id: "b1", bank_name: "Test", account_title: "Mills", account_number: "000123", is_default: true },
    ],
  },
};

function customerSources(options: { savedName?: string } = {}) {
  const saved = { id: "customer-new", code: "CUS-012" };
  const customers = {
    customerMasters: vi.fn(async (_context: unknown, _query: unknown, exact?: string) => ({
      items: exact === undefined || exact === "cus-007" || exact === "karachi mills" ? [existing] : [],
      total: 1,
      currencies: [{ code: "USD" }, { code: "PKR" }],
      base_currency: "PKR",
    })),
    customerMaster: vi.fn(async () => existing),
    createCustomerMaster: vi.fn(async () => ({ id: saved.id })),
    updateCustomerMaster: vi.fn(async () => ({ id: existing.id })),
    customerMasterSummary: vi.fn(async (_context: unknown, _company: string, id: string) =>
      id === saved.id
        ? {
            id,
            code: saved.code,
            name: options.savedName ?? "Lahore Traders",
            status: "active",
            default_currency: "PKR",
          }
        : { ...existing, name: options.savedName ?? existing.name },
    ),
  };
  return { customers, sources: { customers } as unknown as ActionSources };
}

function runtimeWith(sources: ActionSources, context = manager()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = { action: { sources, context, company }, owner, conversationId, store };
  const reply = async (text: string) => {
    const pending = (await store.open(owner, conversationId))!;
    return continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  };
  return { store, runtime, reply };
}

const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(JSON.stringify(answer));
  return answer.action;
};

describe("assistant action requests", () => {
  it("recognises plain create and change requests, and nothing else", () => {
    expect(matchActionRequest("Create a new customer called Lahore Traders")).toMatchObject({
      definition: { id: "customer.create" },
      request: { fields: { name: "Lahore Traders" } },
    });
    expect(matchActionRequest("please add a vendor")).toMatchObject({
      definition: { id: "supplier.create" },
      request: {},
    });
    expect(matchActionRequest('Edit product "PRD-004"')).toMatchObject({
      definition: { id: "product.update" },
      request: { identifier: "PRD-004" },
    });
    expect(matchActionRequest("How do I create a customer?")).toBeUndefined();
    expect(matchActionRequest("Show customer CUS-001")).toBeUndefined();
    expect(definitionForActionType("create customer")?.id).toBe("customer.create");
    expect(definitionForActionType("update supplier")?.id).toBe("supplier.update");
    expect(definitionForActionType("create sales invoice")).toBeUndefined();
  });

  it("starts an action from Gemini's reading only when the request type is supported", async () => {
    const start = vi.fn(async () => ({ status: "help", message: "started", links: [] }) as AssistantAnswer);
    const understand = vi.fn(async () => ({ language: "en", scope: "action", action_type: "create product" }));
    await answerAssistantQuestion({ actions: { start }, ai: { understand } } as never, manager(), {
      company_id: company,
      question: "I need to set up a new item for the shop",
    });
    expect(start).toHaveBeenCalledWith("I need to set up a new item for the shop", "product.create");
  });
});

describe("assistant actions", () => {
  it("refuses before asking anything when the user lacks permission", async () => {
    const { sources } = customerSources();
    const { store, runtime } = runtimeWith(sources, manager(["finance.subledger.read"]));
    const refused = await startAction(runtime, actionDefinition("customer.create")!, {});
    expect(refused).toEqual({
      status: "help",
      message:
        "You don't have permission to create customers in this company, so I can't do this for you. Ask an administrator for access.",
      links: [],
    });
    expect(store.rows.size).toBe(0);
  });

  it("asks for each detail, validates it, and saves only on confirmation", async () => {
    const { customers, sources } = customerSources();
    const { runtime, reply, store } = runtimeWith(sources);
    const definition = actionDefinition("customer.create")!;
    expect(
      action(await startAction(runtime, definition, { fields: { name: "Lahore Traders", email: "bad" } })).prompt,
    ).toBe("Who is the contact person at this customer?");
    await reply("Ali");
    await reply("skip");
    expect(action(await reply("still-bad")).prompt).toBe(
      "Enter a valid email address, such as accounts@example.com. What is their email address?",
    );
    await reply("ali@traders.example");
    await reply("none");
    await reply("n/a");
    const currency = action(await reply("rupees"));
    expect(currency.prompt).toMatch(/^Choose one of: PKR, USD\. /);
    // The base currency is offered first.
    expect(currency.choices).toEqual([
      { label: "PKR", value: "PKR" },
      { label: "USD", value: "USD" },
    ]);
    await reply("pkr");
    const review = action(await reply("Active"));
    expect(review.state).toBe("awaiting_confirmation");
    expect(customers.createCustomerMaster).not.toHaveBeenCalled();

    // Asking to change a detail goes back to that question.
    expect(action(await reply("change the phone")).prompt).toBe("What is their phone number?");
    const again = action(await reply("0300 1234567"));
    expect(again.summary).toContainEqual({ field: "Phone", value: "0300 1234567" });

    const done = action(await reply("Confirm"));
    expect(done).toMatchObject({
      state: "completed",
      message: "Created customer CUS-012 Lahore Traders.",
      result: { label: "CUS-012" },
    });
    expect(customers.createCustomerMaster).toHaveBeenCalledTimes(1);
    const [, input, key] = customers.createCustomerMaster.mock.calls[0] as unknown as [
      unknown,
      Record<string, unknown>,
      string,
    ];
    expect(input).toMatchObject({
      company_id: company,
      name: "Lahore Traders",
      email: "ali@traders.example",
      phone: "0300 1234567",
      address: "",
      tax_id: "",
      status: "active",
      default_currency: "PKR",
      profile: { contact_name: "Ali" },
    });
    expect(key).toBe(`assistant-action-${done.id}`);
    // A second confirmation at the old version saves nothing.
    expect((await confirmAction(runtime, definition, done.id, again.version)).state).toBe("completed");
    expect(customers.createCustomerMaster).toHaveBeenCalledTimes(1);
    expect(await store.open(owner, conversationId)).toBeUndefined();
  });

  it("reports failure when the saved record does not read back as entered", async () => {
    const { sources } = customerSources({ savedName: "Someone Else" });
    const { runtime } = runtimeWith(sources);
    const definition = actionDefinition("customer.create")!;
    const ready = action(
      await startAction(runtime, definition, {
        fields: {
          name: "Lahore Traders",
          contact_name: "Ali",
          phone: "1",
          email: "a@b.example",
          address: "x",
          tax_id: "t",
          default_currency: "PKR",
          status: "active",
        },
      }),
    );
    expect(ready.state).toBe("awaiting_confirmation");
    expect(await confirmAction(runtime, definition, ready.id, ready.version)).toMatchObject({
      state: "failed",
      message: "The customer was sent to Nexora but could not be read back as entered. Check it before trying again.",
    });
  });

  it("reports the module's reason when saving is refused", async () => {
    const { customers, sources } = customerSources();
    customers.createCustomerMaster.mockRejectedValueOnce(
      Object.assign(new Error("A customer with this name already exists."), { status: 409 }),
    );
    const { runtime } = runtimeWith(sources);
    const definition = actionDefinition("customer.create")!;
    const ready = action(
      await startAction(runtime, definition, {
        fields: {
          name: "Lahore Traders",
          contact_name: "-",
          phone: "-",
          email: "a@b.example",
          address: "-",
          tax_id: "-",
          default_currency: "PKR",
          status: "Active",
        },
      }),
    );
    expect(await confirmAction(runtime, definition, ready.id, ready.version)).toMatchObject({
      state: "failed",
      message: "Nexora did not save the customer: A customer with this name already exists.",
    });
  });

  it("shows a before → after change and sends the full record with its version", async () => {
    const { customers, sources } = customerSources();
    const { runtime, reply } = runtimeWith(sources);
    const started = action(
      await startAction(runtime, actionDefinition("customer.update")!, {
        identifier: "CUS-007",
        fields: { email: "new@mills.example" },
      }),
    );
    expect(started).toMatchObject({
      label: "Change customer: CUS-007 Karachi Mills",
      state: "awaiting_confirmation",
      summary: [{ field: "Email", before: "old@mills.example", value: "new@mills.example" }],
    });
    expect(action(await reply("yes"))).toMatchObject({
      state: "completed",
      message: "Updated customer CUS-007 Karachi Mills.",
    });
    expect(customers.updateCustomerMaster).toHaveBeenCalledWith(
      expect.anything(),
      "customer-7",
      {
        company_id: company,
        name: "Karachi Mills",
        tax_id: "NTN-1",
        email: "new@mills.example",
        phone: "021 111",
        address: "Port Road",
        status: "active",
        profile: expect.objectContaining({
          contact_name: "Imran",
          bank_accounts: [expect.objectContaining(existing.profile.bank_accounts[0])],
        }),
        expected_version: 3,
      },
      expect.stringMatching(/^assistant-action-/),
    );
  });

  it("asks which customer to change, and refuses one it cannot find exactly", async () => {
    const { sources } = customerSources();
    const { runtime } = runtimeWith(sources);
    const definition = actionDefinition("customer.update")!;
    expect(await startAction(runtime, definition, {})).toMatchObject({
      status: "help",
      message: expect.stringMatching(/^Tell me which customer to change/),
    });
    expect(await startAction(runtime, definition, { identifier: "Karachi" })).toMatchObject({
      status: "help",
      message: 'I couldn\'t find exactly one customer with the code or name "Karachi". Check it and try again.',
    });
    const choosing = action(await startAction(runtime, definition, { identifier: "karachi mills" }));
    expect(choosing).toMatchObject({
      state: "collecting",
      prompt: "What would you like to change about Karachi Mills?",
    });
    expect(choosing.skippable).toBeUndefined();
  });
});

describe("assistant action routes", () => {
  function testApp(options: { impersonating?: boolean; permissions?: string[] } = {}) {
    const session = {
      tenantId: "tenant-a",
      userId: "user-a",
      activeCompanyId: company,
      ...(options.impersonating ? { impersonation: { targetUserId: "user-b", requestId: "request-1" } } : {}),
    };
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
        permissions: options.permissions ?? ["finance.subledger.manage", "finance.subledger.read"],
      })),
    } as unknown as TenantAuthApiService;
    const conversation = {
      id: conversationId,
      company_id: company,
      title: null,
      archived: false,
      created_at: "2026-12-02T10:00:00.000Z",
      updated_at: "2026-12-02T10:00:00.000Z",
    };
    const conversations = {
      context: vi.fn(async () => ({})),
      append: vi.fn(async (_owner, _id, question: string, answer) => ({
        conversation,
        messages: [
          { role: "user", sequence: 5, question, created_at: conversation.created_at },
          { role: "assistant", sequence: 6, answer, created_at: conversation.created_at },
        ],
      })),
      replaceAnswer: vi.fn(async () => true),
    };
    const store = new MemoryActions();
    const { customers } = customerSources();
    const app = createApp({
      config: { allowedOrigins: new Set(["https://nexora.example"]) },
      logger: createLogger(new PassThrough()),
      metrics: createMetrics(),
      readiness: {},
      authService: authentication,
      sessionService: sessions,
      subledgerRepository: customers as never,
      assistantConversations: conversations as unknown as SourceAssistantConversationRepository,
      assistantActions: store as unknown as SourceAssistantActionRepository,
    });
    const send = (path: string, body: unknown, csrf = "csrf-ok") =>
      request(app)
        .post(`/api/v1/assistant${path}`)
        .set("cookie", "nexora_session=x")
        .set("x-csrf-token", csrf)
        .send(body);
    return { app, store, conversations, customers, send };
  }

  it("starts an action from a message, then confirms it once and updates the stored answer", async () => {
    const { store, conversations, customers, send } = testApp();
    const asked = await send(`/conversations/${conversationId}/messages?company_id=${company}`, {
      question: "Create a customer called Lahore Traders",
    });
    expect(asked.status).toBe(201);
    const started = asked.body.messages[1].answer.action;
    expect(started).toMatchObject({ state: "collecting", prompt: "Who is the contact person at this customer?" });
    expect(store.attachMessage).toHaveBeenCalledWith(owner, started.id, 6);
    for (const answer of ["Ali", "skip", "skip", "skip", "skip", "PKR", "Active"])
      await send(`/conversations/${conversationId}/messages?company_id=${company}`, { question: answer }).expect(201);
    const pending = (await store.open(owner, conversationId))!;
    expect(pending.state).toBe("awaiting_confirmation");

    await send(`/actions/${pending.id}/confirm?company_id=${company}`, { version: pending.version }, "wrong").expect(
      403,
    );
    const confirmed = await send(`/actions/${pending.id}/confirm?company_id=${company}`, { version: pending.version });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ state: "completed", result: { label: "CUS-012" } });
    const repeated = await send(`/actions/${pending.id}/confirm?company_id=${company}`, { version: pending.version });
    expect(repeated.body.state).toBe("completed");
    expect(customers.createCustomerMaster).toHaveBeenCalledTimes(1);
    expect(conversations.replaceAnswer).toHaveBeenCalledWith(owner, conversationId, 6, {
      status: "action",
      action: confirmed.body,
    });
  });

  it("refuses unknown actions, impersonated decisions and users without permission", async () => {
    const { send } = testApp();
    await send(`/actions/${randomUUID()}/cancel?company_id=${company}`, { version: 1 }).expect(404);
    await send(`/actions/not-an-id/cancel?company_id=${company}`, { version: 1 }).expect(400);
    await testApp({ impersonating: true })
      .send(`/actions/${randomUUID()}/confirm?company_id=${company}`, { version: 1 })
      .expect(403);
    const reader = testApp({ permissions: ["finance.subledger.read"] });
    const refused = await reader.send(`/conversations/${conversationId}/messages?company_id=${company}`, {
      question: "Create a new customer",
    });
    expect(refused.body.messages[1].answer).toMatchObject({
      status: "help",
      message: expect.stringContaining("don't have permission"),
    });
    expect(reader.store.rows.size).toBe(0);
  });
});
