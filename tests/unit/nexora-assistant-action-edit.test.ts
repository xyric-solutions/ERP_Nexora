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
  editAction,
  editForm,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import type { SourceAssistantActionRepository } from "../../server/api/src/modules/assistant/actions/store.js";
import { MemoryActions } from "./assistant-action-memory.js";

const company = "company-a";
const owner = { tenantId: "tenant-a", companyId: company, userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e6f";
const actor = (permissions: string[]): BankingActorContext =>
  ({ tenantId: "tenant-a", actor: { tenantId: "tenant-a", userId: "user-a", permissions } }) as never;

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
  profile: { contact_name: "Imran", bank_accounts: [] },
};

function customerSources() {
  const customers = {
    customerMasters: vi.fn(async (_context: unknown, _query: unknown, exact?: string) => ({
      items: exact === undefined || exact === "cus-007" ? [existing] : [],
      total: 1,
      currencies: [{ code: "USD" }, { code: "PKR" }],
      base_currency: "PKR",
    })),
    customerMaster: vi.fn(async () => existing),
    createCustomerMaster: vi.fn(async () => ({ id: "customer-new" })),
    updateCustomerMaster: vi.fn(async () => ({ id: existing.id })),
    customerMasterSummary: vi.fn(async (_context: unknown, _company: string, id: string) =>
      id === "customer-new"
        ? { id, code: "CUS-012", name: "Lahore Traders", status: "active", default_currency: "PKR" }
        : existing,
    ),
  };
  return { customers, sources: { customers } as unknown as ActionSources };
}

const units = [
  { id: "loc-1", parent_id: null, type: "division", code: "LCN-001", name: "Head Office", status: "active" },
  { id: "loc-2", parent_id: null, type: "division", code: "LCN-002", name: "Karachi", status: "active" },
  { id: "prj-1", parent_id: "loc-1", type: "branch", code: "PRJ-001", name: "Lahore Branch", status: "active" },
  { id: "prj-2", parent_id: "loc-2", type: "branch", code: "PRJ-002", name: "Port Branch", status: "active" },
];
const peopleSources = () =>
  ({
    people: {
      listOrganizationUnits: vi.fn(async () => ({ items: units })),
      createEmployeeDraft: vi.fn(),
      getEmployeeDraft: vi.fn(),
    },
  }) as unknown as ActionSources;

function runtimeWith(sources: ActionSources, permissions: string[]) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources, context: actor(permissions), company, today: async () => "2026-12-03" },
    owner,
    conversationId,
    store,
  };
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
const customerFields = {
  name: "Lahore Traders",
  contact_name: "Ali",
  phone: "0300 1",
  email: "ali@traders.example",
  address: "Mall Road",
  tax_id: "NTN-9",
  default_currency: "PKR",
  status: "Active",
};
const customerManager = ["finance.subledger.manage", "finance.subledger.read"];
const hrManager = ["hr.employee.create", "hr.employee.read"];

