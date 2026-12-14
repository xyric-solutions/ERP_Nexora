import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRequest,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { monthOf } from "../../server/api/src/modules/assistant/actions/depreciation-runs.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase FA (FA4): month-end depreciation. A run prepared for one month, submitted, approved or
 * rejected by a checker other than its maker, posted once the month has ended, and reversed.
 */
const company = "company-a";
const conversationId = "5a7b9c1d-4f6a-4b8c-9d0e-2f3a4b5c6d7e";
const all = ["assets.asset.read", "assets.asset.depreciate", "assets.asset.approve", "assets.asset.reverse"];
const actor = (userId = "user-a", permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, displayName: userId, permissions },
  }) as unknown as BankingActorContext;

type Run = {
  id: string;
  code: string;
  period_id: string;
  start: string;
  end: string;
  state: string;
  version: number;
  maker_id: string;
  total: string;
  details: { asset_id: string; skip_reason: string | null }[];
  journal_reference: string | null;
};
const details = [
  { asset_id: "fa-1", skip_reason: null },
  { asset_id: "fa-2", skip_reason: null },
  { asset_id: "fa-3", skip_reason: "Asset is draft." },
];
const run = (n: number, start: string, state: string, maker = "user-b", total = "30300"): Run => ({
  id: `run-${n}`,
  code: `DEP-${n}`,
  period_id: `per-${start.slice(0, 7)}`,
  start,
  end: `${start.slice(0, 8)}${start.slice(5, 7) === "11" ? "30" : "31"}`,
  state,
  version: 1,
  maker_id: maker,
  total,
  details,
  journal_reference: null,
});

function fakes() {
  const runs: Run[] = [
    run(141, "2026-11-01", "draft", "user-a"),
    run(142, "2026-11-01", "submitted"),
    run(143, "2026-11-01", "submitted", "user-a"),
    run(144, "2026-11-01", "approved"),
    run(145, "2026-12-01", "approved"),
    run(140, "2026-10-01", "posted"),
    run(146, "2026-11-01", "draft", "user-a", "0"),
  ];
  const find = (id: string) => runs.find((entry) => entry.id === id || entry.code.toLowerCase() === id.toLowerCase());
  const repository = {
    options: vi.fn(async () => ({
      base_currency: "PKR",
      periods: [
        { id: "per-2026-12", start: "2026-12-01", end: "2026-12-31", status: "open" },
        { id: "per-2026-11", start: "2026-11-01", end: "2026-11-30", status: "open" },
        { id: "per-2026-10", start: "2026-10-01", end: "2026-10-31", status: "open" },
      ],
    })),
  };
  const depreciation = {
    create: vi.fn(async (_context: unknown, input: { period_id: string }) => {
      const start = `${input.period_id.slice(4)}-01`;
      const created = run(150, start, "draft", "user-a");
      runs.push(created);
      return created;
    }),
    action: vi.fn(async (_context: unknown, id: string, input: { expected_version: number; action: string }) => {
      const entry = find(id)!;
      if (entry.version !== input.expected_version) throw new Error("version changed");
      entry.state = {
        submit: "submitted",
        approve: "approved",
        reject: "rejected",
        post: "posted",
        reverse: "reversed",
      }[input.action]!;
      entry.version += 1;
      if (entry.state === "posted") entry.journal_reference = "JE-2026-000950";
      return entry;
    }),
  };
  const reports = {
    assistantRun: vi.fn(async (_context: unknown, _company: string, code: string) => find(code)),
    assistantApprovers: vi.fn(async (_context: unknown, _company: string, except: string) =>
      [
        { id: "user-b", name: "Bilal Ahmed" },
        { id: "user-c", name: "Sana Malik" },
      ].filter((person) => person.id !== except),
    ),
  };
  return { runs, repository, depreciation, reports };
}
type Fake = ReturnType<typeof fakes>;

