import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assistantAnswerSchema,
  createHrLeaveRequestSchema,
  createHrLeaveTypeRequestSchema,
  hrLeaveBalancePostingRequestSchema,
  updateHrLeavePolicyRequestSchema,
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
import { dayCount } from "../../server/api/src/modules/assistant/actions/hr-leave.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H8): leave from the chat — requests (draft → reporting manager → HR when the
 * policy needs it → approved; cancelled by the requester, or after approval by an
 * independent HR approver), leave types and policy versions, balance postings, and the
 * balance and pending-leave questions. All private.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f72";
const today = "2026-12-04";
const everything = [
  "hr.employee.read",
  "hr.leave.type.read",
  "hr.leave.type.manage",
  "hr.leave.balance.read",
  "hr.leave.balance.adjust",
  ...["read", "create", "submit", "cancel", "manager_approve", "manager_reject", "hr_approve", "hr_reject"].map(
    (verb) => `hr.leave.request.${verb}`,
  ),
];
const actor = (userId = "clerk", granted = everything): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fixed = (value: number) => value.toFixed(4);
type Row = Record<string, unknown>;

const staff = [
  { id: "e-111", employee_number: "EMP-111", display_name: "Ali  Raza", status: "active", manager: "manager" },
  { id: "e-112", employee_number: "EMP-112", display_name: "Sara Khan", status: "active", manager: null },
];
const policy = (overrides: Row = {}) => ({
  id: `policy-${Math.random().toString(36).slice(2)}`,
  version_number: 1,
  effective_from: "2026-01-01",
  effective_to: null,
  automation_ready: false,
  annual_entitlement_days: "20",
  accrual_method: "annual_grant",
  carry_forward: false,
  maximum_carry_forward_days: "0",
  maximum_balance_days: "40",
  minimum_request_days: "0.5",
  maximum_request_days: "30",
  requires_hr_approval: true,
  applicable_cost_center_ids: [],
  applicable_employment_setup_ids: [],
  applicable_genders: [],
  document_required_after_days: null,
  ...overrides,
});

