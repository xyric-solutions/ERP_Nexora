import { describe, expect, it } from "vitest";
import {
  assistantAnswerSchema,
  hrLifecycleCaseActionSchema,
  hrLifecycleCaseQuerySchema,
  type AssistantAnswer,
  type HrLifecycleCaseRecord,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import {
  matchActionRequest,
  matchResumeRequest,
  matchStepRequest,
} from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H10): employee lifecycle cases from the chat — onboarding and exit clearance with
 * HR's checklists, probation reviews, resignations and terminations — each decided by a separate
 * HR officer, and completing an approved exit; and the open-case questions. All private.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f94";
const today = "2026-12-04";
const everything = ["hr.employment_history.read", "hr.employment_lifecycle.action", "hr.employment_lifecycle.approve"];
const actor = (userId = "maker", granted = everything, extra: Record<string, string> = {}): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
    ...extra,
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
type Row = Record<string, unknown>;

const people = [
  { relationship: "rel-111", employee: "e-111", number: "EMP-111", name: "Ali Raza", from: "2026-01-01", user: null },
  { relationship: "rel-112", employee: "e-112", number: "EMP-112", name: "Sara Khan", from: "2026-06-01", user: null },
  {
    relationship: "rel-113",
    employee: "e-113",
    number: "EMP-113",
    name: "Omar Shah",
    from: "2025-03-01",
    user: "omar",
  },
  { relationship: "rel-114", employee: "e-114", number: "EMP-114", name: "Hina Noor", from: "2026-12-01", user: null },
];
const checklistIds = {
  onboarding: ["identity", "employment", "access", "equipment", "payroll"],
  clearance: ["assets", "access", "finance", "knowledge", "hr"],
};
const prefixes: Record<string, string> = {
  onboarding: "ONB",
  probation: "PRB",
  resignation: "RSG",
  termination: "TRM",
  clearance: "CLR",
  settlement: "STL",
};

