import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchResumeRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase A (A2): manual journals after they are drafted. Submitted, posted (or rejected back to
 * draft) by a user with Finance journal approval, deleted as a draft, reversed once posted, or a
 * draft's date, reference or amount changed; line dimensions (project, location) when drafting.
 */
const company = "company-a";
const conversationId = "2d4f6a8b-1c3e-4f5a-9b7c-8d9e0f1a2b3c";
const all = [
  "finance.journal.read",
  "finance.journal.create",
  "finance.journal.update",
  "finance.journal.submit",
  "finance.journal.approve",
  "finance.journal.reject",
  "finance.journal.reverse",
  "finance.journal.delete_draft",
];
const actor = (userId = "user-a", permissions = all, roles: string[] = []) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions, roles },
  }) as unknown as BankingActorContext;

type Line = {
  id: string;
  line_number: number;
  account_id: string;
  account_code: string;
  account_name: string;
  description: string;
  debit: string;
  credit: string;
  dimensions: Record<string, string>;
};
const line = (n: number, code: string, side: "debit" | "credit", amount: string): Line => ({
  id: `line-${n}`,
  line_number: n,
  account_id: `acc-${code}`,
  account_code: code,
  account_name: `Account ${code}`,
  description: "Accrued rent",
  debit: side === "debit" ? amount : "0",
  credit: side === "credit" ? amount : "0",
  dimensions: {},
});
type Journal = {
  id: string;
  display_number: string;
  journal_date: string;
  reference_number: string | null;
  state: string;
  version: number;
  maker_user_id: string;
  lines: Line[];
  rejection_reason: string | null;
  eligible?: boolean;
};
const journal = (
  number: number,
  state: string,
  maker = "user-b",
  lines = [line(1, "110101", "debit", "5000"), line(2, "110201", "credit", "5000")],
): Journal => ({
  id: `mj-${number}`,
  display_number: `MJ-2026-000${number}`,
  journal_date: "2026-12-02",
  reference_number: "ADJ-1",
  state,
  version: 1,
  maker_user_id: maker,
  lines,
  rejection_reason: null,
});