/** HR's leave in memory, with the rules HR's leave repository enforces. */
function fakeHr(options: { types?: boolean; credit?: number } = {}) {
  const types: Row[] =
    options.types === false
      ? []
      : [
          {
            id: "lt-1",
            company_id: company,
            code: "LT-001",
            name: "Annual Leave",
            paid: true,
            status: "active",
            version: 1,
            policies: [policy()],
          },
          {
            id: "lt-2",
            company_id: company,
            code: "LT-002",
            name: "Sick Leave",
            paid: true,
            status: "active",
            version: 1,
            policies: [policy({ document_required_after_days: "2", requires_hr_approval: false })],
          },
        ];
  const requests: Row[] = [];
  const postings: Row[] =
    options.types === false
      ? []
      : [
          {
            id: "seed-1",
            employee_id: "e-111",
            leave_type_id: "lt-1",
            kind: "opening",
            days: fixed(options.credit ?? 10),
            effective_on: "2026-01-01",
            reason: "",
          },
          {
            id: "seed-2",
            employee_id: "e-111",
            leave_type_id: "lt-2",
            kind: "opening",
            days: fixed(8),
            effective_on: "2026-01-01",
            reason: "",
          },
          {
            id: "seed-3",
            employee_id: "e-112",
            leave_type_id: "lt-1",
            kind: "opening",
            days: fixed(10),
            effective_on: "2026-01-01",
            reason: "",
          },
        ];
  const calls: string[] = [];
  let next = 100;
  const code = (prefix: string, count: number) => `${prefix}-${String(count + 1).padStart(3, "0")}`;
  const who = (context: BankingActorContext) => context.actor.userId;
  const has = (context: BankingActorContext, permission: string) => context.actor.permissions.includes(permission);
  const needs = (context: BankingActorContext, permission: string) => {
    if (!has(context, permission)) throw fail(403, "You are not permitted to do this.");
  };
  const person = (employee: string) => {
    const found = staff.find((entry) => entry.id === employee);
    if (!found) throw fail(404, "The employee is unavailable.");
    return found;
  };
  const policyOn = (type: Row, day: string) =>
    (type.policies as Row[]).find(
      (entry) => String(entry.effective_from) <= day && (!entry.effective_to || String(entry.effective_to) >= day),
    ) ?? null;
  const typeView = (type: Row, day: string) => {
    const { policies: _policies, ...rest } = type;
    void _policies;
    return { ...rest, policy: policyOn(type, day) };
  };
  const typeOf = (id: string) => {
    const found = types.find((entry) => entry.id === id);
    if (!found) throw fail(404, "The leave type is unavailable.");
    return found;
  };
  const datesFrom = (from: string, to: string) => {
    const dates: string[] = [];
    for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86_400_000)
      dates.push(new Date(at).toISOString().slice(0, 10));
    return dates;
  };
  const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

  const balance = (employee: string, typeId: string, asOf: string, exclude?: string) => {
    const who_ = person(employee);
    const type = typeOf(typeId);
    const credited = postings
      .filter(
        (entry) =>
          entry.employee_id === employee && entry.leave_type_id === typeId && String(entry.effective_on) <= asOf,
      )
      .reduce((sum, entry) => sum + Number(entry.days), 0);
    const mine = requests.filter(
      (entry) => entry.employee_id === employee && entry.leave_type_id === typeId && entry.id !== exclude,
    );
    const used = mine
      .filter((entry) => entry.status === "approved")
      .reduce((sum, entry) => sum + Number(entry.requested_days), 0);
    const reserved = mine
      .filter((entry) => ["pending_manager", "pending_hr"].includes(String(entry.status)))
      .reduce((sum, entry) => sum + Number(entry.requested_days), 0);
    const value = {
      encashed: fixed(0),
      employee_id: employee,
      employee_number: who_.employee_number,
      display_name: who_.display_name,
      leave_type_id: typeId,
      leave_type: String(type.name),
      paid: Boolean(type.paid),
      as_of: asOf,
      opening: fixed(credited),
      accrued: fixed(0),
      carried: fixed(0),
      adjusted: fixed(0),
      expired: fixed(0),
      used: fixed(-used),
      balance: fixed(credited - used),
      reserved: fixed(reserved),
      future_used: fixed(0),
      available: fixed(credited - used - reserved),
    };
    return { ...value, hash: hash(value) };
  };

  const context = (query: {
    employee_id: string;
    leave_type_id: string;
    from_date: string;
    to_date: string;
    document_id?: string;
    request_id?: string;
  }) => {
    const who_ = person(query.employee_id);
    const type = typeOf(query.leave_type_id);
    const blockers: string[] = [];
    if (!who_.manager) blockers.push("The reporting manager needs one active account binding and company access.");
    const overlapping = requests.some(
      (entry) =>
        entry.employee_id === query.employee_id &&
        entry.id !== query.request_id &&
        ["pending_manager", "pending_hr", "approved"].includes(String(entry.status)) &&
        String(entry.from_date) <= query.to_date &&
        String(entry.to_date) >= query.from_date,
    );
    if (overlapping) blockers.push("Another pending or approved leave request overlaps this range.");
    const documents =
      query.employee_id === "e-111" ? [{ id: "doc-1", name: "Medical certificate", expires_on: null }] : [];
    if (query.document_id && !documents.some((entry) => entry.id === query.document_id))
      blockers.push("Select a verified, active employee document covering the requested dates.");
    if (type.status !== "active") blockers.push("The leave type is inactive.");
    const days = datesFrom(query.from_date, query.to_date).map((on_date) => ({
      on_date,
      chargeable: !weekend(on_date),
      status: weekend(on_date) ? "off_day" : "scheduled",
      shift_name: "General",
      punch_count: 0,
      worked_minutes: 0,
      first_in: null,
      last_out: null,
      scheduled_start: `${on_date}T04:00:00.000Z`,
      scheduled_end: `${on_date}T12:00:00.000Z`,
      policy: policyOn(type, on_date),
      issues: [] as string[],
    }));
    const value = {
      employees: [],
      employees_capped: false,
      types: types.filter((entry) => entry.status === "active").map((entry) => typeView(entry, query.from_date)),
      documents,
      manager_user_id: who_.manager,
      manager_name: who_.manager ? "Maya Manager" : null,
      subject_user_ids: [`user-${who_.id}`],
      days,
      balance: balance(query.employee_id, query.leave_type_id, query.to_date, query.request_id),
      blockers,
      today,
    };
    const key = [query.employee_id, query.leave_type_id, query.from_date, query.to_date, query.document_id ?? null];
    return { ...value, hash: hash({ ...value, key }) };
  };
  /** HR's validate(): blockers, working days, the policy's request limits, the document and the balance. */
  const validate = (
    evidence: ReturnType<typeof context>,
    days: { on_date: string; portion: string }[],
    document: unknown,
  ) => {
    if (evidence.blockers.length) throw fail(409, evidence.blockers.join(" "));
    let total = 0;
    for (const day of days) {
      const source = evidence.days.find((entry) => entry.on_date === day.on_date);
      if (!source?.chargeable || !source.policy)
        throw fail(409, "Leave may only charge effective working days with a policy.");
      total += day.portion === "full" ? 1 : 0.5;
    }
    const rule = evidence.days.find((entry) => entry.on_date === days[0]!.on_date)!.policy!;
    if (total < Number(rule.minimum_request_days) || total > Number(rule.maximum_request_days))
      throw fail(409, "Requested days are outside an effective policy request limit.");
    if (rule.document_required_after_days !== null && total > Number(rule.document_required_after_days) && !document)
      throw fail(409, "This request requires a verified employee supporting document.");
    if (evidence.balance.paid && Number(evidence.balance.available) < total)
      throw fail(409, "Insufficient unreserved leave balance.");
    return total;
  };
  /** HR's actions(): what this user may do with the request. */
  const actionsFor = (item: Row, ctx: BankingActorContext) => {
    const user = who(ctx);
    const evidence = context(evidenceQuery(item));
    const makers = [
      item.requested_by,
      item.submitted_by,
      ...(item.subject_user_ids as string[]),
      ...(["pending_hr", "approved"].includes(String(item.status)) ? [item.manager_decided_by] : []),
      ...(item.status === "approved" ? [item.hr_decided_by] : []),
    ];
    const allowed: string[] = [];
    if (
      item.status === "approved" &&
      has(ctx, "hr.leave.request.cancel") &&
      has(ctx, "hr.leave.request.hr_approve") &&
      !makers.includes(user)
    )
      allowed.push("cancel_approved");
    if (item.requested_by === user && ["draft", "pending_manager", "pending_hr"].includes(String(item.status)))
      allowed.push("cancel");
    if (item.requested_by === user && item.status === "draft" && !evidence.blockers.length) allowed.push("submit");
    if ((item.status === "pending_manager" && item.manager_user_id === user) || item.status === "pending_hr")
      for (const decision of ["approve", "reject"]) {
        const act = `${item.status === "pending_manager" ? "manager" : "hr"}_${decision}`;
        if (
          !makers.includes(user) &&
          has(ctx, `hr.leave.request.${act}`) &&
          (decision === "reject" || !evidence.blockers.length)
        )
          allowed.push(act);
      }
    return { allowed_actions: allowed, self_decision_requires_override: makers.includes(user), evidence };
  };
  const evidenceQuery = (item: Row) => ({
    employee_id: String(item.employee_id),
    leave_type_id: String(item.leave_type_id),
    from_date: String(item.from_date),
    to_date: String(item.to_date),
    ...(item.document_id ? { document_id: String(item.document_id) } : {}),
    request_id: String(item.id),
  });

  const hr = {
    listEmployees: async (_context: BankingActorContext, query: { search?: string }) => ({
      items: staff
        .filter(
          (entry) =>
            !query.search ||
            [entry.employee_number, entry.display_name.replace(/\s+/g, " ")].some((value) =>
              value.toLowerCase().includes(query.search!.toLowerCase()),
            ),
        )
        .map((entry) => ({ ...entry, joined_on: "2025-01-01", company_id: company })),
      total: staff.length,
    }),
    listEmployeeDrafts: async () => ({ items: [], total: 0 }),
    listLeaveTypes: async (
      _context: BankingActorContext,
      query: { as_of: string; search?: string; limit: number; offset: number },
    ) => {
      const found = types.filter(
        (entry) =>
          !query.search ||
          [entry.code, entry.name].some((value) => String(value).toLowerCase().includes(query.search!.toLowerCase())),
      );
      return {
        items: found.slice(query.offset, query.offset + query.limit).map((entry) => typeView(entry, query.as_of)),
        total: found.length,
        employment_setups: [],
        cost_centres: [],
      };
    },
    createLeaveType: async (ctx: BankingActorContext, input: Row) => {
      needs(ctx, "hr.leave.type.manage");
      const checked = createHrLeaveTypeRequestSchema.parse(input) as Row & { policy: Row };
      calls.push(`type ${JSON.stringify(checked)}`);
      const type: Row = {
        id: `lt-${++next}`,
        company_id: company,
        code: code("LT", types.length),
        name: checked.name,
        paid: checked.paid,
        status: "active",
        version: 1,
        policies: [policy({ ...checked.policy })],
      };
      types.push(type);
      return { id: type.id, company_id: company, version: 1, status: "active" };
    },
    updateLeavePolicy: async (ctx: BankingActorContext, id: string, input: Row) => {
      needs(ctx, "hr.leave.type.manage");
      const checked = updateHrLeavePolicyRequestSchema.parse(input) as Row & { policy: Row };
      calls.push(`policy ${JSON.stringify(checked)}`);
      const type = typeOf(id);
      if (checked.expected_version !== type.version) throw fail(409, "The leave type changed. Refresh its version.");
      const prior = (type.policies as Row[]).at(-1)!;
      if (prior.effective_to !== null || String(checked.policy.effective_from) <= String(prior.effective_from))
        throw fail(409, "Create a later policy version after the current open-ended version.");
      const day = new Date(Date.parse(`${String(checked.policy.effective_from)}T00:00:00Z`) - 86_400_000);
      prior.effective_to = day.toISOString().slice(0, 10);
      (type.policies as Row[]).push(policy({ ...checked.policy, version_number: Number(prior.version_number) + 1 }));
      type.version = Number(type.version) + 1;
      return { id, company_id: company, version: type.version, status: type.status };
    },
    changeLeaveTypeStatus: async (ctx: BankingActorContext, id: string, input: Row) => {
      needs(ctx, "hr.leave.type.manage");
      calls.push(`type-status ${JSON.stringify(input)}`);
      const type = typeOf(id);
      if (
        input.status === "inactive" &&
        requests.some(
          (entry) =>
            entry.leave_type_id === id &&
            (["draft", "pending_manager", "pending_hr"].includes(String(entry.status)) ||
              (entry.status === "approved" && String(entry.to_date) >= today)),
        )
      )
        throw fail(
          409,
          "Resolve drafts/pending leave and preserve future approved leave before deactivating this type.",
        );
      Object.assign(type, { status: input.status, version: Number(type.version) + 1 });
      return { id, company_id: company, version: type.version, status: type.status };
    },
    leaveContext: async (_context: BankingActorContext, query: Parameters<typeof context>[0]) => context(query),
    listLeaveRequests: async (_context: BankingActorContext, query: { search?: string; status?: string }) => {
      const items = requests.filter(
        (entry) =>
          (!query.search ||
            [entry.reference, entry.employee_number, entry.display_name].some((value) =>
              String(value).toLowerCase().includes(query.search!.toLowerCase()),
            )) &&
          (!query.status ||
            entry.status === query.status ||
            (query.status === "pending" && ["pending_manager", "pending_hr"].includes(String(entry.status)))),
      );
      return { items, total: items.length };
    },
    getLeaveRequest: async (ctx: BankingActorContext, _company: string, id: string) => {
      const item = requests.find((entry) => entry.id === id);
      if (!item) throw fail(404, "The leave request is unavailable in your company scope.");
      const { allowed_actions, self_decision_requires_override, evidence } = actionsFor(item, ctx);
      return {
        ...item,
        days: [],
        context: evidence,
        context_unavailable: null,
        allowed_actions,
        self_decision_requires_override,
        history: [],
      };
    },
    createLeaveRequest: async (ctx: BankingActorContext, input: Row) => {
      needs(ctx, "hr.leave.request.create");
      const checked = createHrLeaveRequestSchema.parse(input) as Row & { days: { on_date: string; portion: string }[] };
      calls.push(`request ${JSON.stringify(checked)}`);
      const evidence = context({
        employee_id: String(checked.employee_id),
        leave_type_id: String(checked.leave_type_id),
        from_date: String(checked.from_date),
        to_date: String(checked.to_date),
        ...(checked.document_id ? { document_id: String(checked.document_id) } : {}),
      });
      if (evidence.hash !== checked.expected_evidence_hash)
        throw fail(409, "Leave context changed. Refresh and review the calendar, policy and balance.");
      const total = validate(evidence, checked.days, checked.document_id);
      const who_ = person(String(checked.employee_id));
      const type = typeOf(String(checked.leave_type_id));
      const item: Row = {
        id: `lr-${++next}`,
        reference: code("LVR", requests.length),
        company_id: company,
        employee_id: who_.id,
        employee_number: who_.employee_number,
        display_name: who_.display_name,
        leave_type_id: type.id,
        leave_type: type.name,
        paid: type.paid,
        from_date: checked.from_date,
        to_date: checked.to_date,
        requested_days: fixed(total),
        reason: checked.reason,
        document_id: checked.document_id,
        status: "draft",
        version: 1,
        workflow_managed: true,
        requested_by: who(ctx),
        submitted_by: null,
        manager_user_id: null,
        manager_decided_by: null,
        hr_decided_by: null,
        subject_user_ids: [`user-${who_.id}`],
        requires_hr_approval: checked.days.some(
          (day) => evidence.days.find((entry) => entry.on_date === day.on_date)?.policy?.requires_hr_approval,
        ),
        review_source_hash: evidence.hash,
      };
      requests.push(item);
      return { id: item.id, company_id: company, version: 1, status: "draft" };
    },
    actOnLeaveRequest: async (ctx: BankingActorContext, id: string, input: Row) => {
      calls.push(`act ${JSON.stringify(input)}`);
      const item = requests.find((entry) => entry.id === id)!;
      if (input.expected_version !== item.version) throw fail(409, "This request changed. Refresh its version.");
      const { allowed_actions, evidence } = actionsFor(item, ctx);
      const act = String(input.action);
      if (!allowed_actions.includes(act))
        throw fail(403, "This action is unavailable for the owner, reporting route, approval stage or locked period.");
      if (
        (act === "submit" || act.endsWith("_approve") || act === "cancel_approved") &&
        input.expected_evidence_hash !== evidence.hash
      )
        throw fail(409, "Leave evidence changed. Refresh and review before deciding.");
      if (act === "submit") Object.assign(item, { submitted_by: who(ctx), manager_user_id: evidence.manager_user_id });
      if (act.startsWith("manager_")) item.manager_decided_by = who(ctx);
      if (act.startsWith("hr_")) item.hr_decided_by = who(ctx);
      item.status =
        act === "submit"
          ? "pending_manager"
          : act === "cancel" || act === "cancel_approved"
            ? "cancelled"
            : act.endsWith("_reject")
              ? "rejected"
              : act === "manager_approve" && item.requires_hr_approval
                ? "pending_hr"
                : "approved";
      item.decision_comment = input.reason;
      item.version = Number(item.version) + 1;
      return { id, company_id: company, version: item.version, status: item.status };
    },
    listLeaveBalances: async (
      _context: BankingActorContext,
      query: { as_of: string; employee_id?: string; leave_type_id?: string },
    ) => {
      const items = staff
        .filter((entry) => !query.employee_id || entry.id === query.employee_id)
        .flatMap((entry) =>
          types
            .filter((type) => !query.leave_type_id || type.id === query.leave_type_id)
            .map((type) => balance(entry.id, String(type.id), query.as_of)),
        );
      return { items, total: items.length };
    },
    postLeaveBalance: async (ctx: BankingActorContext, input: Row) => {
      needs(ctx, "hr.leave.balance.adjust");
      const checked = hrLeaveBalancePostingRequestSchema.parse(input) as Row;
      calls.push(`posting ${JSON.stringify(checked)}`);
      const on = String(checked.effective_on);
      if (on > today) throw fail(409, "Balance credits and adjustments cannot be posted in the future.");
      const type = typeOf(String(checked.leave_type_id));
      const rule = policyOn(type, on);
      if (type.status !== "active" || !rule || !type.paid)
        throw fail(409, "Choose an active paid leave type with an effective policy.");
      const before = balance(String(checked.employee_id), String(type.id), on);
      if (before.hash !== checked.expected_balance_hash)
        throw fail(409, "The balance changed. Refresh and review its ledger.");
      const amount = Number(checked.days);
      if (checked.kind === "expiry" ? amount >= 0 : checked.kind !== "adjustment" && amount <= 0)
        throw fail(409, "Opening/accrual/carry-forward must be positive; expiry must be negative.");
      if (amount < 0 && Number(before.available) + amount < 0)
        throw fail(409, "The posting would make the available balance negative.");
      if (amount > 0 && Number(before.balance) + amount > Number(rule.maximum_balance_days))
        throw fail(409, "The posting exceeds the effective maximum leave balance.");
      if (
        ["accrual", "carry_forward", "expiry"].includes(String(checked.kind)) &&
        (!checked.period_start || !checked.period_end)
      )
        throw fail(409, "Accrual, carry-forward and expiry require a completed source period.");
      const posting: Row = {
        id: `leave-posting-${++next}`,
        employee_id: checked.employee_id,
        leave_type_id: checked.leave_type_id,
        kind: checked.kind,
        days: fixed(amount),
        effective_on: on,
        reason: checked.reason,
      };
      postings.push(posting);
      return { id: posting.id, company_id: company, version: 1, status: "posted" };
    },
    leaveLedger: async (
      _context: BankingActorContext,
      query: { employee_id: string; leave_type_id: string; as_of: string },
    ) => {
      const items = postings
        .filter((entry) => entry.employee_id === query.employee_id && entry.leave_type_id === query.leave_type_id)
        .map((entry) => ({
          id: entry.id,
          effective_on: entry.effective_on,
          kind: entry.kind,
          days: entry.days,
          reason: entry.reason,
          source_type: "manual_adjustment",
          source_id: entry.id,
          policy_version_id: null,
          actor_name: "Casey Clerk",
          created_at: "2026-12-04T05:00:00Z",
        }));
      return { balance: balance(query.employee_id, query.leave_type_id, query.as_of), items, total: items.length };
    },
  };
  return { hr, types, requests, postings, calls };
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
const summaryOf = (answer: AssistantAnswer) => JSON.stringify(action(answer).summary);

