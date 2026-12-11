import { describe, expect, it, vi } from "vitest";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { suggestedUsername } from "../../server/api/src/modules/assistant/actions/users.js";
import { titleFromQuestion } from "../../server/api/src/modules/assistant/conversations.js";
import { isPayrollQuestion } from "../../server/api/src/modules/assistant/payroll-questions.js";
import { failureFrom } from "../../app/features/ai/model/nexora-ai-chat.js";
import { ApiError } from "../../app/lib/api/generated.js";
import { MemoryActions } from "./assistant-action-memory.js";

/** The remaining-issues report of 2026-12-11: saving safely (V1), exact names (R6), users (R10) and titles (R14). */
const owner = { tenantId: "tenant-a", companyId: "company-a", userId: "user-a" };
const conversationId = "4c8e1f0a-5b2d-4e7a-9c3f-1a2b3c4d5e70";

/** The pending actions, which also know what was saved in the last day. */
class RememberingActions extends MemoryActions {
  async recentlyCompleted(_owner: unknown, action: string) {
    return [...this.rows.values()].filter((row) => row.action === action && row.state === "completed").reverse();
  }
}

function customers(summary?: () => Promise<unknown>) {
  let made = 0;
  const repository = {
    customerMasters: vi.fn(async () => ({
      items: [],
      total: 0,
      currencies: [{ code: "PKR" }],
      base_currency: "PKR",
    })),
    createCustomerMaster: vi.fn(async () => ({ id: `customer-${++made}` })),
    customerMasterSummary: vi.fn(
      summary ??
        (async (_context: unknown, _company: string, id: string) => ({
          id,
          code: "CUS-900",
          name: "Lahore Traders",
          status: "active",
          default_currency: "PKR",
        })),
    ),
  };
  const store = new RememberingActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { customers: repository } as unknown as ActionSources,
      context: {
        tenantId: "tenant-a",
        actor: {
          tenantId: "tenant-a",
          userId: "user-a",
          permissions: ["finance.subledger.manage", "finance.subledger.read"],
        },
      } as unknown as BankingActorContext,
      company: "company-a",
    },
    owner,
    conversationId,
    store,
  };
  const definition = actionDefinition("customer.create")!;
  /** One request up to its summary: every question left is skipped. */
  const ask = async (name: string) => {
    // A new request replaces the one left unfinished, as the table does.
    const left = await store.open(owner, conversationId);
    if (left) await store.update(owner, left, { state: "cancelled" });
    await startAction(runtime, definition, { fields: { name }, quick: true });
    for (let turn = 0; turn < 60; turn++) {
      const pending = (await store.open(owner, conversationId))!;
      if (pending.state === "awaiting_confirmation") return pending;
      await continueAction(
        runtime,
        definition,
        pending,
        { default_currency: "PKR", status: "active" }[pending.asking ?? ""] ?? "skip",
      );
    }
    throw new Error(JSON.stringify(await store.open(owner, conversationId)));
  };
  return { repository, runtime, definition, ask, store };
}

describe("saving safely (V1)", () => {
  it("saves once however often a confirmation is sent", async () => {
    const { repository, runtime, definition, ask } = customers();
    const pending = await ask("Lahore Traders");
    const first = await confirmAction(runtime, definition, pending.id, pending.version);
    const again = await confirmAction(runtime, definition, pending.id, pending.version);
    expect(first.state).toBe("completed");
    expect(again.message).toBe(first.message);
    expect(repository.createCustomerMaster).toHaveBeenCalledTimes(1);
  });

  it("points out a request that was already saved, and only when every detail is the same", async () => {
    const { runtime, definition, ask, store } = customers();
    const pending = await ask("Lahore Traders");
    await confirmAction(runtime, definition, pending.id, pending.version);
    await ask("Lahore Traders");
    const open = (await store.open(owner, conversationId))!;
    const shown = await continueAction(runtime, definition, open, "what now");
    expect(JSON.stringify(shown)).toContain("already created CUS-900");

    await ask("Multan Traders");
    const other = (await store.open(owner, conversationId))!;
    expect(JSON.stringify(await continueAction(runtime, definition, other, "what now"))).not.toContain(
      "already created",
    );
  });

  it("never says nothing was saved when only reading it back failed", async () => {
    const { runtime, definition, ask } = customers(async () => {
      throw new Error("connection lost");
    });
    const pending = await ask("Lahore Traders");
    const done = await confirmAction(runtime, definition, pending.id, pending.version);
    expect(done.message).toContain("accepted, but could not be read back");
    expect(done.message).not.toMatch(/did not save|nothing was saved/i);
  });

  it("does not stay on Saving after the server was interrupted", async () => {
    const { runtime, definition, ask, store } = customers();
    const pending = await ask("Lahore Traders");
    const claimed = (await store.claim(owner, pending.id, pending.version))!;
    store.rows.set(claimed.id, { ...claimed, updatedAt: new Date(Date.now() - 600_000).toISOString() });
    const answer = await continueAction(runtime, definition, store.rows.get(claimed.id)!, "hello?");
    expect(JSON.stringify(answer)).toContain("may or may not have been saved");
    expect((await store.get(owner, claimed.id))!.state).toBe("failed");
  });

  it("says a timeout is safe to retry", () => {
    const failure = failureFrom(new ApiError(408, "The Nexora API request timed out.", "REQUEST_TIMEOUT"));
    expect(failure).toMatchObject({ kind: "timeout", retry: true });
    expect(failure.message).toContain("never saves twice");
  });
});

describe("reading the report's prompts", () => {
  it("raises a user request with the details given (R10)", () => {
    const found = matchActionRequest(
      "Create a user named TEST-QA3 User with email test-qa3@example.com and the existing role.",
    );
    expect(found?.definition.id).toBe("user.create");
    expect(found?.request?.fields).toMatchObject({
      display_name: "TEST-QA3 User",
      email: "test-qa3@example.com",
      role: "existing",
    });
    expect(suggestedUsername("TEST-QA3 User")).toBe("test-qa3.user");
  });

  it("ends a name where its purpose starts (R6)", async () => {
    const { runtime, definition, store } = customers();
    await startAction(runtime, definition, {
      fields: { name: "TEST-QA3 Account for daily operations" },
      quick: true,
    });
    expect((await store.open(owner, conversationId))!.values.name?.value).toBe("TEST-QA3 Account");
  });

  it("answers the latest payroll run from payroll (R9)", () => {
    expect(isPayrollQuestion("What is the total payroll amount for the latest processed payroll run?")).toBe(true);
  });

  it("titles a chat by its subject, cut between words (R14)", () => {
    expect(titleFromQuestion("Hello")).toBeNull();
    const title = titleFromQuestion(
      "Can you please show me the complete list of every outstanding customer receivable invoice we have",
    )!;
    expect(title).not.toMatch(/please|can you/i);
    expect(title.length).toBeLessThanOrEqual(80);
  });
});