function fakes() {
  const journals: Journal[] = [
    journal(252, "draft"),
    journal(249, "submitted"),
    journal(250, "submitted", "user-a"),
    journal(251, "posted"),
    journal(248, "draft", "user-b", [
      line(1, "110101", "debit", "3000"),
      line(2, "110102", "debit", "2000"),
      line(3, "110201", "credit", "5000"),
    ]),
  ];
  const find = (id: string) => journals.find((entry) => entry.id === id)!;
  const has = (context: BankingActorContext, permission: string) => context.actor.permissions.includes(permission);
  const detail = (context: BankingActorContext, entry: Journal) => {
    const mine = entry.maker_user_id === context.actor.userId;
    const canApprove = entry.state === "submitted" && has(context, "finance.journal.approve");
    const canSelf = mine && has(context, "finance.journal.self_approve");
    const canOverride =
      canApprove &&
      mine &&
      !canSelf &&
      (context.actor as unknown as { roles: string[] }).roles.includes("super_administrator");
    return {
      ...entry,
      company_id: company,
      source: "manual",
      source_label: "Manual Journal",
      currency: "PKR",
      total: entry.lines.reduce((sum, item) => sum + Number(item.debit), 0).toFixed(2),
      submitted_at: null,
      can_open_owner_workflow: true,
      base_decimal_places: 2,
      ...(["draft", "submitted"].includes(entry.state)
        ? {
            posting_eligibility: {
              company_id: company,
              journal_date: entry.journal_date,
              eligible: entry.eligible ?? true,
              blocker:
                entry.eligible === false
                  ? { code: "PERIOD_CLOSED", message: "December 2026 is closed for posting." }
                  : null,
              period: null,
            },
          }
        : {}),
      approval_note: null,
      posted_entry_number: null,
      events: [
        {
          id: "e1",
          event_type: "created",
          actor_id: entry.maker_user_id,
          actor_name: entry.maker_user_id === "user-a" ? "Ayesha Khan" : "Bilal Ahmed",
          reason: null,
          occurred_at: "2026-12-02T09:00:00.000Z",
        },
      ],
      capabilities: {
        update: entry.state === "draft" && has(context, "finance.journal.update"),
        delete_draft: entry.state === "draft" && has(context, "finance.journal.delete_draft"),
        submit: entry.state === "draft" && has(context, "finance.journal.submit"),
        approve: canApprove && (!mine || canSelf || canOverride),
        reject: entry.state === "submitted" && has(context, "finance.journal.reject"),
        reverse: entry.state === "posted" && has(context, "finance.journal.reverse"),
        self_approval_required: canApprove && mine,
        super_admin_override_available: canOverride,
      },
    };
  };
  const move = (state: string) =>
    vi.fn(async (_context: unknown, id: string, input: { expected_version: number }) => {
      const entry = find(id);
      if (entry.version !== input.expected_version) throw new Error("version changed");
      entry.state = state;
      entry.version += 1;
      return { id, state, version: entry.version };
    });
  const source = {
    options: vi.fn(async () => ({
      nominals: [
        { id: "acc-1001", code: "1001", name: "Cash in hand", kind: "general", required_dimensions: [] },
        { id: "acc-7001", code: "7001", name: "Project costs", kind: "general", required_dimensions: ["project"] },
        {
          id: "acc-7002",
          code: "7002",
          name: "Department costs",
          kind: "general",
          required_dimensions: ["cost_centre"],
        },
      ],
    })),
    create: vi.fn(async (_context: unknown, input: { journal_date: string; lines: Line[] }) => {
      const saved = journal(300, "draft", "user-a", input.lines);
      journals.push(saved);
      return { id: saved.id };
    }),
    list: vi.fn(async (_context: unknown, _query: unknown, identifier?: string) => ({
      items: journals
        .filter(
          (entry) =>
            !identifier ||
            entry.display_number.toLowerCase() === identifier.toLowerCase() ||
            entry.reference_number?.toLowerCase() === identifier.toLowerCase(),
        )
        .map((entry) => ({ id: entry.id, display_number: entry.display_number, source: "manual" })),
      next_cursor: null,
    })),
    get: vi.fn(async (context: BankingActorContext, id: string) => {
      const entry = find(id);
      if (!entry) throw new Error("not found");
      return detail(context, entry);
    }),
    submit: move("submitted"),
    decide: vi.fn(async (context: unknown, id: string, input: { expected_version: number; action: string }) =>
      move(input.action === "post" ? "posted" : "draft")(context, id, input),
    ),
    reverse: move("reversed"),
    deleteDraft: vi.fn(async (_context: unknown, id: string) => {
      journals.splice(journals.indexOf(find(id)), 1);
      return { id, deleted: true };
    }),
    update: vi.fn(
      async (
        _context: unknown,
        id: string,
        input: { expected_version: number; journal_date: string; reference_number?: string | null; lines: Line[] },
      ) => {
        const entry = find(id);
        entry.journal_date = input.journal_date;
        entry.reference_number = input.reference_number ?? null;
        entry.lines = input.lines.map((item, index) => ({ ...entry.lines[index]!, ...item }));
        entry.version += 1;
        return { id };
      },
    ),
    assistantApprovers: vi.fn(async (_context: unknown, _company: string, except: string) =>
      [
        { id: "user-b", name: "Bilal Ahmed" },
        { id: "user-c", name: "Sana Malik" },
      ].filter((person) => person.id !== except),
    ),
  };
  const masters = {
    list: vi.fn(async (_context: unknown, kind: string) => ({
      items:
        kind === "projects"
          ? [
              { id: "prj-1", code: "PRJ-001", name: "Lahore Tower" },
              { id: "prj-2", code: "PRJ-002", name: "Karachi Port" },
            ]
          : [],
      next_cursor: null,
    })),
  };
  return { journals, source, masters };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { journals: fake.source, masters: fake.masters } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store,
  };
  const reply = async (text: string) => {
    const pending = (await store.open(runtime.owner, conversationId))!;
    return continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  };
  return { runtime, reply };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
