import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assistantAnswerSchema,
  createHrShiftAllocationRequestSchema,
  createHrShiftRequestSchema,
  updateHrShiftRequestSchema,
  type AssistantAnswer,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { parseMonth } from "../../server/api/src/modules/assistant/actions/hr-attendance.js";
import { parseOffDays } from "../../server/api/src/modules/assistant/actions/hr-shifts.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H7): attendance from the chat — corrections and overtime requests (draft → the
 * reporting manager → HR), the monthly close (open → process → lock by someone else),
 * shifts (created, changed while unused, deactivated) and shift assignments (replaced
 * explicitly, ended or cancelled), and "who is absent, late or on leave". All private.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f71";
const today = "2026-12-04";
const everything = [
  "hr.employee.read",
  ...["read", "create", "submit", "cancel", "manager_approve", "manager_reject", "hr_approve", "hr_reject"].flatMap(
    (verb) => [`hr.attendance.correction.${verb}`, `hr.attendance.overtime.${verb}`],
  ),
  "hr.attendance.period.read",
  "hr.attendance.period.manage",
  "hr.attendance.period.lock",
  "hr.attendance.shift.read",
  "hr.attendance.shift.manage",
];
const actor = (userId = "clerk", granted = everything): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Row = Record<string, unknown>;

const staff = [
  { id: "e-1", employee_number: "EMP-001", display_name: "Ali Raza", status: "active", manager: "manager" },
  { id: "e-2", employee_number: "EMP-002", display_name: "Sara Khan", status: "active", manager: null },
];