describe("leave phrasing (H8)", () => {
  it.each([
    ["apply for annual leave for EMP-111 from 7 Dec 2026 to 9 Dec 2026", "hr-leave-request.create"],
    ["request leave for Ali Raza tomorrow", "hr-leave-request.create"],
    ["book sick leave for EMP-111 on 8 Dec 2026", "hr-leave-request.create"],
    ["approve LVR-001", "hr-leave-request.approve"],
    ["grant leave LVR-004", "hr-leave-request.approve"],
    ["reject the leave application for EMP-111 because cover is short", "hr-leave-request.reject"],
    ["reject the application for leave LVR-002", "hr-leave-request.reject"],
    ["cancel leave LVR-002", "hr-leave-request.cancel"],
    ["create a leave type called Study Leave", "hr-leave-type.create"],
    ["change leave type LT-001", "hr-leave-type.update"],
    ["change the leave policy of Annual Leave", "hr-leave-type.update"],
    ["deactivate leave type LT-003", "hr-leave-type.deactivate"],
    ["reactivate LT-003", "hr-leave-type.activate"],
    ["post an opening leave balance for EMP-111", "hr-leave-balance.post"],
    ["adjust the leave balance of EMP-111", "hr-leave-balance.post"],
  ])("%s → %s", (text, id) => {
    expect(recognise(text).definition.id).toBe(id);
  });

  it("reads what was said into the request", () => {
    expect(recognise("apply for annual leave for EMP-111 from 7 Dec 2026 to 9 Dec 2026").request).toEqual({
      fields: { employee: "EMP-111", leave_type: "annual leave", from_date: "7 Dec 2026", to_date: "9 Dec 2026" },
    });
    expect(recognise("request leave for Ali Raza tomorrow").request).toEqual({
      fields: { employee: "Ali Raza", from_date: "tomorrow" },
    });
    expect(recognise("reject the leave application for EMP-111 because cover is short").request).toEqual({
      identifier: "EMP-111",
      fields: { reason: "cover is short" },
    });
    expect(recognise("credit leave accrual for EMP-111").request).toEqual({
      fields: { kind: "accrual", employee: "EMP-111" },
    });
    expect(recognise("post a carry forward of leave for EMP-111").request).toEqual({
      fields: { kind: "carry_forward", employee: "EMP-111" },
    });
  });

  it("leaves recruitment, banking and other words alone", () => {
    expect(recognise("reject APL-001").definition.id).toBe("hr-application.reject");
    expect(recognise("post BP-2026-00000012").definition.id).toBe("bank-payment.post");
    for (const text of ["leave the conversation", "post a journal"]) {
      const step = matchStepRequest(text);
      const found = (step && "definition" in step ? step : matchActionRequest(text))?.definition.id ?? "";
      expect(found).not.toMatch(/^hr-leave/);
    }
  });

  it("keeps leave private", () => {
    for (const text of [
      "apply for annual leave for EMP-111",
      "approve LVR-001",
      "deactivate LT-003",
      "leave balance of EMP-111",
      "pending leave requests",
      "post an opening leave balance for EMP-111",
    ])
      expect(aboutPeople(text), text).toBe(true);
    expect(dayCount("1.0000")).toBe("1 day");
    expect(dayCount("2.5000")).toBe("2.5 days");
  });
});

