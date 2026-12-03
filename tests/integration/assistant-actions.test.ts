import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customerMasterQuerySchema, type AssistantAction, type AssistantAnswer } from "@nexora/contracts";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import { SourceSubledgerRepository } from "../../server/api/src/modules/finance/subledger/source-repository.js";
import { SupplierProfileCrypto } from "../../server/api/src/modules/procurement/supplier-profile-crypto.js";
import {
  SourceAssistantConversationRepository,
  type ConversationOwner,
} from "../../server/api/src/modules/assistant/conversations.js";
import { SourceAssistantActionRepository } from "../../server/api/src/modules/assistant/actions/store.js";
import { actionDefinition } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  cancelAction,
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { setupSubledgerFixture, subledgerActor } from "./subledger-fixture.js";

const actionOf = (answer: AssistantAnswer): AssistantAction => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};

describe("assistant actions on PostgreSQL", () => {
  let db: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let customers: SourceSubledgerRepository;
  let store: SourceAssistantActionRepository;
  let conversations: SourceAssistantConversationRepository;
  let company: string;
  const actor = subledgerActor();

  beforeAll(async () => {
    db = await createDisposableSourceDatabase(
      process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL ?? "postgresql://nexora@127.0.0.1:55433/nexora_source_test",
    );
    ({ company } = await setupSubledgerFixture(db.pool));
    customers = new SourceSubledgerRepository(
      db.pool,
      undefined,
      new SupplierProfileCrypto(randomBytes(32).toString("base64"), "test"),
    );
    store = new SourceAssistantActionRepository(db.pool);
    conversations = new SourceAssistantConversationRepository(db.pool);
  }, 120_000);
  afterAll(async () => db?.close());

  async function runtimeFor(context = actor): Promise<ActionRuntime & { owner: ConversationOwner }> {
    const owner = { tenantId: context.tenantId, companyId: company, userId: context.actor.userId };
    const conversation = await conversations.create(owner);
    return { action: { sources: { customers }, context, company }, owner, conversationId: conversation.id, store };
  }

  /** Answers the open action's questions in order, as the chat would. */
  async function answer(runtime: ActionRuntime, replies: readonly string[]) {
    let last: AssistantAnswer | undefined;
    for (const reply of replies) {
      const pending = await store.open(runtime.owner, runtime.conversationId);
      if (!pending) throw new Error(`No open action for "${reply}"`);
      last = await continueAction(runtime, actionDefinition(pending.action)!, pending, reply);
    }
    return actionOf(last!);
  }

  const customersNamed = async (name: string) =>
    (
      await customers.customerMasters(
        actor,
        customerMasterQuerySchema.parse({ company_id: company }),
        name.toLowerCase(),
      )
    ).items;

  it("creates a customer only after confirmation, once, and links the saved record", async () => {
    const runtime = await runtimeFor();
    const requested = matchActionRequest("Create a new customer called Ravi Textiles")!;
    const started = actionOf(await startAction(runtime, requested.definition, requested.request));
    expect(started).toMatchObject({
      state: "collecting",
      prompt: "Who is the contact person at this customer?",
      skippable: true,
    });

    const invalid = await answer(runtime, ["Ravi Kumar", "+92 300 0000000", "not-an-email"]);
    expect(invalid).toMatchObject({
      note: expect.stringMatching(/^Enter a valid email address/),
      prompt: "What is their email address?",
    });
    const currency = await answer(runtime, ["accounts@ravi.example", "Plot 4, Faisalabad", "skip"]);
    expect(currency.choices?.map((choice) => choice.label)).toContain("PKR");
    const summary = await answer(runtime, ["PKR", "Active"]);
    expect(summary.state).toBe("awaiting_confirmation");
    expect(summary.summary).toEqual([
      { field: "Name", value: "Ravi Textiles" },
      { field: "Contact person", value: "Ravi Kumar" },
      { field: "Phone", value: "+92 300 0000000" },
      { field: "Email", value: "accounts@ravi.example" },
      { field: "Address", value: "Plot 4, Faisalabad" },
      { field: "Tax number", value: "—" },
      { field: "Default currency", value: "PKR" },
      { field: "Status", value: "Active" },
    ]);
    // Nothing is saved before the user confirms.
    expect(await customersNamed("Ravi Textiles")).toEqual([]);

    const definition = actionDefinition("customer.create")!;
    const results = await Promise.all(
      [1, 2, 3].map(() => confirmAction(runtime, definition, summary.id, summary.version)),
    );
    const completed = results.filter((result) => result.state === "completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]!.result).toMatchObject({ source: "customer", label: expect.stringMatching(/^CUS-\d{3,}$/) });
    expect(completed[0]!.message).toBe(`Created customer ${completed[0]!.result!.label} Ravi Textiles.`);
    const saved = await customersNamed("Ravi Textiles");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: completed[0]!.result!.record_id, email: "accounts@ravi.example", tax_id: "" });
    expect(await customers.customerMaster(actor, company, saved[0]!.id)).toMatchObject({
      profile: { contact_name: "Ravi Kumar" },
    });
    // A stale confirm after completion saves nothing more.
    expect((await confirmAction(runtime, definition, summary.id, summary.version)).state).toBe("completed");
    expect(await customersNamed("Ravi Textiles")).toHaveLength(1);
    expect(await store.open(runtime.owner, runtime.conversationId)).toBeUndefined();
  });

  it("cancels without saving, by button or by message", async () => {
    const definition = actionDefinition("customer.create")!;
    const byButton = await runtimeFor();
    const started = actionOf(await startAction(byButton, definition, { fields: { name: "Cancelled Buyer" } }));
    const cancelled = await cancelAction(byButton, definition, started.id, started.version);
    expect(cancelled).toMatchObject({ state: "cancelled", message: "Cancelled. No customer was created." });
    // A cancelled action cannot then be confirmed.
    expect((await confirmAction(byButton, definition, started.id, cancelled.version)).state).toBe("cancelled");

    const byMessage = await runtimeFor();
    await startAction(byMessage, definition, { fields: { name: "Cancelled Buyer" } });
    expect((await answer(byMessage, ["Cancel"])).state).toBe("cancelled");
    expect(await customersNamed("Cancelled Buyer")).toEqual([]);
  });

  it("expires an unanswered action and keeps actions private to their owner", async () => {
    const definition = actionDefinition("customer.create")!;
    const runtime = await runtimeFor();
    const started = actionOf(await startAction(runtime, definition, { fields: { name: "Late Buyer" } }));
    const other = { ...runtime.owner, userId: "r06.checker" };
    expect(await store.get(other, started.id)).toBeUndefined();
    // Thirty minutes pass.
    const client = await db.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [runtime.owner.tenantId]);
      await client.query("update assistant_pending_action set expires_at=now()-interval '1 minute' where id=$1", [
        started.id,
      ]);
      await client.query("commit");
    } finally {
      client.release();
    }
    expect(await store.open(runtime.owner, runtime.conversationId)).toBeUndefined();
    expect(await store.get(runtime.owner, started.id)).toMatchObject({ state: "expired" });
  });

  it("refuses before asking anything when the user may not create customers", async () => {
    const reader = { ...actor, actor: { ...actor.actor, permissions: ["finance.subledger.read"] } };
    const runtime = await runtimeFor(reader);
    const refused = await startAction(runtime, actionDefinition("customer.create")!, {});
    expect(refused).toMatchObject({
      status: "help",
      message: expect.stringContaining("don't have permission to create customers"),
    });
    expect(await store.open(runtime.owner, runtime.conversationId)).toBeUndefined();
  });

  it("changes one detail of an existing customer and keeps the rest", async () => {
    const create = await runtimeFor();
    const started = actionOf(
      await startAction(create, actionDefinition("customer.create")!, {
        fields: {
          name: "Merge Check Ltd",
          contact_name: "Sana",
          phone: "0300 1111111",
          email: "old@merge.example",
          address: "1 Canal Road",
          tax_id: "NTN-77",
          default_currency: "USD",
          status: "Active",
        },
      }),
    );
    expect(started.state).toBe("awaiting_confirmation");
    const created = await confirmAction(create, actionDefinition("customer.create")!, started.id, started.version);
    const code = created.result!.label;

    const runtime = await runtimeFor();
    const requested = matchActionRequest(`Edit customer ${code}`)!;
    const choosing = actionOf(await startAction(runtime, requested.definition, requested.request));
    expect(choosing).toMatchObject({ state: "collecting", label: `Change customer: ${code} Merge Check Ltd` });
    expect(choosing.choices?.map((choice) => choice.label)).not.toContain("Default currency");
    const review = await answer(runtime, ["Email", "new@merge.example"]);
    expect(review).toMatchObject({
      state: "awaiting_confirmation",
      summary: [{ field: "Email", before: "old@merge.example", value: "new@merge.example" }],
    });
    const updated = await answer(runtime, ["yes"]);
    expect(updated).toMatchObject({ state: "completed", message: `Updated customer ${code} Merge Check Ltd.` });
    expect(await customers.customerMaster(actor, company, created.result!.record_id)).toMatchObject({
      name: "Merge Check Ltd",
      email: "new@merge.example",
      phone: "0300 1111111",
      address: "1 Canal Road",
      tax_id: "NTN-77",
      default_currency: "USD",
      status: "active",
      version: 2,
      profile: { contact_name: "Sana" },
    });
  });
});