/** HR's attendance, shifts and assignments in memory, with the rules HR's repository enforces. */
function fakeHr(options: { rule?: boolean; shifts?: boolean } = {}) {
  const corrections: Row[] = [];
  const overtime: Row[] = [];
  const periods = new Map<string, Row>([
    [
      "2026-10-01",
      {
        id: "p-oct",
        company_id: company,
        month: "2026-10-01",
        state: "locked",
        version: 4,
        opened_by: "clerk",
        submitted_by: "clerk",
        locked_by: "hr",
        locked_at: "2026-11-05T00:00:00Z",
        source_hash: hash("oct"),
        review_hash: hash("oct-review"),
        employee_count: 2,
        exception_count: 0,
        processed_at: "2026-11-04T00:00:00Z",
      },
    ],
  ]);
  const shifts: Row[] =
    options.shifts === false
      ? []
      : [
          {
            id: "s-1",
            company_id: company,
            code: "SHF-001",
            name: "General",
            kind: "fixed",
            status: "active",
            version: 1,
            time_zone: "Asia/Karachi",
            work_location_id: null,
            work_location: null,
            start_minute: 540,
            end_minute: 1020,
            required_work_minutes: 450,
            net_minutes: 450,
            grace_in_minutes: 15,
            grace_out_minutes: 10,
            minimum_present_minutes: 120,
            half_day_minutes: 240,
            overtime_after_minutes: 30,
            weekly_off_days: [0, 6],
            rotation_anchor_date: null,
            configured: true,
            breaks: [{ label: "Lunch", minutes: 30, paid: false }],
          },
        ];
  const allocations: Row[] =
    options.shifts === false
      ? []
      : [
          {
            id: "a-1",
            reference: "SAS-001",
            company_id: company,
            scope: "department",
            scope_id: "dep-1",
            scope_name: "Sales",
            scope_code: "DEPT-001",
            shift_id: "s-1",
            effective_from: "2026-11-01",
            effective_to: null,
            version: 1,
            cancelled: false,
            note: "",
            replaces_assignment_id: null,
            created_at: "2026-10-30T00:00:00Z",
          },
        ];
  const units: Record<string, { id: string; code: string; name: string }[]> = {
    department: [{ id: "dep-1", code: "DEPT-001", name: "Sales" }],
    branch: [{ id: "br-1", code: "BR-001", name: "Lahore Branch" }],
  };
  const state = { exceptions: 2 };
  const calls: string[] = [];
  let next = 100;
  const id = (prefix: string) => `${prefix}-${++next}`;
  const code = (prefix: string, list: unknown[]) => `${prefix}-${String(list.length + 1).padStart(3, "0")}`;
  const who = (context: BankingActorContext) => context.actor.userId;
  const needs = (context: BankingActorContext, permission: string) => {
    if (!context.actor.permissions.includes(permission)) throw fail(403, "You are not permitted to do this.");
  };
  const find = (list: Row[], wanted: string, what: string) => {
    const found = list.find((item) => item.id === wanted);
    if (!found) throw fail(404, `The ${what} is unavailable.`);
    return found;
  };
  const searched = (item: Row, search: string | undefined, keys: string[]) =>
    !search ||
    keys.some((key) =>
      String(item[key] ?? "")
        .toLowerCase()
        .includes(search.toLowerCase()),
    );
  const person = (employee: string) => {
    const found = staff.find((entry) => entry.id === employee);
    if (!found) throw fail(404, "The employee is unavailable.");
    return found;
  };
  const locked = (day: string) => periods.get(`${day.slice(0, 7)}-01`)?.state === "locked";

  // ——— Attendance evidence ———
  const dayRow = (employee: string, on: string) => {
    const who = person(employee);
    return {
      employee_id: who.id,
      employee_number: who.employee_number,
      display_name: who.display_name,
      department: "Sales",
      shift_id: "s-1",
      shift_name: "General",
      allocation_scope: "department" as const,
      time_zone: "Asia/Karachi",
      scheduled_start: `${on}T04:00:00.000Z`,
      scheduled_end: `${on}T12:00:00.000Z`,
      status: "needs_review" as const,
      first_in: `${on}T04:05:00.000Z`,
      last_out: null,
      worked_minutes: 0,
      late_minutes: 0,
      potential_overtime_minutes: 120,
      approved_overtime_minutes: 0,
      leave_days: "0",
      correction_applied: false,
      punch_count: 1,
      issues: ["Missing check-out"],
      punches: [],
    };
  };
  const correctionEvidence = (employee: string, on: string) => {
    const who = person(employee);
    return {
      hash: hash([employee, on]),
      on_date: on,
      employee_id: employee,
      assignment_id: `asg-${employee}`,
      manager_employee_id: who.manager ? "e-9" : null,
      manager_user_id: who.manager,
      manager_name: who.manager ? "Maya Manager" : null,
      subject_user_ids: [`user-${employee}`],
      period_locked: locked(on),
      today,
      day: dayRow(employee, on),
      blockers: [] as string[],
    };
  };
  const overtimeEvidence = (employee: string, on: string) => ({
    hash: hash(["ot", employee, on]),
    attendance: correctionEvidence(employee, on),
    category: "regular" as const,
    eligible_minutes: 120,
    rule:
      options.rule === false
        ? null
        : {
            id: "r-1",
            category: "regular" as const,
            version_number: 1,
            effective_from: "2026-01-01",
            effective_to: null,
            minimum_minutes: 30,
            daily_cap_minutes: 240,
            evidence_hash: null,
          },
    blockers: [] as string[],
  });

  /** What this user may do with a correction or overtime request, as HR's detail lists it. */
  const allowedFor = (item: Row, user: string) => {
    const open = ["draft", "pending_manager", "pending_hr"].includes(String(item.status));
    const owner = item.requested_by === user;
    const deciders = [
      item.requested_by,
      item.submitted_by,
      item.manager_decided_by,
      ...(item.subject_user_ids as string[]),
    ];
    const actions: string[] = [];
    if (item.status === "draft" && owner && item.manager_user_id) actions.push("submit");
    if (item.status === "pending_manager" && item.manager_user_id === user)
      actions.push("manager_approve", "manager_reject");
    if (item.status === "pending_hr" && !deciders.includes(user)) actions.push("hr_approve", "hr_reject");
    if (open && owner) actions.push("cancel");
    return actions;
  };
  const selfDecision = (item: Row, user: string) =>
    item.status === "pending_hr" &&
    [item.requested_by, item.submitted_by, item.manager_decided_by, ...(item.subject_user_ids as string[])].includes(
      user,
    );
  const decide = (item: Row, context: BankingActorContext, input: Row, kind: "correction" | "overtime") => {
    if (input.expected_version !== item.version) throw fail(409, "The request changed; reload it.");
    const act = String(input.action);
    if (!allowedFor(item, who(context)).includes(act)) throw fail(409, `HR doesn't allow ${act} now.`);
    needs(context, `hr.attendance.${kind}.${act === "submit" || act === "cancel" ? act : act}`);
    const moves: Record<string, string> = {
      submit: "pending_manager",
      manager_approve: "pending_hr",
      hr_approve: "approved",
      manager_reject: "rejected",
      hr_reject: "rejected",
      cancel: "cancelled",
    };
    if (act === "submit") item.submitted_by = who(context);
    if (act.startsWith("manager_")) item.manager_decided_by = who(context);
    if (act.startsWith("hr_")) item.hr_decided_by = who(context);
    item.status = moves[act];
    item.decision_comment = input.reason;
    item.version = Number(item.version) + 1;
  };

  // ——— Shifts and assignments ———
  const allocationState = (item: Row) =>
    item.cancelled
      ? "cancelled"
      : String(item.effective_from) > today
        ? "scheduled"
        : item.effective_to && String(item.effective_to) < today
          ? "ended"
          : "active";
  const live = (item: Row) => ["active", "scheduled"].includes(allocationState(item));
  const shiftView = (item: Row) => {
    const summary = { ...item };
    delete summary.breaks;
    return {
      ...summary,
      rules_locked: allocations.some((entry) => entry.shift_id === item.id && !entry.cancelled),
    };
  };
  const allocationView = (item: Row) => {
    const shift = find(shifts, String(item.shift_id), "shift");
    const rest = { ...item };
    delete rest.cancelled;
    return {
      ...rest,
      shift_code: shift.code,
      shift_name: shift.name,
      time_zone: shift.time_zone,
      work_location_id: null,
      work_location: null,
      state: allocationState(item),
      history: [],
    };
  };
  const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

  const hr = {
    listEmployees: async (_context: BankingActorContext, query: { search?: string }) => ({
      items: staff
        .filter((entry) => searched(entry, query.search, ["employee_number", "display_name"]))
        .map((entry) => ({ ...entry, joined_on: "2025-01-01", company_id: company })),
      total: staff.length,
    }),
    listEmployeeDrafts: async () => ({ items: [], total: 0 }),

    // Corrections.
    getCorrectionContext: async (context: BankingActorContext, query: { employee_id: string; on_date: string }) => {
      needs(context, "hr.attendance.correction.read");
      return {
        today,
        employees: [],
        employees_capped: false,
        evidence: correctionEvidence(query.employee_id, query.on_date),
      };
    },
    listCorrections: async (_context: BankingActorContext, query: { search?: string }) => ({
      items: corrections.filter((item) =>
        searched(item, query.search, ["reference", "employee_number", "display_name"]),
      ),
      total: corrections.length,
    }),
    getCorrection: async (context: BankingActorContext, _company: string, wanted: string) => {
      const item = find(corrections, wanted, "correction");
      return {
        ...item,
        evidence: correctionEvidence(String(item.employee_id), String(item.work_date)),
        evidence_unavailable: null,
        evidence_changed: false,
        allowed_actions: allowedFor(item, who(context)),
        can_edit: item.status === "draft" && item.requested_by === who(context),
        self_decision_requires_override: selfDecision(item, who(context)),
        override_allowed: false,
        history: [],
      };
    },
    createCorrection: async (context: BankingActorContext, input: Row) => {
      needs(context, "hr.attendance.correction.create");
      calls.push(`correction ${JSON.stringify(input)}`);
      const evidence = correctionEvidence(String(input.employee_id), String(input.work_date));
      if (input.expected_evidence_hash !== evidence.hash) throw fail(409, "The attendance evidence changed.");
      if (evidence.period_locked) throw fail(409, "The attendance period is locked.");
      const who_ = person(String(input.employee_id));
      const item: Row = {
        id: id("c"),
        reference: code("ACR", corrections),
        company_id: company,
        employee_id: who_.id,
        employee_number: who_.employee_number,
        display_name: who_.display_name,
        work_date: input.work_date,
        kind: input.kind,
        stated_in: input.stated_in,
        stated_out: input.stated_out,
        reason: input.reason,
        status: "draft",
        version: 1,
        workflow_managed: true,
        requested_by: who(context),
        requested_by_name: "Casey Clerk",
        submitted_by: null,
        manager_user_id: who_.manager,
        manager_name: who_.manager ? "Maya Manager" : null,
        manager_decided_by: null,
        hr_decided_by: null,
        decision_comment: "",
        review_source_hash: null,
        subject_user_ids: [`user-${who_.id}`],
        created_at: "2026-12-04T05:00:00Z",
        updated_at: "2026-12-04T05:00:00Z",
      };
      corrections.push(item);
      return { id: item.id, reference: item.reference, company_id: company, version: 1, status: "draft" };
    },
    updateCorrection: async (context: BankingActorContext, wanted: string, input: Row) => {
      const item = find(corrections, wanted, "correction");
      calls.push(`correction-update ${JSON.stringify(input)}`);
      if (item.status !== "draft" || item.requested_by !== who(context)) throw fail(409, "Only your draft can change.");
      if (input.expected_version !== item.version) throw fail(409, "The correction changed; reload it.");
      Object.assign(item, {
        kind: input.kind,
        stated_in: input.stated_in,
        stated_out: input.stated_out,
        reason: input.reason,
        version: Number(item.version) + 1,
      });
      return { id: item.id };
    },
    actOnCorrection: async (context: BankingActorContext, wanted: string, input: Row) => {
      const item = find(corrections, wanted, "correction");
      calls.push(`correction-act ${JSON.stringify(input)}`);
      decide(item, context, input, "correction");
      return { id: item.id };
    },

    // Overtime.
    overtimeContext: async (_context: BankingActorContext, query: { employee_id: string; on_date: string }) => ({
      employees: [],
      employees_capped: false,
      rules: [],
      evidence: overtimeEvidence(query.employee_id, query.on_date),
      can_manage_rules: false,
    }),
    listOvertime: async (_context: BankingActorContext, query: { month: string; search?: string }) => ({
      items: overtime.filter(
        (item) =>
          String(item.work_date).startsWith(query.month.slice(0, 7)) &&
          searched(item, query.search, ["reference", "employee_number", "display_name"]),
      ),
      total: overtime.length,
    }),
    getOvertime: async (context: BankingActorContext, _company: string, wanted: string) => {
      const item = find(overtime, wanted, "overtime request");
      return {
        ...item,
        evidence: overtimeEvidence(String(item.employee_id), String(item.work_date)),
        evidence_unavailable: null,
        allowed_actions: allowedFor(item, who(context)),
        can_edit: item.status === "draft" && item.requested_by === who(context),
        self_decision_requires_override: selfDecision(item, who(context)),
        history: [],
      };
    },
    createOvertime: async (context: BankingActorContext, input: Row) => {
      needs(context, "hr.attendance.overtime.create");
      calls.push(`overtime ${JSON.stringify(input)}`);
      const evidence = overtimeEvidence(String(input.employee_id), String(input.work_date));
      if (input.expected_evidence_hash !== evidence.hash) throw fail(409, "The attendance evidence changed.");
      const who_ = person(String(input.employee_id));
      const item: Row = {
        id: id("o"),
        reference: code("OT", overtime),
        company_id: company,
        employee_id: who_.id,
        employee_number: who_.employee_number,
        display_name: who_.display_name,
        work_date: input.work_date,
        category: "regular",
        requested_minutes: input.requested_minutes,
        approved_minutes: null,
        reason: input.reason,
        status: "draft",
        version: 1,
        workflow_managed: true,
        requested_by: who(context),
        submitted_by: null,
        manager_user_id: who_.manager,
        manager_decided_by: null,
        hr_decided_by: null,
        subject_user_ids: [`user-${who_.id}`],
        review_source_hash: null,
      };
      overtime.push(item);
      return { id: item.id, company_id: company, version: 1, status: "draft" };
    },
    replaceOvertime: async (context: BankingActorContext, wanted: string, input: Row) => {
      const item = find(overtime, wanted, "overtime request");
      calls.push(`overtime-replace ${JSON.stringify(input)}`);
      if (item.status !== "draft" || item.requested_by !== who(context)) throw fail(409, "Only your draft can change.");
      item.status = "cancelled";
      item.version = Number(item.version) + 1;
      const fresh: Row = {
        ...item,
        id: id("o"),
        reference: code("OT", overtime),
        requested_minutes: input.requested_minutes,
        reason: input.reason,
        status: "draft",
        version: 1,
      };
      overtime.push(fresh);
      return { id: fresh.id, company_id: company, version: 1, status: "draft" };
    },
    actOnOvertime: async (context: BankingActorContext, wanted: string, input: Row) => {
      const item = find(overtime, wanted, "overtime request");
      calls.push(`overtime-act ${JSON.stringify(input)}`);
      const evidence = overtimeEvidence(String(item.employee_id), String(item.work_date));
      const minutes = Number(input.approved_minutes ?? item.requested_minutes);
      if (
        ["submit", "hr_approve"].includes(String(input.action)) &&
        (minutes > evidence.eligible_minutes || minutes < (evidence.rule?.minimum_minutes ?? 1))
      )
        throw fail(422, "The minutes are outside the evidenced overtime.");
      decide(item, context, input, "overtime");
      if (input.action === "hr_approve") item.approved_minutes = minutes;
      return { id: item.id };
    },

    // The monthly close.
    periodWorkspace: async (context: BankingActorContext, query: { month: string }) => {
      const period = periods.get(query.month) ?? null;
      const user = who(context);
      const allowed: string[] = [];
      const ended = query.month < `${today.slice(0, 7)}-01`;
      if (!period) allowed.push("open");
      else if (["open", "exceptions", "hr_review"].includes(String(period.state)) && ended) allowed.push("process");
      const independent = period && period.opened_by !== user && period.submitted_by !== user;
      if (period?.state === "hr_review" && !period.exception_count && independent) allowed.push("lock");
      return {
        period,
        items: [],
        total: 0,
        allowed_actions: allowed,
        self_decision_requires_override: Boolean(period?.state === "hr_review" && !independent),
        history: [],
      };
    },
    actOnPeriod: async (context: BankingActorContext, input: Row) => {
      calls.push(`period ${JSON.stringify(input)}`);
      const month = String(input.month);
      const period = periods.get(month);
      if ((period?.version ?? 0) !== input.expected_version) throw fail(409, "The period changed; reload it.");
      if (input.action === "open") {
        needs(context, "hr.attendance.period.manage");
        periods.set(month, {
          id: id("p"),
          company_id: company,
          month,
          state: "open",
          version: 1,
          opened_by: who(context),
          submitted_by: null,
          locked_by: null,
          locked_at: null,
          source_hash: null,
          review_hash: null,
          employee_count: 0,
          exception_count: 0,
          processed_at: null,
        });
      } else if (input.action === "process") {
        if (month >= `${today.slice(0, 7)}-01`) throw fail(409, "The month hasn't ended.");
        Object.assign(period!, {
          state: state.exceptions ? "exceptions" : "hr_review",
          submitted_by: who(context),
          review_hash: hash([month, state.exceptions, period!.version]),
          employee_count: 2,
          exception_count: state.exceptions,
          processed_at: "2026-12-04T06:00:00Z",
          version: Number(period!.version) + 1,
        });
      } else {
        needs(context, "hr.attendance.period.lock");
        if (period!.opened_by === who(context) || period!.submitted_by === who(context))
          throw fail(403, "Someone independent locks the period.");
        if (input.expected_source_hash !== period!.review_hash) throw fail(409, "The review changed.");
        Object.assign(period!, { state: "locked", locked_by: who(context), version: Number(period!.version) + 1 });
      }
      return { id: month };
    },

    // Shifts.
    getShiftContext: async () => ({
      locations: [{ id: "wl-1", code: "LOC-001", name: "Lahore office" }],
      time_zones: ["Asia/Karachi", "UTC"],
      locations_capped: false,
    }),
    listShifts: async (_context: BankingActorContext, query: { search?: string; status?: string }) => {
      const items = shifts
        .filter(
          (item) => searched(item, query.search, ["code", "name"]) && (!query.status || item.status === query.status),
        )
        .map(shiftView);
      return { items, total: items.length };
    },
    getShift: async (_context: BankingActorContext, _company: string, wanted: string) => {
      const item = find(shifts, wanted, "shift");
      return {
        ...shiftView(item),
        breaks: item.breaks,
        rotation: [],
        preview_date: today,
        resolved: null,
        history: [],
      };
    },
    createShift: async (context: BankingActorContext, input: Row) => {
      needs(context, "hr.attendance.shift.manage");
      const checked = createHrShiftRequestSchema.parse(input) as Row;
      calls.push(`shift ${JSON.stringify(checked)}`);
      const item: Row = {
        ...checked,
        id: id("s"),
        code: code("SHF", shifts),
        status: "active",
        version: 1,
        work_location: checked.work_location_id ? "Lahore office" : null,
        net_minutes: checked.required_work_minutes,
        rotation_anchor_date: null,
        configured: true,
      };
      delete item.reason;
      shifts.push(item);
      return { id: item.id, code: item.code };
    },
    updateShift: async (context: BankingActorContext, wanted: string, input: Row) => {
      needs(context, "hr.attendance.shift.manage");
      const item = find(shifts, wanted, "shift");
      const checked = updateHrShiftRequestSchema.parse(input) as Row;
      calls.push(`shift-update ${JSON.stringify(checked)}`);
      if (shiftView(item).rules_locked) throw fail(409, "The shift's rules are locked by its use.");
      if (checked.expected_version !== item.version) throw fail(409, "The shift changed; reload it.");
      const terms = { ...checked };
      delete terms.expected_version;
      delete terms.reason;
      Object.assign(item, terms, { version: Number(item.version) + 1 });
      return { id: item.id };
    },
    changeShiftStatus: async (context: BankingActorContext, wanted: string, input: Row) => {
      needs(context, "hr.attendance.shift.manage");
      const item = find(shifts, wanted, "shift");
      calls.push(`shift-status ${JSON.stringify(input)}`);
      if (input.status === "inactive" && allocations.some((entry) => entry.shift_id === item.id && live(entry)))
        throw fail(409, "The shift is used by a current or future allocation.");
      Object.assign(item, { status: input.status, version: Number(item.version) + 1 });
      return { id: item.id };
    },

    // Shift assignments.
    getShiftAllocationContext: async (_context: BankingActorContext, query: { scope: string; search?: string }) => ({
      today,
      targets: (units[query.scope] ?? []).filter((unit) => searched(unit, query.search, ["code", "name"])),
      capped: false,
    }),
    listShiftAllocations: async (
      _context: BankingActorContext,
      query: { search?: string; scope?: string; scope_id?: string; on_date?: string },
    ) => {
      const items = allocations
        .map(allocationView)
        .filter(
          (item) =>
            searched(item, query.search, ["reference", "scope_name", "scope_code", "shift_code", "shift_name"]) &&
            (!query.scope || item.scope === query.scope) &&
            (!query.scope_id || item.scope_id === query.scope_id) &&
            (!query.on_date ||
              (String(item.effective_from) <= query.on_date &&
                (!item.effective_to || String(item.effective_to) >= query.on_date))),
        );
      return { items, total: items.length };
    },
    getShiftAllocation: async (_context: BankingActorContext, _company: string, wanted: string) =>
      allocationView(find(allocations, wanted, "allocation")),
    createShiftAllocation: async (context: BankingActorContext, input: Row) => {
      needs(context, "hr.attendance.shift.manage");
      const checked = createHrShiftAllocationRequestSchema.parse(input) as Row;
      calls.push(`allocation ${JSON.stringify(checked)}`);
      const from = String(checked.effective_from);
      if (from < today)
        throw fail(
          422,
          "New shift allocations must begin today or later. Historical corrections require the attendance correction workflow.",
        );
      const shift = find(shifts, String(checked.shift_id), "shift");
      if (shift.status !== "active") throw fail(409, "The shift is inactive.");
      const until = checked.effective_to ? String(checked.effective_to) : "9999-12-31";
      const overlapping = allocations.find(
        (entry) =>
          entry.scope === checked.scope &&
          entry.scope_id === checked.scope_id &&
          live(entry) &&
          String(entry.effective_from) <= until &&
          (!entry.effective_to || String(entry.effective_to) >= from),
      );
      if (overlapping && overlapping.id !== checked.replace_assignment_id)
        throw fail(409, "HR_SHIFT_ALLOCATION_OVERLAP");
      if (overlapping) {
        if (overlapping.version !== checked.expected_replace_version) throw fail(409, "The allocation changed.");
        if (String(overlapping.effective_from) >= from) overlapping.cancelled = true;
        else overlapping.effective_to = dayBefore(from);
        overlapping.version = Number(overlapping.version) + 1;
      }
      const unit =
        checked.scope === "employee"
          ? (() => {
              const who_ = person(String(checked.scope_id));
              return { code: who_.employee_number, name: who_.display_name };
            })()
          : units[String(checked.scope)]!.find((entry) => entry.id === checked.scope_id)!;
      const item: Row = {
        id: id("a"),
        reference: code("SAS", allocations),
        company_id: company,
        scope: checked.scope,
        scope_id: checked.scope_id,
        scope_name: unit.name,
        scope_code: unit.code,
        shift_id: checked.shift_id,
        effective_from: from,
        effective_to: checked.effective_to,
        version: 1,
        cancelled: false,
        note: checked.reason,
        replaces_assignment_id: checked.replace_assignment_id,
        created_at: "2026-12-04T05:00:00Z",
      };
      allocations.push(item);
      return { id: item.id };
    },
    closeShiftAllocation: async (context: BankingActorContext, wanted: string, input: Row) => {
      needs(context, "hr.attendance.shift.manage");
      const item = find(allocations, wanted, "allocation");
      calls.push(`allocation-close ${JSON.stringify(input)}`);
      if (!live(item)) throw fail(409, "Historical and cancelled allocations cannot be rewritten.");
      if (input.action === "cancel") {
        if (String(item.effective_from) < today)
          throw fail(
            409,
            "An allocation that started before today must be closed prospectively rather than cancelled.",
          );
        item.cancelled = true;
      } else item.effective_to = input.effective_to;
      item.version = Number(item.version) + 1;
      return { id: item.id };
    },
  };
  return { hr, corrections, overtime, periods, shifts, allocations, state, calls };
}
type Fake = ReturnType<typeof fakeHr>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.hr)) stores.set(fake.hr, new MemoryActions());
  const clock = {
    read: async () => ({ timeZone: "Asia/Karachi", today, monthStart: "2026-12-01", monthEnd: "2026-12-31" }),
  };
  return {
    action: {
      sources: { people: fake.hr, clock } as unknown as ActionSources,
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
const sent = (fake: Fake, prefix: string, index = -1) =>
  JSON.parse(
    fake.calls
      .filter((call) => call.startsWith(`${prefix} `))
      .at(index)!
      .slice(prefix.length + 1),
  ) as Row;
/** Ten skips: break, off days, time zone, work location, late grace, early grace, half day, absent, overtime, reason. */
const defaults = Array.from({ length: 10 }, () => "skip");

describe("attendance phrasing (H7)", () => {
  it.each([
    ["raise an attendance correction for EMP-001 on 2 Dec 2026", "hr-correction.create"],
    ["correct the attendance of EMP-001 yesterday", "hr-correction.create"],
    ["submit a correction for EMP-001", "hr-correction.create"],
    ["approve ACR-001", "hr-correction.approve"],
    ["reject attendance correction ACR-002 because the device log shows otherwise", "hr-correction.reject"],
    ["cancel the correction ACR-003", "hr-correction.cancel"],
    ["change correction ACR-001", "hr-correction.update"],
    ["log 2 hours overtime for EMP-001 yesterday", "hr-overtime.create"],
    ["request overtime for EMP-001", "hr-overtime.create"],
    ["approve OT-001", "hr-overtime.approve"],
    ["change overtime OT-001", "hr-overtime.update"],
    ["open attendance for December 2026", "hr-attendance-period.open"],
    ["process attendance for November 2026", "hr-attendance-period.process"],
    ["lock November 2026 attendance", "hr-attendance-period.lock"],
    ["create a shift called Evening", "hr-shift.create"],
    ["add a night shift", "hr-shift.create"],
    ["edit the General shift", "hr-shift.update"],
    ["deactivate shift SHF-003", "hr-shift.deactivate"],
    ["reactivate SHF-003", "hr-shift.activate"],
    ["assign shift SHF-002 to EMP-001 from 1 Jan 2027", "hr-shift-allocation.create"],
    ["put EMP-001 on the night shift", "hr-shift-allocation.create"],
    ["assign the General shift to the Sales department", "hr-shift-allocation.create"],
    ["create a shift assignment", "hr-shift-allocation.create"],
    ["end shift assignment SAS-004", "hr-shift-allocation.end"],
    ["cancel SAS-004", "hr-shift-allocation.cancel"],
  ])("%s → %s", (text, id) => {
    expect(recognise(text).definition.id).toBe(id);
  });

  it("reads what was said into the request", () => {
    expect(recognise("log 2 hours overtime for EMP-001 yesterday").request).toEqual({
      fields: { employee: "EMP-001", requested_minutes: "2 hours", work_date: "yesterday" },
    });
    expect(recognise("add a night shift").request).toEqual({ fields: { kind: "night" } });
    expect(recognise("create a flexible shift called Flexi Day").request).toEqual({
      fields: { name: "Flexi Day", kind: "flexible" },
    });
    expect(recognise("assign shift SHF-001 to project Alpha").request).toEqual({
      fields: { shift: "SHF-001", scope: "branch", target: "Alpha" },
    });
    expect(recognise("move the Sales department to shift SHF-002").request).toEqual({
      fields: { shift: "SHF-002", scope: "department", target: "Sales" },
    });
    expect(recognise("reject attendance correction ACR-002 because the device log shows otherwise").request).toEqual({
      identifier: "ACR-002",
      fields: { reason: "the device log shows otherwise" },
    });
  });

  it.each([
    "close the opening balance",
    "raise a correction for invoice INV-001",
    "create a journal correction",
    "assign a task to Ali",
    "put the invoice on hold",
    "move EMP-001 to Lahore",
  ])("leaves %s to other modules", (text) => {
    const step = matchStepRequest(text);
    const found = (step && "definition" in step ? step : matchActionRequest(text))?.definition.id ?? "";
    expect(found).not.toMatch(/^hr-(?:correction|overtime|attendance-period|shift)/);
  });

  it("keeps attendance and shifts private", () => {
    for (const text of [
      "raise an attendance correction for EMP-001",
      "log 2 hours overtime for EMP-001 yesterday",
      "approve ACR-001",
      "who is absent today",
      "who was late yesterday",
      "create a shift",
      "assign shift SHF-002 to EMP-001",
      "reactivate SHF-003",
      "cancel SAS-004",
      "missed punch for Ali",
    ])
      expect(aboutPeople(text), text).toBe(true);
  });

  it("reads months and weekly off days", () => {
    expect(parseMonth("November 2026", today)).toBe("2026-11-01");
    expect(parseMonth("last month", today)).toBe("2026-11-01");
    expect(parseMonth("2026-10", today)).toBe("2026-10-01");
    expect(parseMonth("march", today)).toBe("2026-03-01");
    expect(parseMonth("the attendance period for last month", today)).toBe("2026-11-01");
    expect(parseOffDays("Saturday, Sunday")).toEqual([0, 6]);
    expect(parseOffDays("Fri")).toEqual([5]);
    expect(parseOffDays("none")).toEqual([]);
    expect(parseOffDays("weekends")).toEqual([0, 6]);
    expect(parseOffDays("someday")).toBeUndefined();
  });
});

describe("attendance corrections (H7)", () => {
  it("raises one with HR's evidence; the manager, then someone else in HR approves it", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const started = await say(clerk, "raise an attendance correction for EMP-001 on 3 Dec 2026", [
      "Missing check-out",
      "6 pm",
      "Device was down",
    ]);
    const pending = action(started.answer);
    expect(pending.summary).toContainEqual(expect.objectContaining({ field: "Recorded that day" }));
    expect(JSON.stringify(pending.summary)).toContain("Maya Manager (reporting manager), then HR");
    const done = await confirmAction(clerk, started.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.message).toContain("ACR-001");
    const input = sent(fake, "correction");
    expect(input).toMatchObject({
      employee_id: "e-1",
      work_date: "2026-12-03",
      kind: "missing_out",
      stated_in: null,
      reason: "Device was down",
      expected_evidence_hash: hash(["e-1", "2026-12-03"]),
    });
    // 6 pm in Karachi (UTC+5) on the work date.
    expect(Date.parse(String(input.stated_out))).toBe(Date.parse("2026-12-03T13:00:00Z"));

    await run(clerk, "submit ACR-001");
    expect(fake.corrections[0]!.status).toBe("pending_manager");
    // HR can't decide before the reporting manager, who is named.
    expect(await refusal(runtimeFor(fake, actor("hr")), "approve ACR-001")).toContain("Maya Manager");
    await run(runtimeFor(fake, actor("manager")), "approve ACR-001", ["skip"]);
    expect(fake.corrections[0]).toMatchObject({ status: "pending_hr", manager_decided_by: "manager" });
    // The person who raised it can't approve it at HR's stage.
    expect(await refusal(clerk, "approve ACR-001")).toContain("HR needs someone else to decide");
    await run(runtimeFor(fake, actor("hr")), "approve ACR-001", ["skip"]);
    expect(fake.corrections[0]).toMatchObject({ status: "approved", hr_decided_by: "hr" });
    expect(sent(fake, "correction-act")).toMatchObject({ action: "hr_approve", override_self_approval: false });
  });

  it("asks only the times a kind needs, edits a draft, and is rejected with a reason", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "raise an attendance correction for EMP-001 on 2 Dec 2026", ["Official duty", "Client visit"]);
    expect(sent(fake, "correction")).toMatchObject({ kind: "official_duty", stated_in: null, stated_out: null });
    await run(clerk, "correct the attendance of EMP-001 on 3 Dec 2026", [
      "Incorrect attendance",
      "9:00",
      "17:30",
      "Wrong device",
    ]);
    await run(clerk, "change correction ACR-002", ["Check-out", "18:15"]);
    const changed = sent(fake, "correction-update");
    expect(Date.parse(String(changed.stated_out))).toBe(Date.parse("2026-12-03T13:15:00Z"));
    expect(Date.parse(String(changed.stated_in))).toBe(Date.parse("2026-12-03T04:00:00Z"));
    await run(clerk, "submit ACR-002");
    await run(
      runtimeFor(fake, actor("manager")),
      "reject attendance correction ACR-002 because the log shows otherwise",
    );
    expect(fake.corrections[1]).toMatchObject({ status: "rejected", decision_comment: "the log shows otherwise" });
    // Rejected, it can't be edited.
    expect(await refusal(clerk, "change correction ACR-002")).toContain("Only a draft can be edited");
  });

  it("names a missing manager, cancels a draft, and refuses a future day or a locked month", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "raise an attendance correction for EMP-002 on 3 Dec 2026", [
      "Missing check-in",
      "9:10",
      "Forgot",
    ]);
    expect(await refusal(clerk, "submit ACR-001")).toContain("reporting manager needs an active user account");
    await run(clerk, "cancel attendance correction ACR-001", ["skip"]);
    expect(fake.corrections[0]!.status).toBe("cancelled");
    const future = await say(clerk, "raise an attendance correction for EMP-001", ["5 Dec 2026"]);
    expect(JSON.stringify(future.answer)).toContain("only for a day that has started");
    const closed = await say(clerk, "raise an attendance correction for EMP-001 on 15 Oct 2026");
    expect(JSON.stringify(closed.answer)).toContain("is locked");
    expect(fake.calls.filter((call) => call.startsWith("correction "))).toHaveLength(1);
  });
});