/** HR's lifecycle cases in memory, with the rules lifecycle-cases.ts enforces. */
function fakeLifecycle() {
  const calls: Row[] = [];
  const cases: Row[] = [];
  const status: Record<string, string> = {
    "e-111": "probation",
    "e-112": "probation",
    "e-113": "confirmed",
    "e-114": "probation",
  };
  const ended = new Set<string>();
  const accounts = new Set<string>(["e-111"]);
  const counters: Record<string, number> = {};
  let next = 0;
  const has = (context: BankingActorContext, permission: string) => context.actor.permissions.includes(permission);
  const person = (relationship: unknown) => people.find((entry) => entry.relationship === relationship)!;
  const self = (context: BankingActorContext, row: Row) => person(row.relationship_id).user === context.actor.userId;
  const independent = (context: BankingActorContext, row: Row) => {
    const makers =
      row.state === "rejected"
        ? [row.created_by, row.submitted_by]
        : [row.created_by, row.updated_by, row.submitted_by];
    return !makers.includes(context.actor.userId) && !self(context, row);
  };
  const allowed = (context: BankingActorContext, row: Row) => {
    const actions: string[] = [];
    if (has(context, "hr.employment_lifecycle.action")) {
      if (row.state === "draft") actions.push("edit", "submit", "cancel");
      if (row.state === "approved" && ["resignation", "termination"].includes(String(row.kind)) && !self(context, row))
        actions.push("apply_exit");
    }
    if (
      (row.state === "submitted" || row.state === "rejected") &&
      has(context, "hr.employment_lifecycle.approve") &&
      independent(context, row)
    )
      actions.push(...(row.state === "submitted" ? ["approve", "reject", "return"] : ["approve"]));
    return actions;
  };
  const record = (context: BankingActorContext, row: Row): HrLifecycleCaseRecord => {
    const who = person(row.relationship_id);
    return {
      financial_corrections: null,
      country_sources: [],
      void_requests: [],
      void_blockers: [],
      payroll_links: [],
      can_prepare_payroll: false,
      id: String(row.id),
      code: String(row.code),
      kind: String(row.kind),
      relationship_id: who.relationship,
      employee_id: who.employee,
      employee_number: who.number,
      employee_name: who.name,
      state: String(row.state),
      version: Number(row.version),
      terms: row.terms as HrLifecycleCaseRecord["terms"],
      evidence: (row.evidence as Record<string, unknown>) ?? {},
      created_by: String(row.created_by),
      updated_by: String(row.updated_by),
      submitted_by: (row.submitted_by as string | null) ?? null,
      decided_by: (row.decided_by as string | null) ?? null,
      updated_at: "2026-12-04T10:00:00Z",
      allowed_actions: allowed(context, row),
    };
  };
  const live = (row: Row) => !["cancelled", "rejected"].includes(String(row.state));

  const hr = {
    getLifecycleCaseWorkspace: async (context: BankingActorContext, input: Row) => {
      const q = hrLifecycleCaseQuerySchema.parse(input);
      if (!has(context, "hr.employment_history.read"))
        throw fail(403, "Current company-scoped Lifecycle permission is required.");
      const wanted = q.search.toLowerCase();
      const items = cases
        .filter((row) =>
          q.section === "offboarding"
            ? ["resignation", "termination"].includes(String(row.kind))
            : row.kind === q.section,
        )
        .filter((row) =>
          q.state !== "all"
            ? row.state === q.state
            : q.section === "settlement" || q.section === "offboarding" || row.state !== "cancelled",
        )
        .filter((row) => {
          const who = person(row.relationship_id);
          return `${who.number} ${who.name} ${String(row.state)} ${JSON.stringify(row.terms)}`
            .toLowerCase()
            .includes(wanted);
        })
        .map((row) => record(context, row));
      const relationships = people
        .filter((entry) => !ended.has(entry.relationship))
        .filter((entry) => `${entry.number} ${entry.name}`.toLowerCase().includes(wanted))
        .map((entry) => ({
          id: entry.relationship,
          employee_id: entry.employee,
          label: `${entry.number} · ${entry.name} · REL-${entry.number.slice(4)}`,
          status: "active",
          policy_id: "policy-1",
        }));
      return {
        payroll_components: [],
        company_id: company,
        section: q.section,
        items: items.slice(q.offset, q.offset + q.limit),
        total: items.length,
        limit: q.limit,
        offset: q.offset,
        can_create: has(context, "hr.employment_lifecycle.action") && q.section !== "offboarding",
        relationships,
        offers:
          q.section === "onboarding"
            ? relationships
                .filter(
                  (entry) =>
                    entry.id === "rel-114" &&
                    !cases.some((row) => row.kind === "onboarding" && row.relationship_id === entry.id && live(row)),
                )
                .map((entry) => ({
                  relationship_id: entry.id,
                  employee_id: entry.employee_id,
                  employee_name: "EMP-114 · Hina Noor",
                  offer_id: "offer-1",
                  hired_on: "2026-12-01",
                }))
            : [],
        exits: cases
          .filter((row) => ["resignation", "termination"].includes(String(row.kind)) && row.state === "approved")
          .map((row) => record(context, row)),
        currencies: [],
        history: [],
        truncated: false,
      };
    },
    actOnLifecycleCase: async (context: BankingActorContext, input: Row, key: string) => {
      const checked = hrLifecycleCaseActionSchema.parse(input) as Row;
      calls.push(checked);
      if (context.impersonationRequestId) throw fail(403, "Impersonated sessions cannot change lifecycle cases.");
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw fail(400, "Use a valid idempotency key.");
      const act = String(checked.action);
      const needed = ["approve", "reject", "return"].includes(act)
        ? "hr.employment_lifecycle.approve"
        : "hr.employment_lifecycle.action";
      if (!has(context, needed)) throw fail(403, "Current company-scoped Lifecycle permission is required.");
      const old = checked.id ? cases.find((row) => row.id === checked.id) : undefined;
      if (Number(old?.version ?? 0) !== checked.expected_version)
        throw fail(409, "The case changed. Refresh and review the current version.");
      const terms = (act === "save" ? checked.terms : old!.terms) as Row;
      let parent: Row | undefined;
      if (terms.kind === "clearance") {
        parent = cases.find((row) => row.id === terms.exit_case_id);
        if (!parent || parent.state !== "approved") throw fail(409, "Choose an approved exit case.");
      }
      const relationship = (parent?.relationship_id ?? terms.relationship_id) as string;
      const who = person(relationship);
      if (terms.kind === "onboarding" || terms.kind === "clearance") {
        const ids = (terms.tasks as Row[]).map((task) => task.id);
        if (ids.length !== 5 || checklistIds[terms.kind].some((id) => !ids.includes(id)))
          throw fail(409, "Use every required checklist task; no mandatory control can be removed.");
      }
      if (
        terms.kind === "probation" &&
        terms.recommendation === "extend" &&
        (!terms.extension_until || String(terms.extension_until) <= String(terms.effective_date))
      )
        throw fail(409, "An extension needs a new end date after the review date.");
      if ((terms.kind === "resignation" || terms.kind === "termination") && String(terms.last_working_date) < who.from)
        throw fail(409, "The last working date cannot precede employment.");
      if (act === "save") {
        if (old && old.state !== "draft") throw fail(409, "Only draft cases can be edited.");
        if (!old) {
          const exit = ["resignation", "termination"];
          const clash = cases.find(
            (row) =>
              live(row) &&
              row.state !== "closed" &&
              ((terms.kind === "onboarding" && row.kind === "onboarding" && row.relationship_id === relationship) ||
                (exit.includes(String(terms.kind)) &&
                  exit.includes(String(row.kind)) &&
                  row.relationship_id === relationship) ||
                (terms.kind === "clearance" &&
                  row.kind === "clearance" &&
                  (row.terms as Row).exit_case_id === terms.exit_case_id)),
          );
          if (clash)
            throw fail(
              409,
              "The case conflicts with approved employment, immutable history, required evidence or an existing lifecycle case. Refresh and review.",
            );
          const kind = String(terms.kind);
          counters[kind] = (counters[kind] ?? 0) + 1;
          const row: Row = {
            id: `lifecycle-case-${++next}`,
            code: `${prefixes[kind]}-${String(counters[kind]).padStart(3, "0")}`,
            kind,
            relationship_id: relationship,
            state: "draft",
            version: 1,
            terms,
            created_by: context.actor.userId,
            updated_by: context.actor.userId,
            submitted_by: null,
            decided_by: null,
          };
          cases.push(row);
          return {
            id: row.id,
            company_id: company,
            status: "draft",
            version: 1,
            audit_event_id: "audit",
            replayed: false,
          };
        }
        Object.assign(old, { terms, version: Number(old.version) + 1, updated_by: context.actor.userId });
        return {
          id: old.id,
          company_id: company,
          status: old.state,
          version: old.version,
          audit_event_id: "audit",
          replayed: false,
        };
      }
      if (!allowed(context, old!).includes(act))
        throw fail(403, "This action is unavailable for the current actor or case state.");
      const tasks = (terms.tasks as Row[] | undefined) ?? [];
      if (["submit", "approve"].includes(act) && tasks.some((task) => !task.complete))
        throw fail(409, "Mark every checklist item done before submitting.");
      if (["submit", "approve"].includes(act) && terms.kind === "clearance" && accounts.has(who.employee))
        throw fail(
          409,
          "Deactivate the departing employee’s linked account through Security before approving exit clearance. Recording a checklist note does not revoke access.",
        );
      if (act === "approve" && terms.kind === "probation") {
        if (String(terms.effective_date) > today)
          throw fail(409, "Approve the probation decision on or after its effective date.");
        if (terms.recommendation === "confirm") status[who.employee] = "confirmed";
      }
      if (act === "apply_exit") {
        if (String(terms.last_working_date) > today) throw fail(409, "The approved last working date has not arrived.");
        const children = cases.filter(
          (row) =>
            row.state === "approved" &&
            ["clearance", "settlement"].includes(String(row.kind)) &&
            (row.terms as Row).exit_case_id === old!.id,
        );
        if (children.length !== 2)
          throw fail(409, "Approve this exit’s clearance and final settlement statement before offboarding.");
        status[who.employee] = terms.kind === "resignation" ? "resigned" : "terminated";
        ended.add(relationship);
      }
      const state = {
        submit: "submitted",
        approve: "approved",
        reject: "rejected",
        return: "draft",
        cancel: "cancelled",
        apply_exit: "closed",
      }[act]!;
      Object.assign(old!, {
        state,
        version: Number(old!.version) + 1,
        updated_by: context.actor.userId,
        ...(act === "submit" ? { submitted_by: context.actor.userId } : {}),
        ...(act === "approve" || act === "reject" ? { decided_by: context.actor.userId } : {}),
      });
      return {
        id: old!.id,
        company_id: company,
        status: state,
        version: old!.version,
        audit_event_id: "audit",
        replayed: false,
      };
    },
  };
  /** A final settlement statement, approved on its own screen (H11 keeps it read-only). */
  const approveSettlement = (exit: string) => {
    const parent = cases.find((row) => row.code === exit)!;
    cases.push({
      id: `lifecycle-case-${++next}`,
      code: `STL-00${next}`,
      kind: "settlement",
      relationship_id: parent.relationship_id,
      state: "approved",
      version: 3,
      terms: { kind: "settlement", exit_case_id: parent.id, currency: "PKR", lines: [], notes: "" },
      created_by: "payroll",
      updated_by: "payroll",
      submitted_by: "payroll",
      decided_by: "finance",
    });
  };
  const byCode = (code: string) => cases.find((row) => row.code === code)!;
  return { hr, calls, cases, status, accounts, ended, approveSettlement, byCode };
}
type Fake = ReturnType<typeof fakeLifecycle>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.hr)) stores.set(fake.hr, new MemoryActions());
  return {
    action: {
      sources: { people: fake.hr } as unknown as ActionSources,
      context,
      company,
      today: async () => today,
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(fake.hr)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const made = matchActionRequest(text);
  if (made?.request) return { definition: made.definition, request: made.request };
  throw new Error(`Not recognised: ${text}`);
}
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = recognise(text);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, found.definition, found.request);
  for (const reply of replies) {
    const open = await runtime.store.open(runtime.owner, conversationId);
    if (!open) break;
    last = await continueAction(runtime, found.definition, open, reply);
  }
  return { definition: found.definition, answer: last };
}
async function run(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const started = await say(runtime, text, replies);
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result ?? done)).toBe("completed");
  return { ...started, pending, done };
}
const refusal = async (runtime: ActionRuntime, text: string) => {
  const found = recognise(text);
  return help(await startAction(runtime, found.definition, found.request)).message;
};
const summaryOf = (answer: AssistantAnswer) => JSON.stringify(action(answer).summary);
const maker = (fake: Fake) => runtimeFor(fake, actor("maker"));
const checker = (fake: Fake) => runtimeFor(fake, actor("checker"));