describe("leave requests (H8)", () => {
  it("charges the working days with HR's evidence; the manager, then someone else in HR approves", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const started = await say(clerk, "apply for annual leave for EMP-111 from 4 Dec 2026 to 8 Dec 2026", [
      "Family wedding",
    ]);
    const summary = summaryOf(started.answer);
    // Friday, Monday and Tuesday: the weekend isn't charged.
    expect(summary).toContain("3 days (4 Dec 2026, 7 Dec 2026, 8 Dec 2026)");
    expect(summary).toContain("10 days of Annual Leave");
    expect(summary).toContain("Maya Manager (reporting manager), then HR");
    const pending = action(started.answer);
    const done = await confirmAction(clerk, started.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.message).toContain("LVR-001");
    expect(sent(fake, "request")).toMatchObject({
      employee_id: "e-111",
      leave_type_id: "lt-1",
      from_date: "2026-12-04",
      to_date: "2026-12-08",
      document_id: null,
      reason: "Family wedding",
      days: [
        { on_date: "2026-12-04", portion: "full" },
        { on_date: "2026-12-07", portion: "full" },
        { on_date: "2026-12-08", portion: "full" },
      ],
    });
    await run(clerk, "submit LVR-001");
    expect(fake.requests[0]!.status).toBe("pending_manager");
    expect(await refusal(runtimeFor(fake, actor("hr")), "approve LVR-001")).toContain("Maya Manager");
    await run(runtimeFor(fake, actor("manager")), "approve LVR-001", ["skip"]);
    expect(fake.requests[0]).toMatchObject({ status: "pending_hr", manager_decided_by: "manager" });
    expect(await refusal(clerk, "approve LVR-001")).toContain("HR needs someone else to decide");
    await run(runtimeFor(fake, actor("hr")), "approve LVR-001", ["skip"]);
    expect(fake.requests[0]).toMatchObject({ status: "approved", hr_decided_by: "hr" });
    expect(sent(fake, "act")).toMatchObject({ action: "hr_approve", override_self_approval: false });
    // Approved leave is cancelled only by an independent HR approver, with a reason.
    expect(await refusal(clerk, "cancel leave LVR-001")).toContain("independent HR approver");
    await run(runtimeFor(fake, actor("hr2")), "cancel leave LVR-001", ["Plans changed"]);
    expect(fake.requests[0]).toMatchObject({ status: "cancelled", decision_comment: "Plans changed" });
    expect(sent(fake, "act")).toMatchObject({ action: "cancel_approved" });
  });

  it("asks for half a day on a single day, and the manager alone approves when HR isn't needed", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    await run(clerk, "request leave for EMP-111 on 10 Dec 2026", ["Annual Leave", "same day", "First half", "skip"]);
    expect(sent(fake, "request")).toMatchObject({ days: [{ on_date: "2026-12-10", portion: "first_half" }] });
    expect(fake.requests[0]!.requested_days).toBe("0.5000");
    await run(clerk, "book sick leave for EMP-111 on 14 Dec 2026", ["15 Dec 2026", "skip"]);
    await run(clerk, "submit LVR-002");
    await run(runtimeFor(fake, actor("manager")), "approve LVR-002", ["skip"]);
    expect(fake.requests[1]!.status).toBe("approved");
  });

  it("asks for a supporting document above the policy's limit", async () => {
    const fake = fakeHr();
    const started = await say(runtimeFor(fake), "book sick leave for EMP-111 from 14 Dec 2026 to 16 Dec 2026");
    expect(action(started.answer).prompt).toContain("supporting document");
    await run(runtimeFor(fake), "book sick leave for EMP-111 from 14 Dec 2026 to 16 Dec 2026", [
      "Medical certificate",
      "Flu",
    ]);
    expect(sent(fake, "request")).toMatchObject({ document_id: "doc-1" });
  });

  it("says what blocks a request: the balance, no working days, a missing manager, an overlap", async () => {
    const fake = fakeHr({ credit: 2 });
    const clerk = runtimeFor(fake);
    const short = await say(clerk, "apply for annual leave for EMP-111 from 7 Dec 2026 to 9 Dec 2026", ["skip"]);
    expect(action(short.answer).note).toContain("Only 2 days of Annual Leave is available");
    const weekend = await say(clerk, "apply for annual leave for EMP-111 from 12 Dec 2026 to 13 Dec 2026", ["skip"]);
    expect(action(weekend.answer).note).toContain("no working days");
    const unrouted = await say(clerk, "apply for annual leave for EMP-112 from 7 Dec 2026 to 7 Dec 2026", [
      "Full day",
      "skip",
    ]);
    expect(action(unrouted.answer).note).toContain("reporting manager needs one active account");
    await run(clerk, "apply for annual leave for EMP-111 from 7 Dec 2026 to 8 Dec 2026", ["skip"]);
    await run(clerk, "submit LVR-001");
    const overlap = await say(clerk, "apply for annual leave for EMP-111 from 8 Dec 2026 to 8 Dec 2026", [
      "Full day",
      "skip",
    ]);
    expect(action(overlap.answer).note).toContain("overlaps this range");
    expect(fake.calls.filter((call) => call.startsWith("request "))).toHaveLength(1);
    // The requester withdraws a pending request; a manager rejects another with a reason.
    await run(clerk, "cancel leave LVR-001", ["skip"]);
    expect(fake.requests[0]!.status).toBe("cancelled");
    await run(clerk, "apply for annual leave for EMP-111 from 10 Dec 2026 to 10 Dec 2026", ["Full day", "skip"]);
    await run(clerk, "submit LVR-002");
    await run(runtimeFor(fake, actor("manager")), "reject the leave request LVR-002 because cover is short");
    expect(fake.requests[1]).toMatchObject({ status: "rejected", decision_comment: "cover is short" });
  });

  it("needs a leave type with a policy first", async () => {
    expect(await refusal(runtimeFor(fakeHr({ types: false })), "apply for leave")).toContain("Create one first");
  });
});