describe("overtime requests (H7)", () => {
  it("logs overtime against the evidence, edits it as a replacement, and HR sets the approved minutes", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const started = await say(clerk, "log 2 hours overtime for EMP-001 yesterday", ["Month-end close"]);
    const pending = action(started.answer);
    expect(JSON.stringify(pending.summary)).toContain("2 h (regular day)");
    await confirmAction(clerk, started.definition, pending.id, pending.version);
    expect(sent(fake, "overtime")).toMatchObject({
      employee_id: "e-1",
      work_date: "2026-12-03",
      requested_minutes: 120,
      reason: "Month-end close",
      expected_evidence_hash: hash(["ot", "e-1", "2026-12-03"]),
    });
    const changed = await run(clerk, "change overtime OT-001", ["Requested", "90 minutes"]);
    expect(changed.done.message).toContain("OT-002");
    expect(fake.overtime.map((item) => [item.reference, item.status, item.requested_minutes])).toEqual([
      ["OT-001", "cancelled", 120],
      ["OT-002", "draft", 90],
    ]);
    await run(clerk, "submit OT-002");
    // The manager reviews what was requested; HR sets the minutes.
    const manager = await run(runtimeFor(fake, actor("manager")), "approve OT-002", ["skip"]);
    expect(JSON.stringify(manager.pending)).not.toContain("How much do you approve");
    const hr = runtimeFor(fake, actor("hr"));
    const tooMuch = await say(hr, "approve OT-002", ["5 hours", "skip"]);
    expect(action(tooMuch.answer).note).toContain("HR approves between");
    await run(hr, "approve OT-002", ["60 minutes", "skip"]);
    expect(fake.overtime[1]).toMatchObject({ status: "approved", approved_minutes: 60 });
  });

  it("won't submit more than the evidence, and needs an overtime rule", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "log 5 hours overtime for EMP-001 yesterday", ["Stock count"]);
    expect(await refusal(clerk, "submit OT-001")).toContain("Change the minutes first");
    await run(clerk, "cancel overtime OT-001", ["skip"]);
    expect(fake.overtime[0]!.status).toBe("cancelled");
    const bare = fakeHr({ rule: false });
    const started = await say(runtimeFor(bare), "log 2 hours overtime for EMP-001 yesterday");
    expect(JSON.stringify(started.answer)).toContain("no overtime rule for regular days");
    expect(bare.calls).toHaveLength(0);
  });
});