describe("lifecycle phrasing (H10)", () => {
  it.each([
    ["start onboarding for EMP-111", "hr-onboarding.create"],
    ["create an onboarding case for Ali Raza", "hr-onboarding.create"],
    ["create a probation review for EMP-111", "hr-probation.create"],
    ["record a resignation for EMP-111", "hr-resignation.create"],
    ["EMP-111 has resigned", "hr-resignation.create"],
    ["create a termination for EMP-112", "hr-termination.create"],
    ["open exit clearance for RSG-001", "hr-clearance.create"],
    ["mark the tasks of ONB-001 done", "hr-onboarding.tasks"],
    ["update the checklist of exit clearance CLR-001", "hr-clearance.tasks"],
    ["complete the clearance checklist for EMP-111", "hr-clearance.tasks"],
    ["submit onboarding case ONB-001", "hr-onboarding.submit"],
    ["approve PRB-002", "hr-probation.approve"],
    ["reject probation review PRB-002 because not ready", "hr-probation.reject"],
    ["return RSG-001", "hr-resignation.return"],
    ["delete onboarding ONB-003", "hr-onboarding.cancel"],
    ["complete the exit of resignation RSG-001", "hr-resignation.apply_exit"],
    ["offboard EMP-111", "hr-resignation.apply_exit"],
    ["close termination TRM-002", "hr-termination.apply_exit"],
  ])("%s → %s", (text, id) => {
    expect(recognise(text).definition.id).toBe(id);
  });

  it("reads what was said, and leaves hiring, leavers and other steps alone", () => {
    expect(recognise("record a resignation for EMP-111, last working day 31 Dec 2026").request).toEqual({
      fields: { employee: "EMP-111", last_working_date: "31 Dec 2026" },
    });
    expect(recognise("reject probation review PRB-002 because not ready").request).toEqual({
      identifier: "PRB-002",
      fields: { reason: "not ready" },
    });
    expect(recognise("onboard Ali Raza").definition.id).toBe("employee.create");
    expect(recognise("approve salary SLA-001").definition.id).toBe("salary.approve");
    expect(recognise("approve ADJ-001").definition.id).toBe("hr-payroll-adjustment.approve");
    expect(matchActionRequest("who resigned last month")).toBeUndefined();
    // "Complete the exit of RSG-001" is the step, not "carry on with RSG-001"; "continue RSG-001" still is.
    expect(matchResumeRequest("complete the exit of resignation RSG-001")).toBeUndefined();
    expect(matchResumeRequest("continue RSG-001")).toEqual({ record: "hr-resignation", identifier: "RSG-001" });
  });

  it("keeps lifecycle cases private", () => {
    for (const text of [
      "start onboarding for Ali Raza",
      "Ali Raza resigned",
      "approve PRB-002",
      "pending onboarding",
      "pending probation reviews",
      "pending exits",
      "who is leaving?",
      "complete the exit of RSG-001",
    ])
      expect(aboutPeople(text), text).toBe(true);
  });
});