describe("leave types (H8)", () => {
  it("creates paid and unpaid types with the screen's policy defaults", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const made = await run(clerk, "create a leave type called Study Leave", [
      "Yes",
      ...Array.from({ length: 10 }, () => "skip"),
    ]);
    expect(made.done.message).toContain("LT-003");
    expect(sent(fake, "type")).toMatchObject({
      code: "AUTO",
      name: "Study Leave",
      paid: true,
      policy: {
        effective_from: today,
        annual_entitlement_days: "20",
        accrual_method: "annual_grant",
        carry_forward: false,
        maximum_carry_forward_days: "0",
        maximum_balance_days: "40",
        minimum_request_days: "0.5",
        maximum_request_days: "30",
        requires_hr_approval: true,
        applicable_cost_center_ids: [],
        applicable_genders: [],
        document_required_after_days: null,
      },
    });
    await run(clerk, "create a leave type called Unpaid Leave", ["No", ...Array.from({ length: 8 }, () => "skip")]);
    expect(sent(fake, "type")).toMatchObject({
      paid: false,
      policy: { annual_entitlement_days: "0", requires_hr_approval: true, maximum_balance_days: "0" },
    });
    await run(clerk, "create a leave type called Earned Leave", [
      "Yes",
      "24",
      "Accrued monthly",
      "Yes",
      "10",
      "skip",
      "1",
      "15",
      "No",
      "3",
      "1 Jan 2027",
      "skip",
    ]);
    expect(sent(fake, "type")).toMatchObject({
      policy: {
        effective_from: "2027-01-01",
        annual_entitlement_days: "24",
        accrual_method: "monthly_accrual",
        carry_forward: true,
        maximum_carry_forward_days: "10",
        minimum_request_days: "1",
        maximum_request_days: "15",
        requires_hr_approval: false,
        document_required_after_days: "3",
      },
    });
  });

  it("checks the policy limits before saving", async () => {
    const started = await say(runtimeFor(fakeHr()), "create a leave type called Bonus Leave", [
      "Yes",
      "skip",
      "skip",
      "Yes",
      "50",
      ...Array.from({ length: 7 }, () => "skip"),
    ]);
    expect(action(started.answer).note).toContain("Review carry-forward and balance limits");
  });

  it("adds a later policy version, and deactivates only a type nothing pending uses", async () => {
    const fake = fakeHr();
    const clerk = runtimeFor(fake);
    const changed = await say(clerk, "change leave type LT-001", ["Days a year", "24"]);
    expect(action(changed.answer).note).toContain("Say from when the new policy applies");
    await run(clerk, "change leave type LT-001", ["Days a year", "24", "Applies from", "1 Jan 2027"]);
    expect(sent(fake, "policy")).toMatchObject({
      expected_version: 1,
      policy: { effective_from: "2027-01-01", annual_entitlement_days: "24", maximum_balance_days: "40" },
    });
    await run(clerk, "apply for annual leave for EMP-111 from 7 Dec 2026 to 7 Dec 2026", ["Full day", "skip"]);
    const used = await say(clerk, "deactivate leave type LT-001", ["skip"]);
    const failed = await confirmAction(clerk, used.definition, action(used.answer).id, action(used.answer).version);
    expect(failed.state).toBe("failed");
    expect(failed.message).toContain("Resolve drafts/pending leave");
    await run(clerk, "deactivate leave type Sick Leave", ["skip"]);
    expect(fake.types[1]!.status).toBe("inactive");
    await run(clerk, "reactivate LT-002", ["skip"]);
    expect(fake.types[1]!.status).toBe("active");
  });
});