describe("the monthly attendance close (H7)", () => {
  it("opens, processes with exceptions, reprocesses, and someone else locks it", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "open attendance for November 2026", ["skip"]);
    expect(fake.periods.get("2026-11-01")).toMatchObject({ state: "open", opened_by: "clerk" });
    const processed = await run(clerk, "process attendance for November 2026", ["skip"]);
    expect(processed.done.message).toContain("2 employee day(s) need review");
    expect(await refusal(clerk, "lock attendance for November 2026")).toContain("exceptions");
    fake.state.exceptions = 0;
    await run(clerk, "reprocess attendance for November 2026", ["skip"]);
    expect(fake.periods.get("2026-11-01")!.state).toBe("hr_review");
    expect(await refusal(clerk, "lock attendance for November 2026")).toContain("HR needs someone else to lock it");
    await run(runtimeFor(fake, actor("hr")), "lock the attendance period for last month", ["skip"]);
    expect(fake.periods.get("2026-11-01")).toMatchObject({ state: "locked", locked_by: "hr" });
    expect(sent(fake, "period")).toMatchObject({
      action: "lock",
      expected_source_hash: fake.periods.get("2026-11-01")!.review_hash,
    });
  });

  it("processes a month only once it is over", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    expect(await refusal(clerk, "process attendance for this month")).toBe(
      "December 2026 isn't open yet, so I can't process it. From here it can be: open the month.",
    );
    await run(clerk, "open attendance for this month", ["skip"]);
    expect(await refusal(clerk, "process attendance for this month")).toContain("isn't over yet");
    expect(await refusal(clerk, "open attendance for October 2026")).toContain("locked");
  });
});