describe("editing an assistant request by hand", () => {
  it("shows each detail as it can be typed back, then edits the same draft chat changes", async () => {
    const { customers, sources } = customerSources();
    const { runtime, reply } = runtimeWith(sources, customerManager);
    const definition = actionDefinition("customer.create")!;
    await startAction(runtime, definition, { fields: customerFields });
    // The optional profile questions (S6) are skipped together.
    const ready = action(await reply("Skip the rest"));
    expect(ready.state).toBe("awaiting_confirmation");

    const form = await editForm(runtime, definition, ready.id);
    if ("problem" in form) throw new Error(form.problem);
    expect(form.version).toBe(ready.version);
    expect(form.fields.map((field) => [field.key, field.text]).slice(0, 8)).toEqual([
      ["name", "Lahore Traders"],
      ["contact_name", "Ali"],
      ["phone", "0300 1"],
      ["email", "ali@traders.example"],
      ["address", "Mall Road"],
      ["tax_id", "NTN-9"],
      ["default_currency", "PKR"],
      ["status", "Active"],
    ]);
    // The profile follows, at the screen's defaults; delivery address and bank account lines only when asked for.
    expect(form.fields.map((field) => field.key)).toContain("credit_days");
    expect(form.fields.map((field) => field.key)).not.toContain("delivery_street");
    expect(form.fields.find((field) => field.key === "status")).toMatchObject({
      input: "choice",
      required: true,
      options: ["Active", "Inactive"],
    });
    expect(form.fields.find((field) => field.key === "status")!.open).toBeUndefined();

    // One rejected detail rejects the whole edit: nothing changes.
    const rejected = await editAction(runtime, definition, ready.id, ready.version, {
      phone: "0300 2",
      email: "not-an-email",
      name: "  ",
    });
    expect(rejected.errors).toEqual([
      { field: "name", message: "Name is needed." },
      { field: "email", message: "Enter a valid email address, such as accounts@example.com." },
    ]);
    expect(rejected.action.version).toBe(ready.version);
    expect(rejected.action.summary).toContainEqual({ field: "Phone", value: "0300 1" });

    const edited = await editAction(runtime, definition, ready.id, ready.version, {
      phone: "0300 2",
      // Unchanged text is not an edit.
      email: "ali@traders.example",
      status: "inactive",
    });
    expect(edited.errors).toEqual([]);
    expect(edited.action).toMatchObject({ state: "awaiting_confirmation", version: ready.version + 1 });
    expect(edited.action.summary).toContainEqual({ field: "Phone", value: "0300 2" });
    expect(edited.action.summary).toContainEqual({ field: "Status", value: "Inactive" });

    // The page that still shows the old version is told, and nothing changes.
    const stale = await editAction(runtime, definition, ready.id, ready.version, { phone: "0300 3" });
    expect(stale.errors).toEqual([
      { message: "These details were changed meanwhile, in the chat or another tab. Check them and edit again." },
    ]);
    expect(stale.action.version).toBe(edited.action.version);

    // Chat continues the same draft, with the hand edits in it.
    expect(action(await reply("change the address")).prompt).toBe("What is their address?");
    const chatted = action(await reply("Ferozepur Road"));
    expect(chatted.summary).toContainEqual({ field: "Address", value: "Ferozepur Road" });
    expect(chatted.summary).toContainEqual({ field: "Phone", value: "0300 2" });

    const done = await confirmAction(runtime, definition, chatted.id, chatted.version);
    expect(done.state).toBe("completed");
    expect(customers.createCustomerMaster).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ phone: "0300 2", address: "Ferozepur Road", status: "inactive" }),
      `assistant-action-${chatted.id}`,
    );
    // Once saved it can no longer be edited.
    expect(await editForm(runtime, definition, chatted.id)).toEqual({
      problem: "This request can no longer be edited.",
    });
  });

  it("checks a later detail again against an edited one, and drops details that no longer apply", async () => {
    const { runtime } = runtimeWith(peopleSources(), hrManager);
    const definition = actionDefinition("employee.create")!;
    let ready = action(
      await startAction(runtime, definition, {
        fields: {
          first_name: "Shoaib",
          middle_name: "Ali",
          last_name: "Pervaiz",
          preferred_name: "Shoaib",
          joined_on: "3 Dec 2026",
          work_email: "shoaib@nexora.example",
          phone: "+92 324141254",
          location_id: "LCN-001",
          project_id: "PRJ-001",
        },
      }),
    );
    // Report of 2026-12-11 (R5): the salary is asked too; nobody without pay access can record one.
    expect(ready.prompt).toContain("What monthly salary is proposed?");
    const asked0 = (await runtime.store.open(owner, conversationId))!;
    ready = action(await continueAction(runtime, definition, asked0, "skip"));
    expect(ready.state).toBe("awaiting_confirmation");
    const form = await editForm(runtime, definition, ready.id);
    if ("problem" in form) throw new Error(form.problem);
    expect(form.fields.find((field) => field.key === "joined_on")).toMatchObject({
      input: "date",
      text: "2026-12-03",
    });
    expect(form.fields.find((field) => field.key === "joined_on")!.options).toBeUndefined();
    expect(form.fields.find((field) => field.key === "location_id")).toMatchObject({
      input: "record",
      text: "LCN-001 · Head Office",
      open: true,
      options: ["LCN-001 · Head Office", "LCN-002 · Karachi"],
    });

    // The project is not under the new location.
    const moved = await editAction(runtime, definition, ready.id, ready.version, { location_id: "LCN-002" });
    expect(moved.errors).toEqual([
      { field: "project_id", message: 'I couldn\'t find a project matching "PRJ-001 · Lahore Branch".' },
    ]);
    expect(moved.action.version).toBe(ready.version);

    const both = await editAction(runtime, definition, ready.id, ready.version, {
      location_id: "LCN-002 · Karachi",
      project_id: "PRJ-002",
      joined_on: "2026-12-10",
    });
    expect(both.errors).toEqual([]);
    expect(both.action.summary).toEqual(
      expect.arrayContaining([
        { field: "Joining date", value: "10 Dec 2026" },
        { field: "Location", value: "LCN-002 · Karachi" },
        { field: "Project", value: "PRJ-002 · Port Branch" },
      ]),
    );

    // Without a location there is no project to keep.
    const cleared = await editAction(runtime, definition, ready.id, both.action.version, { location_id: "" });
    expect(cleared.errors).toEqual([]);
    expect(cleared.action.state).toBe("awaiting_confirmation");
    expect(cleared.action.summary?.map((row) => row.field)).not.toContain("Project");
    expect(cleared.action.summary).toContainEqual({ field: "Location", value: "—" });

    // A location again makes the project a question, asked in the chat.
    const asked = await editAction(runtime, definition, ready.id, cleared.action.version, { location_id: "LCN-001" });
    expect(asked.action).toMatchObject({
      state: "collecting",
      prompt: "Which project under that location? Skip to set it later.",
    });
    expect(await editForm(runtime, definition, ready.id)).toEqual({
      problem: "Answer the question in the chat first; the details can be edited once they are all in.",
    });
  });

  it("edits a change to a record against the record's own values", async () => {
    const { sources } = customerSources();
    const { runtime } = runtimeWith(sources, customerManager);
    const definition = actionDefinition("customer.update")!;
    const started = action(
      await startAction(runtime, definition, { identifier: "CUS-007", fields: { email: "new@mills.example" } }),
    );
    const form = await editForm(runtime, definition, started.id);
    if ("problem" in form) throw new Error(form.problem);
    expect(form.fields.find((field) => field.key === "email")!.text).toBe("new@mills.example");
    expect(form.fields.find((field) => field.key === "phone")!.text).toBe("021 111");

    const edited = await editAction(runtime, definition, started.id, started.version, { phone: "021 222" });
    expect(edited.action.summary).toEqual([
      { field: "Phone", before: "021 111", value: "021 222" },
      { field: "Email", before: "old@mills.example", value: "new@mills.example" },
    ]);
    // Typing the record's own value again is no change at all.
    const back = await editAction(runtime, definition, started.id, edited.action.version, {
      email: "old@mills.example",
      phone: "021 111",
    });
    expect(back.action).toMatchObject({
      state: "collecting",
      prompt: "What would you like to change about Karachi Mills? Choose one below or name another detail.",
    });
  });

  it("edits a line's details and refuses a detail it does not have", async () => {
    const purchases = {
      options: vi.fn(async () => ({ currencies: [{ code: "PKR" }, { code: "USD" }] })),
      products: vi.fn(async () => ({
        items: [{ id: "item-1", code: "PRD-001", name: "Steel Rod", uom: "Kg" }],
      })),
      suppliers: vi.fn(async () => ({ items: [], next_cursor: null })),
    };
    const { runtime, store } = runtimeWith({ purchases } as unknown as ActionSources, [
      "procurement.document.create",
      "procurement.document.read",
    ]);
    const definition = actionDefinition("purchase-request.create")!;
    const pending = await store.create(owner, conversationId, {
      action: definition.id,
      state: "awaiting_confirmation",
      asking: null,
      values: {
        document_date: { value: "2026-12-03", display: "3 Dec 2026" },
        currency: { value: "PKR", display: "PKR" },
        due_date: null,
        reference: null,
        supplier_id: null,
        "lines.n": { value: "1", display: "1" },
        "lines.more": { value: "done", display: "done" },
        "lines.0.product": {
          value: "item-1",
          display: "PRD-001 · Steel Rod",
          meta: { name: "Steel Rod", uom: "Kg" },
        },
        "lines.0.quantity": { value: "5", display: "5" },
        "lines.0.price": { value: "100", display: "100" },
        "lines.0.discount": null,
        "lines.0.tax": null,
        "lines.0.nominal": null,
        discount_amount: null,
        charge_type: null,
        dimensions: null,
        budget_period: null,
        notes: null,
      },
    });
    const form = await editForm(runtime, definition, pending.id);
    if ("problem" in form) throw new Error(form.problem);
    expect(form.fields.filter((field) => field.group).map((field) => [field.key, field.group, field.text])).toEqual([
      ["lines.0.product", "Item 1", "PRD-001 · Steel Rod"],
      ["lines.0.quantity", "Item 1", "5"],
      ["lines.0.price", "Item 1", "100"],
      // P4: a line's discount, tax and expense account (left empty here).
      ["lines.0.discount", "Item 1", ""],
      ["lines.0.tax", "Item 1", ""],
      ["lines.0.nominal", "Item 1", ""],
    ]);

    const unknown = await editAction(runtime, definition, pending.id, pending.version, { supplier: "SUP-1" });
    expect(unknown.errors).toEqual([{ field: "supplier", message: "This detail can't be edited here." }]);

    const edited = await editAction(runtime, definition, pending.id, pending.version, {
      "lines.0.quantity": "12",
      "lines.0.price": "1,250.50",
    });
    expect(edited.errors).toEqual([]);
    expect(edited.action.summary).toContainEqual({ field: "Item 1", value: "Steel Rod · 12 Kg × 1,250.50" });
    expect(edited.action.summary).toContainEqual({ field: "Estimated total", value: "PKR 15,006" });
  });

  it("refuses to edit without permission", async () => {
    const { sources } = customerSources();
    const { runtime, store } = runtimeWith(sources, ["finance.subledger.read"]);
    const definition = actionDefinition("customer.create")!;
    const pending = await store.create(owner, conversationId, {
      action: definition.id,
      state: "awaiting_confirmation",
      asking: null,
      values: { name: { value: "A", display: "A" } },
    });
    const refused = await editAction(runtime, definition, pending.id, pending.version, { name: "B" });
    expect(refused.errors[0]!.message).toContain("You don't have permission");
    expect(store.rows.get(pending.id)!.version).toBe(pending.version);
  });
});