describe("onboarding (H10)", () => {
  it("opens a case with HR's checklist, ticks its tasks, and a separate officer approves it", async () => {
    const fake = fakeLifecycle();
    const made = await run(maker(fake), "start onboarding for EMP-114", ["skip", "skip"]);
    expect(made.done.message).toContain("ONB-001");
    expect(fake.calls.at(-1)).toMatchObject({
      action: "save",
      id: null,
      expected_version: 0,
      terms: {
        kind: "onboarding",
        relationship_id: "rel-114",
        due_date: today,
        notes: "",
        tasks: [
          { id: "identity", title: "Identity and employee documents", complete: false, evidence: "" },
          { id: "employment", complete: false },
          { id: "access", complete: false },
          { id: "equipment", complete: false },
          { id: "payroll", complete: false },
        ],
      },
    });
    // One open onboarding case per employee.
    const again = await say(maker(fake), "start onboarding for EMP-114", ["skip", "skip"]);
    expect(action(again.answer).note).toContain("already has an onboarding case ONB-001");
    // Submitted only once every task is done.
    expect(await refusal(maker(fake), "submit ONB-001")).toContain("checklist is 0 of 5 done");
    const one = await say(maker(fake), "mark the tasks of ONB-001 done");
    expect(action(one.answer).choices?.map((choice) => choice.label)).toEqual([
      "Identity and employee documents",
      "Employment contract and joining records",
      "System and workspace access",
      "Equipment and workplace ready",
      "Payroll and bank details set up",
      "All of them",
    ]);
    await run(maker(fake), "mark the tasks of ONB-001 done", ["Identity and employee documents", "CNIC copy filed"]);
    expect(fake.calls.at(-1)).toMatchObject({ action: "save", id: "lifecycle-case-1", expected_version: 1 });
    expect((fake.byCode("ONB-001").terms as { tasks: { complete: boolean; evidence: string }[] }).tasks[0]).toEqual({
      id: "identity",
      title: "Identity and employee documents",
      complete: true,
      evidence: "CNIC copy filed",
    });
    const rest = await say(maker(fake), "update the checklist of onboarding case ONB-001");
    expect(action(rest.answer).choices?.map((choice) => choice.label)).not.toContain("Identity and employee documents");
    await run(maker(fake), "update the checklist of onboarding case ONB-001", ["All of them", "skip"]);
    expect(await refusal(maker(fake), "mark the tasks of ONB-001 done")).toContain(
      "Every checklist task of ONB-001 is done",
    );
    await run(maker(fake), "submit ONB-001");
    expect(await refusal(maker(fake), "approve ONB-001")).toContain("separate HR officer");
    await run(checker(fake), "approve ONB-001", ["skip"]);
    expect(fake.byCode("ONB-001")).toMatchObject({ state: "approved", decided_by: "checker" });
  });

  it("deletes a draft, which HR keeps for its audit trail", async () => {
    const fake = fakeLifecycle();
    await run(maker(fake), "create an onboarding case for Sara Khan", ["skip", "skip"]);
    const deleted = await run(maker(fake), "delete onboarding ONB-001", ["skip"]);
    expect(deleted.done.message).toContain("ONB-001");
    expect(fake.byCode("ONB-001").state).toBe("cancelled");
    expect(await refusal(maker(fake), "submit ONB-001")).toContain("ONB-001");
  });
});

