import { describe, expect, it } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { PeriodCloseBlockers } from "../../server/api/src/modules/finance/periods/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase A (A6, decision 5b-3): a fiscal period soft-closed, locked or reopened from the chat, each
 * a confirmed step: Finance's close check said before confirming, a reason where Finance needs one,
 * and a locked period never reopened here (that needs a Super Admin on the screen).
 */
const company = "company-a";
const conversationId = "6f8a0b2c-3d4e-4f60-9a1b-2c3d4e5f6a7b";
const all = [
  "platform.fiscal_calendar.read",
  "platform.accounting_period.read",
  "finance.period.close",
  "finance.period.reopen",
];
const actor = (permissions = all) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "user-a", permissions, roles: [] },
  }) as unknown as BankingActorContext;

const month = (year: number, m: number) => {
  const start = `${year}-${String(m).padStart(2, "0")}-01`;
  const end = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
  return { start, end };
};
function fakes(
  options: { status?: Record<number, string>; blockers?: Partial<PeriodCloseBlockers>; calendar?: string } = {},
) {
  const calendar = {
    id: "cal-2026",
    company_id: company,
    year: 2026,
    period_start: "2026-07-01",
    period_end: "2027-06-30",
    status: (options.calendar ?? "active") as "active",
    version: 1,
  };
  const periods = Array.from({ length: 12 }, (_, index) => {
    const { start, end } = month(index < 6 ? 2026 : 2027, ((index + 6) % 12) + 1);
    return {
      id: `p-${index + 1}`,
      company_id: company,
      fiscal_calendar_id: calendar.id,
      period_number: index + 1,
      period_start: start,
      period_end: end,
      status: (options.status?.[index + 1] ?? "open") as "open",
      version: 2,
    };
  });
  const changes: Record<string, unknown>[] = [];
  const blockers: PeriodCloseBlockers = {
    unbalanced_journals: 0,
    draft_journals: [],
    bank_payments: [],
    bank_receipts: [],
    pending_events: 0,
    ...options.blockers,
  };
  const sources = {
    calendars: {
      list: async () => ({ items: [calendar], next_cursor: null }),
      detail: async () => ({ calendar, periods, history: [], history_has_more: false }),
    },
    periods: {
      async change(_c: unknown, calendarId: string, input: { periods: { id: string }[]; status: string }) {
        changes.push({ calendarId, ...input });
        const period = periods.find((entry) => entry.id === input.periods[0]!.id)!;
        period.status = input.status as "open";
        period.version += 1;
      },
      assistantCloseBlockers: async () => blockers,
    },
  };
  return { sources, changes, periods };
}
type Fake = ReturnType<typeof fakes>;

async function run(
  fake: Fake,
  id: string,
  identifier: string,
  replies: string[] = [],
  context = actor(),
  fields?: Record<string, string>,
) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: { sources: fake.sources as unknown as ActionSources, context, company, today: async () => "2026-12-09" },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const definition = actionDefinition(id)!;
  let answer: AssistantAnswer = await startAction(runtime, definition, { identifier, ...(fields ? { fields } : {}) });
  for (const text of replies) {
    const pending = (await store.open(runtime.owner, conversationId))!;
    answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}
const text = (answer: AssistantAnswer) => JSON.stringify(answer);

describe("what people ask for (A6)", () => {
  const step = (said: string) => {
    const matched = matchStepRequest(said);
    return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
  };
  it("reads closing, locking and reopening a month", () => {
    expect(step("close November 2026")).toEqual(["fiscal-period.soft-close", { identifier: "November 2026" }]);
    expect(step("soft close the period for November 2026")?.[0]).toBe("fiscal-period.soft-close");
    expect(step("close the books for last month")).toEqual(["fiscal-period.soft-close", { identifier: "last month" }]);
    expect(step("lock November 2026 because the audit is done")).toEqual([
      "fiscal-period.lock",
      { identifier: "November 2026", fields: { reason: "the audit is done" } },
    ]);
    expect(step("hard close period 5")).toEqual(["fiscal-period.lock", { identifier: "period 5" }]);
    expect(step("reopen November 2026")?.[0]).toBe("fiscal-period.reopen");
    expect(step("open the period for November 2026")?.[0]).toBe("fiscal-period.reopen");
    // Other modules' "close", "lock" and "open" stay theirs.
    expect(step("open November 2026")?.[0]).not.toBe("fiscal-period.reopen");
    expect(step("lock attendance for November 2026")?.[0]).not.toMatch(/^fiscal-period/);
    expect(step("close SO-001")?.[0] ?? "").not.toMatch(/^fiscal-period/);
  });
});

