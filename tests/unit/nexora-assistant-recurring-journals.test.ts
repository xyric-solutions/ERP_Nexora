import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import {
  answerAccountingQuestion,
  isAccountingQuestion,
} from "../../server/api/src/modules/assistant/accounting-questions.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase A (A3): recurring journal templates. Added (inactive), activated or inactivated (removing
 * one inactivates it), their details or a two-line amount changed, and asked about, with the drafts
 * Finance made from them.
 */
const company = "company-a";
const conversationId = "5e7f9a1b-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
const all = ["finance.recurring_journal.read", "finance.recurring_journal.manage"];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions, roles: [] },
  }) as unknown as BankingActorContext;

type Line = {
  account_id: string;
  description: string;
  debit: string;
  credit: string;
  dimensions: Record<string, string>;
};
const rentLines = (amount = "5000"): Line[] => [
  { account_id: "acc-6001", description: "Office rent", debit: amount, credit: "0", dimensions: {} },
  { account_id: "acc-1001", description: "Office rent", debit: "0", credit: amount, dimensions: {} },
];
type Template = {
  id: string;
  company_id: string;
  name: string;
  schedule: "monthly" | "quarterly";
  status: "active" | "inactive";
  start_date: string;
  end_date: string | null;
  next_scheduled_date: string | null;
  last_generated_date: string | null;
  base_currency: string;
  reference_pattern: string | null;
  narration: string;
  version: number;
  lines: Line[];
  updated_at: string;
};
const template = (id: string, name: string, status: Template["status"], extra: Partial<Template> = {}): Template => ({
  id,
  company_id: company,
  name,
  schedule: "monthly",
  status,
  start_date: "2026-10-01",
  end_date: null,
  next_scheduled_date: "2027-01-01",
  last_generated_date: "2026-12-01",
  base_currency: "PKR",
  reference_pattern: "RENT-{date}",
  narration: "Monthly office rent",
  version: 1,
  lines: rentLines(),
  updated_at: "2026-12-01T00:00:00.000Z",
  ...extra,
});