describe("shifts (H7)", () => {
  it("creates fixed, night and flexible shifts with the screen's defaults", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const made = await run(clerk, "create a shift called Evening", ["Fixed", "14:00", "22:00", ...defaults]);
    expect(made.done.message).toContain("SHF-002");
    expect(sent(fake, "shift")).toMatchObject({
      code: "AUTO",
      kind: "fixed",
      name: "Evening",
      time_zone: "Asia/Karachi",
      work_location_id: null,
      start_minute: 840,
      end_minute: 1320,
      required_work_minutes: 450,
      grace_in_minutes: 15,
      grace_out_minutes: 10,
      half_day_minutes: 225,
      minimum_present_minutes: 120,
      overtime_after_minutes: 30,
      weekly_off_days: [0, 6],
      breaks: [{ label: "Lunch", minutes: 30, paid: false }],
    });
    await run(clerk, "add a night shift", ["Night", "10 pm", "6 am", ...defaults]);
    expect(sent(fake, "shift")).toMatchObject({ kind: "night", start_minute: 1320, end_minute: 1800 });
    await run(clerk, "create a flexible shift called Flexi", [
      "8:00",
      "20:00",
      "1 hour",
      "8 hours",
      "Friday",
      "skip",
      "LOC-001",
      "skip",
      "skip",
      "skip",
      "Core hours",
    ]);
    expect(sent(fake, "shift")).toMatchObject({
      kind: "flexible",
      required_work_minutes: 480,
      grace_in_minutes: 0,
      grace_out_minutes: 0,
      weekly_off_days: [5],
      work_location_id: "wl-1",
      breaks: [{ label: "Break", minutes: 60, paid: false }],
      reason: "Core hours",
    });
  });

  it("says a shift past midnight is a night shift", async () => {
    const started = await say(runtimeFor(fakeHr()), "create a shift called Late", [
      "Fixed",
      "18:00",
      "02:00",
      ...defaults,
    ]);
    expect(action(started.answer).note).toContain("is a night shift");
  });

  it("changes an unused shift, keeps a used one's rules, and deactivates only an unused one", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "create a shift called Evening", ["Fixed", "14:00", "22:00", ...defaults]);
    await run(clerk, "change shift SHF-002", ["Ends", "23:00"]);
    expect(sent(fake, "shift-update")).toMatchObject({
      code: "SHF-002",
      end_minute: 1380,
      required_work_minutes: 510,
      expected_version: 1,
    });
    expect(await refusal(clerk, "edit the General shift")).toContain("Create a new shift");
    const used = await say(clerk, "deactivate shift SHF-001", ["skip"]);
    const failed = await confirmAction(clerk, used.definition, action(used.answer).id, action(used.answer).version);
    expect(failed.state).toBe("failed");
    expect(failed.message).toContain("current or future allocation");
    await run(clerk, "remove the shift Evening", ["skip"]);
    expect(fake.shifts[1]!.status).toBe("inactive");
    await run(clerk, "reactivate SHF-002", ["skip"]);
    expect(fake.shifts[1]!.status).toBe("active");
  });
});