describe("closing a period", () => {
  it("soft-closes an open month after Finance's close check, with what it stops", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "fiscal-period.soft-close", "November 2026", ["skip"]);
    expect(text(answer)).toContain("Nothing blocks it");
    expect(text(answer)).toContain("FY2026-27 period 5 · November 2026");
    expect(text(answer)).toMatch(/stops anything dated in this month from being posted/);
    expect(fake.changes[0]).toEqual({
      calendarId: "cal-2026",
      company_id: company,
      periods: [{ id: "p-5", expected_version: 2 }],
      status: "soft_close",
      reason: "Soft-closed from the Nexora assistant.",
      confirm_locked_reopen: false,
    });
    expect(done).toMatchObject({ state: "completed" });
    expect(done!.message).toMatch(/^Soft-closed fiscal period November 2026 \(FY2026-27 period 5, soft-closed\)/);
    expect(done!.offers?.map((offer) => offer.value)).toEqual([
      "lock fiscal period November 2026",
      "reopen fiscal period November 2026",
    ]);
  });

  it("says what blocks closing before anything is sent", async () => {
    const fake = fakes({ blockers: { bank_payments: ["BP-2026-00000323"], draft_journals: ["JE-1", "JE-2"] } });
    const { done } = await run(fake, "fiscal-period.soft-close", "December 2026", ["skip"]);
    expect(text(done as never)).toMatch(
      /It can't be closed yet: draft journals JE-1, JE-2 are dated in it; bank payments BP-2026-00000323 are submitted or approved but not posted/,
    );
    expect(fake.changes).toHaveLength(0);
  });

  it("locks a soft-closed month with a reason; an open one is soft-closed first", async () => {
    const fake = fakes({ status: { 5: "soft_close" } });
    const { answer, done } = await run(fake, "fiscal-period.lock", "November 2026", ["year-end audit complete"]);
    expect(text(answer)).toMatch(/can't be undone/);
    expect(fake.changes[0]).toMatchObject({ status: "closed", reason: "year-end audit complete" });
    expect(done!.message).toMatch(/^Locked fiscal period November 2026/);
    const open = await run(fakes(), "fiscal-period.lock", "October 2026");
    expect(open.answer).toMatchObject({ status: "help", message: expect.stringMatching(/October 2026 is open/) });
  });
});

describe("reopening a period", () => {
  it("reopens a soft-closed month with a reason", async () => {
    const fake = fakes({ status: { 5: "soft_close" } });
    const { done } = await run(fake, "fiscal-period.reopen", "November 2026", ["late supplier bill"]);
    expect(fake.changes[0]).toMatchObject({
      status: "open",
      reason: "late supplier bill",
      confirm_locked_reopen: false,
    });
    expect(done!.message).toMatch(/^Reopened fiscal period November 2026 \(FY2026-27 period 5, open\)/);
  });

  it("never reopens a locked month from the chat", async () => {
    const fake = fakes({ status: { 5: "closed" } });
    const { answer } = await run(fake, "fiscal-period.reopen", "November 2026");
    expect(answer).toMatchObject({
      status: "help",
      message: expect.stringMatching(
        /November 2026 is locked\. Reopening a locked period needs a Super Admin's confirmation/,
      ),
    });
    expect(fake.changes).toHaveLength(0);
  });
});

describe("refusals", () => {
  it("names what is missing", async () => {
    const none = await run(fakes(), "fiscal-period.soft-close", "March 2030");
    expect(none.answer).toMatchObject({
      message: expect.stringMatching(/couldn't find a fiscal period for "March 2030"/),
    });
    const inactive = await run(fakes({ calendar: "closed" }), "fiscal-period.soft-close", "November 2026");
    expect(inactive.answer).toMatchObject({ message: expect.stringMatching(/FY2026-27 is closed/) });
    const denied = await run(
      fakes(),
      "fiscal-period.reopen",
      "November 2026",
      [],
      actor(all.filter((p) => p !== "finance.period.reopen")),
    );
    expect(denied.answer).toMatchObject({ status: "help" });
  });
});