function fakes() {
  const templates: Template[] = [
    template("rj-1", "Monthly rent", "active"),
    template("rj-2", "Quarterly insurance", "inactive", { schedule: "quarterly", next_scheduled_date: "2027-01-01" }),
    template("rj-3", "Old lease", "inactive", { end_date: "2026-06-30", next_scheduled_date: null }),
    template("rj-4", "Payroll accrual", "inactive", {
      lines: [
        { account_id: "acc-7001", description: "Salaries", debit: "3000", credit: "0", dimensions: {} },
        { account_id: "acc-7002", description: "Wages", debit: "2000", credit: "0", dimensions: {} },
        { account_id: "acc-1001", description: "Accrual", debit: "0", credit: "5000", dimensions: {} },
      ],
    }),
  ];
  const find = (id: string) => templates.find((entry) => entry.id === id)!;
  const journals = {
    options: vi.fn(async () => ({
      nominals: [
        { id: "acc-1001", code: "1001", name: "Accrued expenses", kind: "general", required_dimensions: [] },
        { id: "acc-6001", code: "6001", name: "Office rent", kind: "general", required_dimensions: [] },
      ],
    })),
    create: vi.fn(),
    get: vi.fn(),
    listRecurring: vi.fn(async () => ({ items: templates.map((entry) => ({ ...entry })), next_cursor: null })),
    createRecurring: vi.fn(async (_context: unknown, input: Record<string, unknown>) => {
      const saved = template(`rj-${templates.length + 1}`, String(input.name), "inactive", {
        schedule: input.schedule as Template["schedule"],
        start_date: String(input.start_date),
        end_date: (input.end_date as string | undefined) ?? null,
        next_scheduled_date: String(input.start_date),
        last_generated_date: null,
        reference_pattern: (input.reference_pattern as string | undefined) ?? null,
        narration: String(input.narration),
        lines: (input.lines as Line[]).map((line) => ({ debit: "0", credit: "0", dimensions: {}, ...line })),
      });
      templates.push(saved);
      return saved;
    }),
    updateRecurring: vi.fn(async (_context: unknown, id: string, input: Record<string, unknown>) => {
      const entry = find(id);
      Object.assign(entry, {
        name: input.name,
        schedule: input.schedule,
        start_date: input.start_date,
        end_date: input.end_date ?? null,
        reference_pattern: input.reference_pattern ?? null,
        narration: input.narration,
        lines: input.lines,
        version: entry.version + 1,
      });
      return entry;
    }),
    changeRecurringStatus: vi.fn(async (_context: unknown, id: string, input: { action: string }) => {
      const entry = find(id);
      entry.status = input.action === "activate" ? "active" : "inactive";
      entry.version += 1;
      return entry;
    }),
    listOccurrences: vi.fn(async (_context: unknown, id: string) => ({
      items:
        id === "rj-1"
          ? [
              {
                id: "o3",
                scheduled_date: "2026-12-01",
                state: "draft_created",
                manual_journal_id: "mj-3",
                attempt_count: 1,
                last_error_code: null,
                updated_at: "2026-12-01T00:00:00.000Z",
              },
              {
                id: "o2",
                scheduled_date: "2026-11-01",
                state: "failed",
                manual_journal_id: null,
                attempt_count: 3,
                last_error_code: "PERIOD_CLOSED",
                updated_at: "2026-11-01T00:00:00.000Z",
              },
              {
                id: "o1",
                scheduled_date: "2026-10-01",
                state: "draft_created",
                manual_journal_id: "mj-1",
                attempt_count: 1,
                last_error_code: null,
                updated_at: "2026-10-01T00:00:00.000Z",
              },
            ]
          : [],
      next_cursor: null,
    })),
  };
  return { templates, journals };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { journals: fake.journals } as unknown as ActionSources,
      context,
      company,
      today: async () => "2026-12-09",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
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
  fields?: Record<string, string>,
) {
  const { runtime, reply } = runtimeFor(fake);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, { identifier, ...(fields ? { fields } : {}) });
  for (const text of replies) answer = await reply(text);
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask for (A3)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads new, status and edit requests for a recurring journal", () => {
    expect(matchActionRequest("Set up a recurring journal")?.definition.id).toBe("recurring-journal.create");
    expect(matchActionRequest("create a new recurring journal called Office rent")).toMatchObject({
      definition: { id: "recurring-journal.create" },
      request: { fields: { name: "Office rent" } },
    });
    // A plain journal is still a journal.
    expect(matchActionRequest("Make a journal entry")?.definition.id).toBe("journal.create");
    expect(step("activate recurring journal Monthly rent")).toEqual([
      "recurring-journal.activate",
      { identifier: "Monthly rent" },
    ]);
    expect(step('stop the recurring journal called "Monthly rent" because the lease ended')).toEqual([
      "recurring-journal.inactivate",
      { identifier: "Monthly rent", fields: { reason: "the lease ended" } },
    ]);
    // Removing a template inactivates it: Finance never deletes one.
    expect(step("remove recurring journal Monthly rent")?.[0]).toBe("recurring-journal.inactivate");
    expect(step("edit recurring journal Monthly rent")).toEqual([
      "recurring-journal.update",
      { identifier: "Monthly rent" },
    ]);
    expect(step("change the end date of recurring journal Monthly rent to 30 Jun 2027")).toEqual([
      "recurring-journal.update",
      { identifier: "Monthly rent", fields: { end_date: "30 Jun 2027" } },
    ]);
    // Sales' recurring bills keep their own steps.
    expect(step("pause recurring bill RB-001")?.[0]).not.toMatch(/^recurring-journal/);
  });
});