async function run(
  fake: Fake,
  id: string,
  identifier: string,
  replies: string[] = [],
  context = actor(),
  fields?: Record<string, string>,
) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier, ...(fields ? { fields } : {}) });
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    answer = await reply(text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask about a journal (A2)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads each step and edit by the journal's number", () => {
    expect(step("submit MJ-2026-000252")).toEqual(["journal.submit", { identifier: "MJ-2026-000252" }]);
    expect(step("Approve journal MJ-2026-000249")?.[0]).toBe("journal.post");
    expect(step("post MJ-2026-000249 to the ledger")?.[0]).toBe("journal.post");
    expect(step("reject MJ-2026-000249 because the account is wrong")).toEqual([
      "journal.reject",
      { identifier: "MJ-2026-000249", fields: { reason: "the account is wrong" } },
    ]);
    expect(step("delete draft journal MJ-2026-000252")).toBeDefined();
    expect(step("delete journal MJ-2026-000252")?.[0]).toBe("journal.delete");
    expect(step("reverse MJ-2026-000251 because it was entered twice")?.[0]).toBe("journal.reverse");
    expect(step("edit MJ-2026-000252")).toEqual(["journal.update", { identifier: "MJ-2026-000252" }]);
    expect(step("change the date of journal MJ-2026-000252 to 3 Dec 2026")).toEqual([
      "journal.update",
      { identifier: "MJ-2026-000252", fields: { journal_date: "3 Dec 2026" } },
    ]);
    expect(step("cancel MJ-2026-000252")).toEqual({
      message: expect.stringMatching(/^I can't cancel MJ-2026-000252 from the chat yet\./),
    });
    expect(matchResumeRequest("continue MJ-2026-000252")).toEqual({ record: "journal", identifier: "MJ-2026-000252" });
  });
});