function runtimeFor(fake: Fake, context = actor()) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: {
        assets: {
          repository: fake.repository,
          depreciation: fake.depreciation,
          reports: fake.reports,
          lifecycle: {},
          detail: vi.fn(),
        },
      } as unknown as ActionSources,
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
async function run_(fake: Fake, id: string, request: ActionRequest, replies: string[] = [], context = actor()) {
  const { runtime, reply } = runtimeFor(fake, context);
  const definition = actionDefinition(id)!;
  let answer = await startAction(runtime, definition, request);
  const prompts: string[] = [];
  for (const text of replies) {
    if (answer.status === "action") prompts.push(answer.action.prompt ?? "");
    answer = await reply(text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer, prompts };
  return { answer, prompts, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}

describe("what people ask about depreciation runs (FA4)", () => {
  const step = (text: string) => {
    const matched = matchStepRequest(text);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads preparing a month, and each step by the run's code", () => {
    expect(step("run depreciation for November 2026")).toEqual([
      "depreciation-run.create",
      { fields: { period_id: "November 2026" } },
    ]);
    expect(step("prepare the month-end depreciation")).toEqual(["depreciation-run.create", {}]);
    expect(step("depreciate all assets for last month")?.[0]).toBe("depreciation-run.create");
    expect(step("post depreciation for November 2026")).toEqual({
      message: expect.stringContaining("Depreciation is posted run by run"),
    });
    expect(step("submit DEP-141")).toEqual(["depreciation-run.submit", { identifier: "DEP-141" }]);
    expect(step("approve DEP-142")?.[0]).toBe("depreciation-run.approve");
    expect(step("post DEP-144")?.[0]).toBe("depreciation-run.post");
    expect(step("reverse DEP-140 because the rate was wrong")).toEqual([
      "depreciation-run.reverse",
      { identifier: "DEP-140", fields: { reason: "the rate was wrong" } },
    ]);
  });

  it("reads a month the way people say it", () => {
    expect(monthOf("November 2026", "2026-12-09")).toBe("2026-11-01");
    expect(monthOf("nov", "2026-12-09")).toBe("2026-11-01");
    expect(monthOf("last month", "2026-12-09")).toBe("2026-11-01");
    expect(monthOf("this month", "2026-12-09")).toBe("2026-12-01");
    expect(monthOf("2026-10", "2026-12-09")).toBe("2026-10-01");
    expect(monthOf("10/2026", "2026-12-09")).toBe("2026-10-01");
    // A month without a year is the latest that has started.
    expect(monthOf("march", "2026-02-10")).toBe("2025-03-01");
    expect(monthOf("decimal", "2026-12-09")).toBeUndefined();
  });
});

describe("depreciation runs (FA4)", () => {
  it("prepares a month as a draft run, then offers submitting it", async () => {
    const fake = fakes();
    const { answer, done } = await run_(fake, "depreciation-run.create", { fields: { period_id: "December 2026" } });
    expect(action(answer).summary).toContainEqual({ field: "Month", value: "Dec 2026" });
    expect(fake.depreciation.create.mock.calls[0]![1]).toEqual({
      company_id: company,
      period_id: "per-2026-12",
      reason: "Depreciation for Dec 2026 prepared through the Nexora assistant.",
    });
    expect(done?.message).toMatch(/^Created depreciation run DEP-150 for Dec 2026 \(draft, PKR 30,300\)\./);
    expect(done?.message).toContain("It depreciates 2 assets; 1 is skipped");
    expect(done?.offers?.map((offer) => offer.value)).toEqual(["submit depreciation run DEP-150"]);
  });

  it("won't prepare a month that hasn't started or has no period", async () => {
    const fake = fakes();
    const { runtime } = runtimeFor(fake);
    const definition = actionDefinition("depreciation-run.create")!;
    const future = await startAction(runtime, definition, { fields: { period_id: "January 2027" } });
    expect(JSON.stringify(future)).toContain("Jan 2027 hasn't started yet");
    const missing = await run_(fake, "depreciation-run.create", { fields: { period_id: "June 2025" } });
    expect(JSON.stringify(missing.answer)).toContain("There is no accounting period for Jun 2025");
    expect(fake.depreciation.create).not.toHaveBeenCalled();
  });

  it("submits a run naming the checkers; a run with nothing to post goes no further", async () => {
    const fake = fakes();
    const { answer, done } = await run_(fake, "depreciation-run.submit", { identifier: "DEP-141" });
    expect(action(answer).summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "Run", value: "DEP-141 · Nov 2026" }),
        expect.objectContaining({ field: "Assets", value: "2 depreciated, 1 skipped" }),
        { field: "Can approve it", value: "Bilal Ahmed and Sana Malik" },
      ]),
    );
    expect(fake.depreciation.action.mock.calls[0]![2]).toEqual({
      company_id: company,
      expected_version: 1,
      action: "submit",
      reason: "Submitted for approval through the Nexora assistant.",
    });
    expect(done?.message).toContain("waiting for a user with Fixed Assets approval other than its maker");
    const empty = await run_(fake, "depreciation-run.submit", { identifier: "DEP-146" });
    expect(JSON.stringify(empty.answer)).toContain("DEP-146 has no depreciation to post");
  });

  it("lets a checker approve, never the maker", async () => {
    const fake = fakes();
    const own = await run_(fake, "depreciation-run.approve", { identifier: "DEP-143" });
    expect(JSON.stringify(own.answer)).toContain(
      "You prepared DEP-143, so another user with the Fixed Assets approval permission must approve it: Bilal Ahmed and Sana Malik",
    );
    const { done } = await run_(fake, "depreciation-run.approve", { identifier: "DEP-142" }, ["skip"]);
    expect(done?.offers?.map((offer) => offer.value)).toEqual(["post depreciation run DEP-142"]);
    expect(fake.depreciation.action).toHaveBeenCalledTimes(1);
  });

  it("posts an ended month only, and reverses a posted run on a date from the month's end", async () => {
    const fake = fakes();
    const early = await run_(fake, "depreciation-run.post", { identifier: "DEP-145" });
    expect(JSON.stringify(early.answer)).toContain(
      "DEP-145 is for Dec 2026, which hasn't ended: depreciation can be posted on or after 31 Dec 2026.",
    );
    const { done } = await run_(fake, "depreciation-run.post", { identifier: "DEP-144" });
    expect(done?.message).toContain("It is posted (journal JE-2026-000950)");
    const before = await run_(
      fake,
      "depreciation-run.reverse",
      { identifier: "DEP-140", fields: { reason: "Wrong rate" } },
      ["20 Oct 2026"],
    );
    expect(JSON.stringify(before.answer)).toContain("The reversal date can't be before 31 Oct 2026");
    const reversed = await run_(
      fake,
      "depreciation-run.reverse",
      { identifier: "DEP-140", fields: { reason: "Wrong rate" } },
      ["1 Dec 2026"],
    );
    expect(fake.depreciation.action.mock.calls.at(-1)![2]).toEqual({
      company_id: company,
      expected_version: 1,
      action: "reverse",
      reason: "Wrong rate",
      reversal_date: "2026-12-01",
    });
    expect(reversed.done).toMatchObject({ state: "completed" });
  });
});