describe("probation reviews (H10)", () => {
  it("extends probation to a later date, or confirms the employee once the review date comes", async () => {
    const fake = fakeLifecycle();
    const extended = await say(maker(fake), "create a probation review for EMP-112", [
      "2026-12-04",
      "Extend probation",
      "2026-12-01",
      "skip",
      "skip",
    ]);
    expect(action(extended.answer).note).toContain("The extension must end after the review date (4 Dec 2026).");
    await run(maker(fake), "create a probation review for EMP-112", [
      "2026-12-04",
      "Extend probation",
      "2027-03-01",
      "4",
      "Needs more time on the new line",
    ]);
    expect(fake.calls.at(-1)).toMatchObject({
      terms: {
        kind: "probation",
        relationship_id: "rel-112",
        effective_date: today,
        recommendation: "extend",
        extension_until: "2027-03-01",
        rating: 4,
        summary: "Needs more time on the new line",
      },
    });
    // A confirmation reviewed in the future is approved on or after that date.
    await run(maker(fake), "create a probation review for EMP-111", [
      "2026-12-20",
      "Confirm employment",
      "skip",
      "skip",
    ]);
    expect(fake.calls.at(-1)).toMatchObject({
      terms: { recommendation: "confirm", extension_until: null, rating: 3, effective_date: "2026-12-20" },
    });
    await run(maker(fake), "submit PRB-002");
    expect(await refusal(checker(fake), "approve PRB-002")).toContain("on or after its review date, 20 Dec 2026");
    await run(maker(fake), "create a probation review for EMP-113", ["skip", "Confirm employment", "skip", "skip"]);
    await run(maker(fake), "submit PRB-003");
    // The employee never decides their own review.
    expect(await refusal(runtimeFor(fake, actor("omar")), "approve PRB-003")).toContain("not the employee");
    await run(checker(fake), "approve PRB-003", ["skip"]);
    expect(fake.status["e-113"]).toBe("confirmed");
  });
});