describe("journal steps (A2)", () => {
  it("submits a draft, naming who can post it, then offers nothing more to its preparer's checker", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "journal.submit", "MJ-2026-000252");
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Journal", value: "MJ-2026-000252" }),
        expect.objectContaining({ field: "Lines", value: "Dr 110101 5,000, Cr 110201 5,000" }),
        expect.objectContaining({ field: "Prepared by", value: "Bilal Ahmed" }),
        { field: "Can post it", value: "Bilal Ahmed and Sana Malik" },
      ]),
    );
    expect(fake.source.submit.mock.calls[0]![2]).toEqual({ expected_version: 1 });
    expect(done?.message).toMatch(/^Submitted journal MJ-2026-000252 \(waiting for approval, PKR 5,000\)\./);
    expect(done?.message).toContain("It is waiting for a user with Finance journal approval to post it: Sana Malik.");
    expect(done?.offers?.map((offer) => offer.value)).toEqual([
      "post journal MJ-2026-000252",
      "reject journal MJ-2026-000252",
    ]);
  });

  it("posts another user's journal with an approval note, never a reason", async () => {
    const fake = fakes();
    const { done, prompts } = await run(fake, "journal.post", "MJ-2026-000249", ["Checked against the lease"]);
    expect(prompts).toEqual(["Any approval note? Skip if none."]);
    expect(fake.source.decide.mock.calls[0]![2]).toEqual({
      expected_version: 1,
      action: "post",
      confirmed: true,
      approval_note: "Checked against the lease",
    });
    expect(done?.message).toMatch(/^Posted journal MJ-2026-000249 \(posted, PKR 5,000\)\./);
    // A reversal is asked for in words, never offered as a button.
    expect(done?.offers).toBeUndefined();
  });

  it("Step 7: 'confirm' at the optional approval note goes on to the summary, never saved as the note", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "journal.post", "MJ-2026-000249", ["confirm"]);
    expect(action(answer).summary).toContainEqual(
      expect.objectContaining({ field: "Approval note", value: "None given" }),
    );
    expect(fake.source.decide.mock.calls[0]![2]).not.toHaveProperty("approval_note", "confirm");
    expect(done?.state).toBe("completed");
  });

  it("Step 7: 'skip' at a required line description is refused, never saved as the description", async () => {
    const fake = fakes();
    const { runtime, reply } = runtimeFor(fake);
    action(await startAction(runtime, actionDefinition("journal.create")!, {}));
    for (const text of ["today", "skip", "1001", "Debit", "100"]) await reply(text);
    const refused = action(await reply("skip"));
    expect(refused.note).toBe("Description is needed, so it can't be skipped.");
    expect(refused.prompt).toBe("Line 1: Describe the line.");
  });

  it("refuses to post the user's own journal without self-approval, naming the approvers", async () => {
    const fake = fakes();
    const own = await run(fake, "journal.post", "MJ-2026-000250");
    expect(JSON.stringify(own.answer)).toContain(
      "You prepared MJ-2026-000250, so another user with Finance journal approval must post it: Bilal Ahmed and Sana Malik",
    );
    // A Super Administrator could override on the Journals screen; the chat never does.
    const admin = await run(fake, "journal.post", "MJ-2026-000250", [], actor("user-a", all, ["super_administrator"]));
    expect(JSON.stringify(admin.answer)).toContain("so another user with Finance journal approval must post it");
    expect(fake.source.decide).not.toHaveBeenCalled();
    // With self-approval, Finance lets the preparer post it.
    const self = await run(
      fake,
      "journal.post",
      "MJ-2026-000250",
      ["skip"],
      actor("user-a", [...all, "finance.journal.self_approve"]),
    );
    expect(self.done?.message).toMatch(/^Posted journal MJ-2026-000250/);
    expect(fake.source.decide.mock.calls[0]![2]).toEqual({ expected_version: 1, action: "post", confirmed: true });
  });

  it("won't post a journal whose date isn't in an open period", async () => {
    const fake = fakes();
    fake.journals.find((entry) => entry.id === "mj-249")!.eligible = false;
    const { answer } = await run(fake, "journal.post", "MJ-2026-000249");
    expect(JSON.stringify(answer)).toContain("MJ-2026-000249 can't be posted: December 2026 is closed for posting.");
  });

  it("rejects with a reason, returning it to draft", async () => {
    const fake = fakes();
    const { done, prompts } = await run(fake, "journal.reject", "MJ-2026-000249", ["ok", "Wrong expense account"]);
    expect(prompts).toEqual(["Why is it rejected?", "Why is it rejected?"]);
    expect(fake.source.decide.mock.calls[0]![2]).toEqual({
      expected_version: 1,
      action: "reject",
      reason: "Wrong expense account",
      confirmed: false,
    });
    expect(done?.message).toMatch(/^Rejected journal MJ-2026-000249 \(draft, PKR 5,000\)\./);
  });

  it("deletes a draft and confirms it is gone; refuses a posted journal", async () => {
    const fake = fakes();
    const { done } = await run(fake, "journal.delete", "MJ-2026-000252", ["Entered by mistake"]);
    expect(fake.source.deleteDraft.mock.calls[0]![2]).toEqual({ expected_version: 1, reason: "Entered by mistake" });
    expect(done).toMatchObject({
      state: "completed",
      message: expect.stringMatching(/^Deleted journal MJ-2026-000252/),
    });
    const posted = await run(fake, "journal.delete", "MJ-2026-000251");
    expect(JSON.stringify(posted.answer)).toMatch(/MJ-2026-000251 is posted/);
    expect(fake.source.deleteDraft).toHaveBeenCalledTimes(1);
  });

  it("reverses a posted journal on a date with a reason", async () => {
    const fake = fakes();
    const { done } = await run(fake, "journal.reverse", "MJ-2026-000251", ["9 Dec 2026"], actor(), {
      reason: "It was entered twice",
    });
    expect(fake.source.reverse.mock.calls[0]![2]).toEqual({
      expected_version: 1,
      reversal_date: "2026-12-09",
      reason: "It was entered twice",
    });
    expect(done?.message).toMatch(/^Reversed journal MJ-2026-000251 \(reversed, PKR 5,000\)\./);
  });

  it("says what the user can't do on a journal for want of permission", async () => {
    const fake = fakes();
    const reader = actor("user-a", ["finance.journal.read", "finance.journal.submit"]);
    const { answer } = await run(fake, "journal.post", "MJ-2026-000249", [], reader);
    expect(answer.status).not.toBe("action");
    expect(fake.source.decide).not.toHaveBeenCalled();
  });
});