describe("shift assignments (H7)", () => {
  it("assigns a shift, replaces an overlapping one explicitly, ends one and cancels one not started", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "create a shift called Evening", ["Fixed", "14:00", "22:00", ...defaults]);
    const assigned = await run(clerk, "assign shift SHF-002 to EMP-001 from 7 Dec 2026", ["skip", "skip"]);
    expect(assigned.done.message).toContain("SAS-002");
    expect(sent(fake, "allocation")).toMatchObject({
      scope: "employee",
      scope_id: "e-1",
      shift_id: fake.shifts[1]!.id,
      effective_from: "2026-12-07",
      effective_to: null,
      replace_assignment_id: null,
    });
    // The Sales department's assignment covers 10 Dec: the summary says it is replaced.
    const replacing = await say(clerk, "assign shift SHF-002 to the Sales department from 10 Dec 2026", [
      "skip",
      "skip",
    ]);
    const pending = action(replacing.answer);
    expect(JSON.stringify(pending.summary)).toContain("SAS-001");
    await confirmAction(clerk, replacing.definition, pending.id, pending.version);
    expect(sent(fake, "allocation")).toMatchObject({
      scope: "department",
      scope_id: "dep-1",
      replace_assignment_id: "a-1",
      expected_replace_version: 1,
    });
    expect(fake.allocations[0]!.effective_to).toBe("2026-12-09");
    await run(clerk, "end shift assignment SAS-002", ["31 Dec 2026", "skip"]);
    expect(fake.allocations[1]!.effective_to).toBe("2026-12-31");
    await run(clerk, "cancel SAS-003", ["skip"]);
    expect(fake.allocations[2]!.cancelled).toBe(true);
    // One already in effect is ended, not cancelled.
    expect(await refusal(clerk, "cancel SAS-001")).toContain('ask "end shift assignment SAS-001"');
  });

  it("starts today or later, and needs a shift to assign", async () => {
    const fake = fakeHr();
    const started = await say(runtimeFor(fake), "assign shift SHF-001 to EMP-002 from 1 Dec 2026", ["skip", "skip"]);
    expect(action(started.answer).note).toContain("today or later");
    expect(fake.calls).toHaveLength(0);
    expect(await refusal(runtimeFor(fakeHr({ shifts: false })), "create a shift assignment")).toContain(
      "Create one first",
    );
  });
});