describe("exits: resignation, clearance and completing the exit (H10)", () => {
  it("records a resignation, decides it, clears the exit and ends the employment", async () => {
    const fake = fakeLifecycle();
    const made = await run(maker(fake), "EMP-111 has resigned, last working day 3 Dec 2026", ["RL-2026-14", "skip"]);
    expect(made.done.message).toContain("RSG-001");
    expect(fake.calls.at(-1)).toMatchObject({
      terms: {
        kind: "resignation",
        relationship_id: "rel-111",
        last_working_date: "2026-12-03",
        notice_reference: "RL-2026-14",
        summary: "",
      },
    });
    // One open exit per employee, resignation or termination.
    const twice = await say(maker(fake), "create a termination for EMP-111", ["2026-12-31", "TN-1", "skip"]);
    expect(action(twice.answer).note).toContain("already has a resignation RSG-001");
    await run(maker(fake), "submit RSG-001");
    await run(checker(fake), "reject RSG-001 because the letter is unsigned");
    expect(fake.calls.at(-1)).toMatchObject({ action: "reject", reason: "the letter is unsigned" });
    // A rejected case may be approved again by a separate officer.
    await run(checker(fake), "approve RSG-001", ["Signed letter received"]);
    expect(fake.byCode("RSG-001").state).toBe("approved");

    // Completing the exit needs the approved clearance and final settlement.
    expect(await refusal(maker(fake), "complete the exit of RSG-001")).toBe(
      "Before completing RSG-001, HR needs its exit clearance and its final settlement statement (HR › Employee Lifecycle) approved.",
    );
    await run(maker(fake), "open exit clearance for RSG-001", ["skip"]);
    expect(fake.calls.at(-1)).toMatchObject({
      terms: { kind: "clearance", exit_case_id: "lifecycle-case-1", notes: "" },
    });
    await run(maker(fake), "complete the clearance checklist for CLR-001", ["All of them", "Handover signed"]);
    // HR refuses while the employee's user account is still active.
    const blocked = await say(maker(fake), "submit exit clearance CLR-001");
    const pending = action(blocked.answer);
    const refused = await confirmAction(maker(fake), blocked.definition, pending.id, pending.version);
    expect(JSON.stringify(refused)).toContain("Deactivate the departing employee");
    fake.accounts.delete("e-111");
    await run(maker(fake), "submit exit clearance CLR-001");
    await run(checker(fake), "approve exit clearance CLR-001", ["skip"]);
    expect(await refusal(maker(fake), "complete the exit of RSG-001")).toContain("its final settlement statement");
    fake.approveSettlement("RSG-001");
    const exit = await say(maker(fake), "complete the exit of resignation RSG-001", ["skip"]);
    expect(summaryOf(exit.answer)).toContain("Last working day");
    expect(action(exit.answer).prompt).toContain("This ends the employment on the last working day");
    await run(maker(fake), "complete the exit of resignation RSG-001", ["skip"]);
    expect(fake.byCode("RSG-001").state).toBe("closed");
    expect(fake.status["e-111"]).toBe("resigned");
  });

  it("waits for the last working day, and finds a termination when the employee is named", async () => {
    const fake = fakeLifecycle();
    await run(maker(fake), "create a termination for EMP-112", ["2026-12-31", "TN-2026-7", "Misconduct"]);
    await run(maker(fake), "submit TRM-001");
    await run(checker(fake), "approve TRM-001", ["skip"]);
    // "Offboard EMP-112" names no kind: the employee's termination is found.
    expect(await refusal(maker(fake), "offboard EMP-112")).toBe(
      "TRM-001 can be completed on or after the last working day, 31 Dec 2026.",
    );
    expect(await refusal(maker(fake), "return TRM-001")).toContain("TRM-001");
  });

  it("needs an approved exit before clearance, the lifecycle permissions, and never while impersonating", async () => {
    const fake = fakeLifecycle();
    expect(await refusal(maker(fake), "open exit clearance for EMP-111")).toContain(
      "there is none yet. Record one first",
    );
    const reader = runtimeFor(fake, actor("reader", ["hr.employment_history.read"]));
    expect(await refusal(reader, "start onboarding for EMP-114")).toContain("permission to create onboarding cases");
    const impersonating = runtimeFor(fake, actor("maker", everything, { impersonationRequestId: "imp-1" }));
    expect(await refusal(impersonating, "start onboarding for EMP-114")).toContain("impersonating");
  });
});