describe("a new recurring journal (A3)", () => {
  it("asks every detail, keeps names unique, saves it inactive and offers to activate it", async () => {
    const fake = fakes();
    const { runtime, reply } = runtimeFor(fake);
    const definition = actionDefinition("recurring-journal.create")!;
    expect(action(await startAction(runtime, definition, {})).prompt).toBe(
      "What should the recurring journal be called?",
    );
    expect(JSON.stringify(await reply("monthly rent"))).toContain(
      'There is already a recurring journal called \\"Monthly rent\\"',
    );
    expect(action(await reply("Warehouse rent")).prompt).toBe("How often: monthly or quarterly?");
    await reply("Monthly");
    await reply("1 Jan 2027");
    await reply("skip");
    await reply("WH-RENT-{date}");
    expect(action(await reply("Warehouse rent")).prompt).toBe("Line 1: Which account? Type its code or name.");
    for (const text of ["6001", "Debit", "75,000", "Warehouse rent", "1001", "Credit", "75000", "Warehouse rent"])
      await reply(text);
    const summary = action(await reply("That's all"));
    expect(summary.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Schedule", value: "Monthly" }),
        expect.objectContaining({ field: "Starts", value: "1 Jan 2027" }),
        expect.objectContaining({ field: "Ends", value: "No end date" }),
        expect.objectContaining({ field: "Total debits", value: "75,000" }),
      ]),
    );
    const done = await confirmAction(runtime, definition, summary.id, summary.version);
    expect(fake.journals.createRecurring.mock.calls[0]![1]).toEqual({
      company_id: company,
      name: "Warehouse rent",
      schedule: "monthly",
      start_date: "2027-01-01",
      reference_pattern: "WH-RENT-{date}",
      narration: "Warehouse rent",
      lines: [
        { account_id: "acc-6001", description: "Warehouse rent", debit: "75000", credit: "0", dimensions: {} },
        { account_id: "acc-1001", description: "Warehouse rent", debit: "0", credit: "75000", dimensions: {} },
      ],
    });
    expect(done.message).toMatch(/^Created recurring journal Warehouse rent \(inactive, monthly, PKR 75,000\)\./);
    expect(done.offers?.map((offer) => offer.value)).toEqual(["activate recurring journal Warehouse rent"]);
  });

  it("refuses an end date before the start", async () => {
    const fake = fakes();
    const { runtime } = runtimeFor(fake);
    const answer = await startAction(runtime, actionDefinition("recurring-journal.create")!, {
      fields: { name: "Short lease", schedule: "monthly", start_date: "1 Jan 2027", end_date: "1 Dec 2026" },
    });
    expect(JSON.stringify(answer)).toContain("The end date can't be before the start date (1 Jan 2027).");
  });
});

describe("activating and inactivating (A3)", () => {
  it("activates an inactive template with a default reason, then offers to inactivate it", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "recurring-journal.activate", "quarterly insurance", ["skip"]);
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Recurring journal", value: "Quarterly insurance" }),
        expect.objectContaining({ field: "Next draft", value: "1 Jan 2027" }),
      ]),
    );
    expect(fake.journals.changeRecurringStatus.mock.calls[0]!.slice(1, 3)).toEqual([
      "rj-2",
      { expected_version: 1, action: "activate", reason: "Activated from the Nexora assistant." },
    ]);
    expect(done?.message).toMatch(
      /^Activated recurring journal Quarterly insurance \(active, quarterly, PKR 5,000\)\./,
    );
    expect(done?.message).toContain("Finance makes a draft journal on each scheduled date (next: 1 Jan 2027)");
    expect(done?.offers?.map((offer) => offer.value)).toEqual(["inactivate recurring journal Quarterly insurance"]);
  });

  it("inactivates with the reason given, and refuses what can't be done", async () => {
    const fake = fakes();
    const { done } = await run(fake, "recurring-journal.inactivate", "Monthly rent", [], { reason: "the lease ended" });
    expect(fake.journals.changeRecurringStatus.mock.calls[0]![2]).toEqual({
      expected_version: 1,
      action: "inactivate",
      reason: "the lease ended",
    });
    expect(done?.message).toMatch(/^Inactivated recurring journal Monthly rent/);
    const again = await run(fake, "recurring-journal.inactivate", "Monthly rent");
    expect(JSON.stringify(again.answer)).toMatch(/Monthly rent is inactive/);
    const ended = await run(fake, "recurring-journal.activate", "Old lease");
    expect(JSON.stringify(ended.answer)).toContain(
      "Old lease has no more dates to run on: its end date (30 Jun 2026) has passed",
    );
    const unknown = await run(fake, "recurring-journal.activate", "Canteen");
    expect(JSON.stringify(unknown.answer)).toContain('I couldn\'t find a recurring journal \\"Canteen\\"');
    expect(fake.journals.changeRecurringStatus).toHaveBeenCalledTimes(1);
  });

  it("needs Finance's recurring journal permission", async () => {
    const fake = fakes();
    const { runtime } = runtimeFor(fake, actor(["finance.recurring_journal.read"]));
    const answer = await startAction(runtime, actionDefinition("recurring-journal.activate")!, {
      identifier: "Monthly rent",
    });
    expect(answer.status).not.toBe("action");
    expect(fake.journals.changeRecurringStatus).not.toHaveBeenCalled();
  });
});