describe("who is absent, late or on leave (H7)", () => {
  const row = (number: string, name: string, overrides: Row) => ({
    employee_id: `e-${number}`,
    employee_number: `EMP-${number}`,
    display_name: name,
    department: "Sales",
    shift_id: "s-1",
    shift_name: "General",
    allocation_scope: "department",
    time_zone: "Asia/Karachi",
    scheduled_start: null,
    scheduled_end: null,
    status: "present",
    first_in: null,
    last_out: null,
    worked_minutes: 0,
    late_minutes: 0,
    potential_overtime_minutes: 0,
    approved_overtime_minutes: 0,
    leave_days: "0",
    correction_applied: false,
    punch_count: 0,
    issues: [],
    punches: null,
    ...overrides,
  });
  const days: Record<string, Row[]> = {
    "2026-12-04": [
      row("001", "Ali Raza", { status: "present", late_minutes: 12 }),
      row("002", "Sara Khan", { status: "on_leave", leave_days: "1" }),
      row("003", "Omar Ali", { status: "absent" }),
      row("004", "Hina Shah", { status: "needs_review" }),
    ],
    "2026-12-03": [row("001", "Ali Raza", {}), row("002", "Sara Khan", {})],
  };
  const queried: Row[] = [];
  const sources = {
    clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
    people: {
      listDailyAttendance: async (_context: unknown, query: Row) => {
        queried.push(query);
        const items = days[String(query.on_date)] ?? [];
        return { items, total: items.length };
      },
    },
  } as unknown as AssistantSources;
  const ask = async (question: string) => {
    const answer = await answerAssistantQuestion(sources, actor("reader", []), { company_id: company, question });
    assistantAnswerSchema.parse(answer);
    if (answer.status !== "answered") throw new Error(JSON.stringify(answer));
    return answer;
  };

  it("lists who is absent, late or on leave, with the employee as evidence", async () => {
    const absent = await ask("who is absent today");
    expect(absent.summary).toContain("is absent today");
    expect(absent.summary).toContain("missing punches HR still has to review");
    expect(absent.evidence.map((entry) => entry.label)).toEqual(["EMP-003"]);
    expect(queried.at(-1)).toMatchObject({ company_id: company, on_date: today });
    const late = await ask("who came in late today?");
    expect(late.evidence).toEqual([expect.objectContaining({ source: "employee", label: "EMP-001" })]);
    expect(late.evidence[0]!.detail).toContain("12 min late");
    expect((await ask("who is on leave today")).evidence.map((entry) => entry.label)).toEqual(["EMP-002"]);
    expect((await ask("who was late yesterday")).summary).toBe("Nobody arrived late yesterday.");
  });

  it("counts, summarises a day, and refuses a day still to come", async () => {
    const counted = await ask("how many employees are absent today");
    expect(counted.evidence).toEqual([]);
    const summary = await ask("attendance summary today");
    expect(summary.table?.rows).toContainEqual(["Absent", "1"]);
    expect(summary.table?.total).toEqual(["Total", "4"]);
    expect((await ask("who was absent on 5 Dec 2026")).summary).toContain("hasn't come yet");
  });
});