describe("lifecycle questions (H10)", () => {
  const ask = async (fake: Fake, question: string, context = actor("reader")) => {
    const sources = {
      clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
      people: { ...fake.hr, listEmployees: async () => ({ items: [], total: 0 }) },
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, context, { company_id: company, question });
    assistantAnswerSchema.parse(answer);
    if (answer.status !== "answered") throw new Error(JSON.stringify(answer));
    return answer;
  };

  it("lists open onboarding, probation reviews and exits", async () => {
    const fake = fakeLifecycle();
    expect((await ask(fake, "pending onboarding")).summary).toBe(
      "No onboarding case is open. 1 new hire has no onboarding case yet: EMP-114 · Hina Noor.",
    );
    await run(maker(fake), "start onboarding for EMP-114", ["2026-12-10", "skip"]);
    await run(maker(fake), "mark the tasks of ONB-001 done", ["Identity and employee documents", "skip"]);
    const onboarding = await ask(fake, "show open onboarding cases");
    expect(onboarding.summary).toBe("1 onboarding case is open: 1 draft.");
    expect(onboarding.table?.rows).toEqual([["ONB-001", "EMP-114 Hina Noor", "10 Dec 2026", "1 of 5 done", "Draft"]]);
    expect(onboarding.evidence[0]).toMatchObject({ source: "hr-onboarding", label: "ONB-001" });

    expect((await ask(fake, "pending probation reviews")).summary).toContain("No probation review is waiting");
    await run(maker(fake), "create a probation review for EMP-112", ["skip", "Confirm employment", "skip", "skip"]);
    await run(maker(fake), "submit PRB-001");
    const probation = await ask(fake, "probation reviews due");
    expect(probation.summary).toBe("1 probation review is waiting: 1 waiting for approval.");
    expect(probation.table?.rows).toEqual([
      ["PRB-001", "EMP-112 Sara Khan", "4 Dec 2026", "Confirm", "Waiting for approval"],
    ]);

    await run(maker(fake), "record a resignation for EMP-111", ["2026-12-03", "RL-1", "skip"]);
    await run(maker(fake), "submit RSG-001");
    await run(checker(fake), "approve RSG-001", ["skip"]);
    await run(maker(fake), "create a termination for EMP-113", ["2026-12-31", "TN-1", "skip"]);
    const exits = await ask(fake, "who is leaving?");
    expect(exits.summary).toBe(
      '2 exits are open: 1 draft, 1 approved. Approved exits are completed (employment ended) once their clearance and final settlement are approved: ask "complete the exit of RSG-001".',
    );
    expect(exits.table?.rows).toEqual([
      ["RSG-001", "EMP-111 Ali Raza", "Resignation", "3 Dec 2026", "Approved", "Not opened"],
      ["TRM-001", "EMP-113 Omar Shah", "Termination", "31 Dec 2026", "Draft", "—"],
    ]);
    await run(maker(fake), "open exit clearance for RSG-001", ["skip"]);
    expect((await ask(fake, "pending exits")).table?.rows[0]?.[5]).toBe("CLR-001 · Draft");
  });

  it("needs the employment history permission", async () => {
    expect((await ask(fakeLifecycle(), "pending exits", actor("reader", []))).summary).toContain(
      "hr.employment_history.read",
    );
  });
});