describe("assistant action edit routes", () => {
  function testApp() {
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
        permissions: customerManager,
      })),
    } as unknown as TenantAuthApiService;
    const conversations = { replaceAnswer: vi.fn(async () => true) };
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
    return { app, store, conversations };
  }

  it("serves the form, applies an edit and updates the stored answer", async () => {
    const { app, store, conversations } = testApp();
    const pending = await store.create(owner, conversationId, {
      action: "customer.create",
      state: "awaiting_confirmation",
      asking: null,
      values: {
        ...Object.fromEntries(
          Object.entries(customerFields).map(([key, value]) => [
            key,
            { value: key === "status" ? "active" : value, display: value },
          ]),
        ),
        // The optional profile questions, skipped together ("Skip the rest").
        ...Object.fromEntries(
          actionDefinition("customer.create")!
            .fields.filter((field) => !field.required && !(field.key in customerFields))
            .map((field) => [field.key, null]),
        ),
      },
    });
    store.rows.set(pending.id, { ...pending, messageSequence: 6 });
    const path = (end: string) => `/api/v1/assistant/actions/${pending.id}/${end}?company_id=${company}`;

    const form = await request(app).get(path("form")).set("cookie", "nexora_session=x").expect(200);
    expect(form.body).toMatchObject({ id: pending.id, version: 1 });
    // The 8 details given and the 22 optional profile details (S6).
    expect(form.body.fields).toHaveLength(30);

    const send = (body: unknown, csrf = "csrf-ok") =>
      request(app).post(path("edit")).set("cookie", "nexora_session=x").set("x-csrf-token", csrf).send(body);
    await send({ version: 1, values: { phone: "1" } }, "wrong").expect(403);
    await send({ version: 1, values: { "Bad Key": "1" } }).expect(400);

    const rejected = await send({ version: 1, values: { email: "nope" } }).expect(200);
    expect(rejected.body.errors).toEqual([
      { field: "email", message: "Enter a valid email address, such as accounts@example.com." },
    ]);
    expect(conversations.replaceAnswer).not.toHaveBeenCalled();

    const edited = await send({ version: 1, values: { phone: "0300 9" } }).expect(200);
    expect(edited.body).toMatchObject({ errors: [], action: { version: 2, state: "awaiting_confirmation" } });
    expect(conversations.replaceAnswer).toHaveBeenCalledWith(owner, conversationId, 6, {
      status: "action",
      action: edited.body.action,
    });

    await store.update(owner, store.rows.get(pending.id)!, { state: "cancelled" });
    const closed = await request(app).get(path("form")).set("cookie", "nexora_session=x").expect(409);
    expect(closed.body.detail ?? closed.body.message ?? JSON.stringify(closed.body)).toContain(
      "This request can no longer be edited.",
    );
  });
});