describe("changing a draft journal (A2)", () => {
  it("changes the date and the amount of a two-line draft, keeping its lines", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "journal.update", "MJ-2026-000252", [], actor(), {
      journal_date: "3 Dec 2026",
      amount: "6,500",
    });
    expect(action(answer).state).toBe("awaiting_confirmation");
    const input = fake.source.update.mock.calls[0]![2];
    expect(input).toMatchObject({ expected_version: 1, journal_date: "2026-12-03", reference_number: "ADJ-1" });
    expect(input.lines.map((item) => [item.account_id, item.debit, item.credit])).toEqual([
      ["acc-110101", "6500", "0"],
      ["acc-110201", "0", "6500"],
    ]);
    expect(done).toMatchObject({ state: "completed" });
  });

  it("leaves the amount of a journal with more lines, and anything not a draft, to the screen", async () => {
    const fake = fakes();
    const three = await run(fake, "journal.update", "MJ-2026-000248", [], actor(), { amount: "6000" });
    expect(JSON.stringify(three.answer)).toContain("MJ-2026-000248 has 3 lines, so its amount can't be changed");
    const waiting = await run(fake, "journal.update", "MJ-2026-000249");
    expect(JSON.stringify(waiting.answer)).toContain(
      "MJ-2026-000249 is waiting for approval, so it can't be edited: only a draft journal can",
    );
    expect(fake.source.update).not.toHaveBeenCalled();
  });
});

describe("journal line dimensions (D15)", () => {
  it("asks for the project an account needs and sends it in the line's dimensions", async () => {
    const fake = fakes();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("journal.create")!;
    action(await startAction(runtime, definition, {}));
    const account = action(await reply("today"));
    const first = action(await reply("skip"));
    // Accounts needing a dimension the chat doesn't ask (a cost centre) are left to the screen.
    expect(first.choices?.map((choice) => choice.label)).toEqual(["1001 · Cash in hand", "7001 · Project costs"]);
    void account;
    const project = action(await reply("7001"));
    expect(project.prompt).toBe("Line 1: Which project is it for? The account needs one. Type its code or name.");
    expect(project.choices?.map((choice) => choice.label)).toEqual([
      "PRJ-001 · Lahore Tower",
      "PRJ-002 · Karachi Port",
    ]);
    for (const text of ["PRJ-002", "Debit", "5000", "Site costs", "1001", "Credit", "5000", "Site costs"])
      await reply(text);
    const summary = action(await reply("That's all"));
    expect(summary.summary).toContainEqual({
      field: "Line 1",
      value: "Debit 7001 · Project costs · 5,000 · Site costs · project PRJ-002 · Karachi Port",
    });
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(fake.source.create.mock.calls[0]![1].lines).toEqual([
      {
        account_id: "acc-7001",
        description: "Site costs",
        debit: "5000",
        credit: "0",
        dimensions: { project: "prj-2" },
      },
      { account_id: "acc-1001", description: "Site costs", debit: "0", credit: "5000", dimensions: {} },
    ]);
    // Once drafted, submitting it is offered.
    expect(done.offers?.map((offer) => offer.value)).toEqual(["submit journal MJ-2026-000300"]);
  });
});