describe("changing a recurring journal (A3)", () => {
  it("changes its end date and two-line amount, keeping everything else", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "recurring-journal.update", "Monthly rent", [], {
      end_date: "30 Jun 2027",
      amount: "6,000",
    });
    expect(action(answer).state).toBe("awaiting_confirmation");
    expect(fake.journals.updateRecurring.mock.calls[0]![2]).toEqual({
      expected_version: 1,
      name: "Monthly rent",
      schedule: "monthly",
      start_date: "2026-10-01",
      end_date: "2027-06-30",
      reference_pattern: "RENT-{date}",
      narration: "Monthly office rent",
      lines: rentLines("6000"),
    });
    expect(done).toMatchObject({ state: "completed" });
  });

  it("leaves a template with more lines to the screen", async () => {
    const fake = fakes();
    const { answer } = await run(fake, "recurring-journal.update", "Payroll accrual", [], { amount: "6000" });
    expect(JSON.stringify(answer)).toContain(
      "Payroll accrual has 3 lines, so its amount can't be changed from the chat",
    );
    expect(fake.journals.updateRecurring).not.toHaveBeenCalled();
  });
});

describe("questions about recurring journals (A3)", () => {
  const ask = async (question: string, fake = fakes(), permissions = all) =>
    (await answerAccountingQuestion(
      { journals: fake.journals } as unknown as AssistantSources,
      actor(permissions),
      company,
      question,
    )) as AssistantAnswer;
  const said = (answer: AssistantAnswer) =>
    answer.status === "answered" ? answer.summary : "message" in answer ? String(answer.message) : "";

  it("recognises them", () => {
    for (const question of [
      "recurring journals",
      "show recurring journals",
      "active recurring journals",
      "how many recurring journals do we have",
      "recurring journal Monthly rent",
    ])
      expect(isAccountingQuestion(question), question).toBe(true);
  });

  it("lists every template, or those with a status", async () => {
    expect(said(await ask("recurring journals"))).toBe(
      "4 recurring journals: Monthly rent (monthly, active, PKR 5,000.00, next draft 1 Jan 2027); Quarterly insurance (quarterly, inactive, PKR 5,000.00); Old lease (monthly, inactive, PKR 5,000.00); Payroll accrual (monthly, inactive, PKR 5,000.00).",
    );
    expect(said(await ask("active recurring journals"))).toMatch(/^1 active recurring journal: Monthly rent/);
    const none = fakes();
    none.templates.splice(0);
    expect(said(await ask("recurring journals", none))).toBe(
      'No recurring journal is set up in this company yet. Ask "create a recurring journal" to add one.',
    );
  });

  it("describes one, with the drafts Finance made and any that failed", async () => {
    expect(said(await ask("recurring journal monthly rent"))).toBe(
      "Monthly rent is a monthly recurring journal, active, from 1 Oct 2026 with no end date: PKR 5,000.00 over 2 lines (Monthly office rent). Its next draft is made on 1 Jan 2027. 2 drafts made, the latest for 1 Dec 2026; 1 date failed (1 Nov 2026: failed, PERIOD_CLOSED).",
    );
    expect(said(await ask("recurring journal canteen"))).toMatch(
      /^I couldn't find a recurring journal "canteen"\. Its recurring journals are Monthly rent/,
    );
  });

  it("says which permission is missing", async () => {
    const fake = fakes();
    fake.journals.listRecurring.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
    expect(said(await ask("recurring journals", fake))).toContain("they need finance.recurring_journal.read");
  });
});