describe("leave balance postings (H8)", () => {
  it("posts an opening balance, an adjustment and an expiry against the balance's hash", async () => {
    const fake = fakeHr({ credit: 0 });
    const clerk = runtimeFor(fake);
    const started = await say(clerk, "post an opening leave balance for EMP-111", [
      "Annual Leave",
      "10",
      "today",
      "Joining balance",
    ]);
    expect(summaryOf(started.answer)).toContain("0 days → 10 days");
    const pending = action(started.answer);
    const done = await confirmAction(clerk, started.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(sent(fake, "posting")).toMatchObject({
      employee_id: "e-111",
      leave_type_id: "lt-1",
      kind: "opening",
      days: "10",
      effective_on: today,
      period_start: null,
      period_end: null,
    });
    await run(clerk, "adjust the leave balance of EMP-111", ["Annual Leave", "-2", "today", "Correction"]);
    expect(sent(fake, "posting")).toMatchObject({ kind: "adjustment", days: "-2" });
    await run(clerk, "post a leave expiry for EMP-111", [
      "Annual Leave",
      "3",
      "today",
      "1 Jan 2026",
      "30 Nov 2026",
      "Year end",
    ]);
    expect(sent(fake, "posting")).toMatchObject({
      kind: "expiry",
      days: "-3",
      period_start: "2026-01-01",
      period_end: "2026-11-30",
    });
  });

  it("refuses more than is available, above the cap, a carry forward the policy doesn't allow, or a future date", async () => {
    const fake = fakeHr({ credit: 5 });
    const clerk = runtimeFor(fake);
    const taken = await say(clerk, "adjust the leave balance of EMP-111", ["Annual Leave", "-8", "today", "Fix"]);
    expect(action(taken.answer).note).toContain("more than the 5 days available");
    const capped = await say(clerk, "post an opening leave balance for EMP-111", [
      "Annual Leave",
      "40",
      "today",
      "Fix",
    ]);
    expect(action(capped.answer).note).toContain("hold at most 40 days");
    const carried = await say(clerk, "post a carry forward of leave for EMP-111", [
      "Annual Leave",
      "2",
      "today",
      "1 Jan 2025",
      "31 Dec 2025",
      "Year end",
    ]);
    expect(action(carried.answer).note).toContain("doesn't carry days forward");
    const future = await say(clerk, "post an opening leave balance for EMP-111", ["Annual Leave", "2", "10 Dec 2026"]);
    expect(JSON.stringify(future.answer)).toContain("doesn't post balances in the future");
    expect(fake.calls.filter((call) => call.startsWith("posting "))).toHaveLength(0);
  });
});

describe("leave questions (H8)", () => {
  const ask = async (fake: Fake, question: string) => {
    const sources = {
      clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
      people: fake.hr,
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, actor("reader"), { company_id: company, question });
    assistantAnswerSchema.parse(answer);
    if (answer.status !== "answered") throw new Error(JSON.stringify(answer));
    return answer;
  };

  it("reads an employee's balances, by number or name and by leave type", async () => {
    const fake = fakeHr();
    const balance = await ask(fake, "leave balance of EMP-111");
    expect(balance.summary).toBe(
      "EMP-111 Ali Raza has 10 days of Annual Leave available, 8 days of Sick Leave available as of 4 Dec 2026.",
    );
    expect(balance.table?.rows).toContainEqual(["Annual Leave", "10 days", "10 days", "0 days", "0 days"]);
    expect(balance.evidence).toEqual([expect.objectContaining({ source: "employee", label: "EMP-111" })]);
    expect((await ask(fake, "how much annual leave does Ali Raza have left?")).summary).toContain(
      "10 days of Annual Leave available",
    );
    expect((await ask(fake, "what is EMP-112's leave balance")).summary).toContain("EMP-112 Sara Khan");
    expect((await ask(fake, "show leave balances")).summary).toContain("Whose leave balance");
    expect((await ask(fake, "leave balance of Nobody Here")).summary).toContain("couldn't find an employee");
  });

  it("lists leave waiting for a decision", async () => {
    const fake = fakeHr();
    expect((await ask(fake, "pending leave requests")).summary).toBe("No leave request is waiting for a decision.");
    const clerk = runtimeFor(fake);
    await run(clerk, "apply for annual leave for EMP-111 from 7 Dec 2026 to 8 Dec 2026", ["skip"]);
    await run(clerk, "submit LVR-001");
    const pending = await ask(fake, "leave requests waiting for approval");
    expect(pending.summary).toBe("1 leave request is waiting for a decision: 1 with reporting managers, 0 with HR.");
    expect(pending.table?.rows).toEqual([
      ["LVR-001", "EMP-111 Ali Raza", "Annual Leave", "7 Dec 2026 to 8 Dec 2026", "2", "Reporting manager"],
    ]);
    expect(pending.evidence).toEqual([expect.objectContaining({ source: "hr-leave-request", label: "LVR-001" })]);
  });
});
