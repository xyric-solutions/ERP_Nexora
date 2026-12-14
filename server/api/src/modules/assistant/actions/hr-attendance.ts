import { randomUUID } from "node:crypto";
import {
  createHrCorrectionRequestSchema,
  createHrOvertimeRequestSchema,
  hrAttendancePeriodActionRequestSchema,
  hrAttendancePeriodQuerySchema,
  hrCorrectionActionRequestSchema,
  hrCorrectionContextQuerySchema,
  hrCorrectionKindSchema,
  hrCorrectionQuerySchema,
  hrOvertimeActionRequestSchema,
  hrOvertimeContextQuerySchema,
  hrOvertimeQuerySchema,
  replaceHrOvertimeRequestSchema,
  updateHrCorrectionRequestSchema,
  type HrAttendancePeriodWorkspace,
  type HrCorrectionDetail,
  type HrCorrectionEvidence,
  type HrOvertimeDetail,
  type HrOvertimeEvidence,
} from "@nexora/contracts";
import type { ActionRequest } from "./engine.js";
import {
  choiceField,
  companyToday,
  parseDate,
  readableDate,
  recordField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldScope,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import { can, decisionReason, findPeople, hiredStages, hr, tolerant } from "./hr-hire.js";
import { clockText, durationText, parseClock, parseDuration, wallClock, zoneOf, zonedInstant } from "./hr-time.js";

/**
 * Attendance from the chat (assistant plan, Phase H, H7): attendance corrections (draft →
 * the employee's reporting manager → HR → approved), overtime requests (the same route, HR
 * setting the approved minutes) and the monthly attendance close (open → process → lock).
 * Everything goes through HR's own repository methods, which check permission, company,
 * the attendance evidence (by its hash), locked periods and the maker-checker rule; HR's
 * own list of allowed actions decides what is offered, and the assistant names who decides.
 * Attendance is about people: everything here is private and never reaches Gemini.
 */

type Correction = HrCorrectionDetail;
type Overtime = HrOvertimeDetail;
type Period = NonNullable<HrAttendancePeriodWorkspace["period"]>;

const corr = () => randomUUID();
const words = (value: string) => value.replaceAll("_", " ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const errorText = (error: unknown) =>
  error && typeof error === "object" && "message" in error ? String(error.message) : "HR couldn't read it.";
const overrideNote =
  "HR lets a super administrator decide their own request only as an audited override, which is made on HR's attendance pages.";

/** A step on an attendance record, with what every attendance step shares. */
function step(
  base: Pick<ActionDefinition, "record" | "noun" | "load" | "missing" | "readBack" | "stateLabel" | "example">,
  definition: Omit<ActionDefinition, "mode" | "available" | "private" | "readBack" | "noun"> &
    Partial<Pick<ActionDefinition, "readBack">>,
): ActionDefinition {
  return {
    ...base,
    mode: "step",
    private: true,
    available: (sources) => Boolean(sources.people),
    expect: () => ({}),
    ...definition,
    readBack: definition.readBack ?? base.readBack,
  } as ActionDefinition;
}

/** An employee on HR's books (hired or still on probation, confirmed or suspended). */
const employeeField = (prompt: string) =>
  recordField(
    "employee",
    "Employee",
    prompt,
    async (action, search) =>
      (await findPeople(action, search))
        .filter((person) => hiredStages.includes(person.status))
        .map((person): RecordChoice => ({
          value: person.id,
          code: person.number,
          name: person.name,
          label: `${person.number} · ${person.name}`,
        })),
    { noun: "employee", sends: "employee_id" },
  );

/** "Absent · General (09:00–17:00) · no punches" — a day as HR's attendance evidence reads it. */
function dayText(day: HrCorrectionEvidence["day"]) {
  const zone = day.time_zone ?? "UTC";
  const at = (instant: string | null) => (instant ? wallClock(instant, zone).time : "—");
  const shift = day.shift_name
    ? `${day.shift_name}${day.scheduled_start && day.scheduled_end ? ` (${at(day.scheduled_start)}–${at(day.scheduled_end)}, ${zone})` : ""}`
    : "no shift";
  const punches = day.punch_count
    ? `in ${at(day.first_in)}, out ${at(day.last_out)}`
    : day.punches === null
      ? "punches not visible to you"
      : "no punches";
  return [capital(words(day.status)), shift, punches, day.late_minutes ? `${day.late_minutes} min late` : ""]
    .filter(Boolean)
    .join(" · ");
}

// ——— Attendance corrections ———

const correctionKinds: Record<string, { label: string; in: boolean; out: boolean }> = {
  missing_in: { label: "Missing check-in", in: true, out: false },
  missing_out: { label: "Missing check-out", in: false, out: true },
  incorrect_attendance: { label: "Incorrect attendance", in: true, out: true },
  official_duty: { label: "Official duty", in: false, out: false },
};
const correctionStates: Record<string, string> = {
  draft: "is a draft; submit it to the reporting manager next",
  pending_manager: "is waiting for the reporting manager",
  pending_hr: "is waiting for HR",
  approved: "is approved and applied to attendance",
  rejected: "was rejected",
  cancelled: "was cancelled",
};

async function correctionsOf(action: ActionContext, search = "") {
  return (
    await hr(action).listCorrections(
      action.context,
      hrCorrectionQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        limit: 100,
      }),
    )
  ).items;
}
const correctionDetail = (action: ActionContext, id: string) =>
  hr(action).getCorrection(action.context, action.company, id);

/** The evidence HR keeps for an employee's day: what was recorded, and what blocks a correction. */
async function correctionEvidence(action: ActionContext, employee: string, day: string) {
  return (
    await hr(action).getCorrectionContext(
      action.context,
      hrCorrectionContextQuerySchema.parse({ company_id: action.company, on_date: day, employee_id: employee }),
    )
  ).evidence;
}

/** The work date, read with HR's evidence for that day (its hash is sent with the request). */
const correctionDateField: ActionField = {
  key: "work_date",
  label: "Work date",
  prompt: "Which day needs correcting?",
  required: true,
  input: "date",
  async choices() {
    return [
      { label: "Yesterday", value: "yesterday" },
      { label: "Today", value: "today" },
    ];
  },
  async parse(text, action, scope) {
    const today = await companyToday(action);
    const day = parseDate(text, today);
    if (!day) return { error: "Enter a date such as yesterday, 2 Dec 2026 or 02/12/2026 (day first)." };
    if (day > today)
      return { error: "Attendance can be corrected only for a day that has started: give an earlier date." };
    const employee = scope.values.employee?.value;
    if (!employee) return { error: "Choose the employee first." };
    let evidence: HrCorrectionEvidence | null;
    try {
      evidence = await correctionEvidence(action, employee, day);
    } catch (error) {
      return { error: `HR can't read that day's attendance: ${errorText(error)}` };
    }
    if (!evidence) return { error: "HR has no attendance for that employee on that day." };
    if (evidence.period_locked)
      return { error: `Attendance for ${readableDate(day).replace(/^\d+ /, "")} is locked, so it can't be corrected.` };
    return {
      value: day,
      display: readableDate(day),
      meta: {
        hash: evidence.hash,
        zone: evidence.day.time_zone ?? (await zoneOf(action)),
        day: dayText(evidence.day),
        first_in: evidence.day.first_in ?? "",
        start: evidence.day.scheduled_start ?? "",
        manager: evidence.manager_name ?? "",
        blockers: evidence.blockers.join(" "),
      },
    };
  },
};

/** A check-in or check-out time on the work date ("9:05", "5:30 pm"), kept as typed until saved. */
const timeField = (key: "stated_in" | "stated_out", label: string, prompt: string): ActionField => ({
  key,
  label,
  prompt,
  required: true,
  // While editing a draft the kind may not be in the answers: then the time can still be changed.
  applies: (scope) => {
    const kind = scope.values.kind?.value;
    return !kind || Boolean(correctionKinds[kind]?.[key === "stated_in" ? "in" : "out"]);
  },
  async parse(text) {
    const minutes = parseClock(text);
    if (minutes === undefined) return { error: 'Give a time such as "9:05", "17:30" or "5:30 pm".' };
    return { value: clockText(minutes), display: clockText(minutes) };
  },
});

const correctionFields: readonly ActionField[] = [
  choiceField("kind", "Correction", "What needs correcting?", async () =>
    hrCorrectionKindSchema.options.map((value) => ({ label: correctionKinds[value]!.label, value })),
  ),
  timeField("stated_in", "Check-in", "What time did they actually check in?"),
  timeField("stated_out", "Check-out", "What time did they actually check out?"),
  decisionReason("Why is it being corrected? (For example, the device was down.)", true),
];

/** The instants HR stores: the times on the work date in the shift's zone; a check-out before the check-in is the next day's. */
function correctionTimes(
  kind: string,
  inText: string | undefined,
  outText: string | undefined,
  day: string,
  zone: string,
  firstIn: string,
  start: string,
) {
  const shape = correctionKinds[kind]!;
  const instant = (text: string) => {
    const minutes = parseClock(text)!;
    return zonedInstant(day, Math.floor(minutes / 60), minutes % 60, zone);
  };
  const nextDay = (at: string) => new Date(Date.parse(at) + 86_400_000).toISOString();
  const stated_in = shape.in && inText ? instant(inText) : null;
  let stated_out = shape.out && outText ? instant(outText) : null;
  const after = stated_in ?? (firstIn || start || null);
  if (stated_out && after && Date.parse(stated_out) <= Date.parse(after)) stated_out = nextDay(stated_out);
  return { stated_in, stated_out };
}

function correctionTarget(item: Correction): ActionTarget {
  const zone = item.evidence?.day.time_zone ?? "UTC";
  const time = (instant: string | null) => (instant ? wallClock(instant, zone).time : null);
  const shown = (value: string | null) => (value ? { value, display: value } : null);
  return {
    id: item.id,
    code: item.reference,
    name: `${item.employee_number} ${item.display_name.replace(/\s+/g, " ")} on ${readableDate(item.work_date)}`,
    version: item.version,
    state: item.status,
    record: item,
    values: {
      kind: { value: item.kind, display: correctionKinds[item.kind]!.label },
      stated_in: shown(time(item.stated_in)),
      stated_out: shown(time(item.stated_out)),
      reason: { value: item.reason, display: item.reason },
    },
    facts: [
      { field: "Correction", value: `${item.reference} · ${correctionKinds[item.kind]!.label}` },
      { field: "Employee", value: `${item.employee_number} · ${item.display_name.replace(/\s+/g, " ")}` },
      { field: "Work date", value: readableDate(item.work_date) },
      ...(item.stated_in ? [{ field: "Stated check-in", value: `${time(item.stated_in)} (${zone})` }] : []),
      ...(item.stated_out ? [{ field: "Stated check-out", value: `${time(item.stated_out)} (${zone})` }] : []),
      ...(item.evidence ? [{ field: "Recorded", value: dayText(item.evidence.day) }] : []),
      ...(item.manager_name ? [{ field: "Reporting manager", value: item.manager_name }] : []),
    ],
  };
}
const correctionOf = (target: ActionTarget) => target.record as Correction;

async function correctionReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = await tolerant(() => correctionDetail(action, id));
  if (!item) return undefined;
  return {
    name: `${item.employee_number} ${item.display_name.replace(/\s+/g, " ")} on ${readableDate(item.work_date)}`,
    evidence: {
      source: "hr-attendance-correction",
      record_id: item.id,
      label: item.reference,
      detail: `${item.display_name.replace(/\s+/g, " ")} · ${readableDate(item.work_date)} · ${correctionKinds[item.kind]!.label} · ${words(item.status)}`,
    },
    facts: {
      state: item.status,
      kind: item.kind,
      allowed: item.allowed_actions.join(","),
      override: String(item.self_decision_requires_override),
    },
  };
}

const correction = {
  record: "hr-correction",
  noun: "attendance correction",
  example: "ACR-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const found = await correctionsOf(action, wanted);
    const byCode = found.filter((item) => item.reference.toLowerCase() === wanted.toLowerCase());
    // By employee: their one open request.
    const open = found.filter((item) => ["draft", "pending_manager", "pending_hr"].includes(item.status));
    const item = byCode.length === 1 ? byCode[0] : byCode.length === 0 && open.length === 1 ? open[0] : undefined;
    return item ? correctionTarget(await correctionDetail(action, item.id)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one attendance correction "${identifier.trim()}". Name it by its code, such as ACR-001, or the employee when they have one open correction.`,
  readBack: correctionReadBack,
  stateLabel: (state: string) => correctionStates[state],
};

/** Why HR won't let this user take a correction or overtime step, when its allowed actions leave it out. */
function unavailableStep(
  kind: "correction" | "overtime",
  verb: "submit" | "decide" | "cancel",
  item: Correction | Overtime,
  action: ActionContext,
) {
  const evidence =
    "attendance" in (item.evidence ?? {})
      ? (item.evidence as HrOvertimeEvidence).attendance
      : (item.evidence as HrCorrectionEvidence | null);
  const blockers = (item.evidence?.blockers ?? []).join(" ");
  const noun = kind === "correction" ? "correction" : "overtime request";
  const permission = `hr.attendance.${kind}`;
  if (evidence?.period_locked) return `Attendance for that month is locked, so the ${noun} can't change.`;
  if (!item.workflow_managed) return `This is an older ${noun}, kept by HR as read-only history.`;
  if (verb === "submit") {
    if (item.requested_by !== action.context.actor.userId)
      return `Only the person who raised the ${noun} can submit it.`;
    if (!can(action, `${permission}.submit`)) return `Submitting needs ${permission}.submit permission.`;
    if (blockers) return `HR can't take it forward yet: ${blockers}`;
    if (!evidence?.manager_user_id)
      return "The employee's reporting manager needs an active user account with access to this company before it can be submitted.";
  }
  if (verb === "cancel") {
    if (item.requested_by !== action.context.actor.userId)
      return `Only the person who raised the ${noun} can cancel it.`;
    if (!can(action, `${permission}.cancel`)) return `Cancelling needs ${permission}.cancel permission.`;
  }
  if (verb === "decide") {
    if (item.status === "pending_manager" && item.manager_user_id !== action.context.actor.userId)
      return `It is waiting for ${"manager_name" in item && item.manager_name ? item.manager_name : "the employee's reporting manager"}, who decides it first.`;
    if (item.self_decision_requires_override)
      return `You raised, submitted or are the subject of it${item.status === "pending_hr" ? ", or decided it as manager" : ""}, so HR needs someone else to decide. ${overrideNote}`;
    const stage = item.status === "pending_manager" ? "manager" : "hr";
    if (!can(action, `${permission}.${stage}_approve`) && !can(action, `${permission}.${stage}_reject`))
      return `Deciding at this stage needs ${permission}.${stage}_approve (or _reject) permission.`;
    if (blockers) return `HR can't approve it while: ${blockers}`;
  }
  return `HR doesn't allow that on this ${noun} for you right now.`;
}

function decisionReady(kind: "correction" | "overtime", decision: "approve" | "reject") {
  return async (action: ActionContext, target: ActionTarget) => {
    const item = target.record as Correction | Overtime;
    const stage = item.status === "pending_manager" ? "manager" : "hr";
    return item.allowed_actions.includes(`${stage}_${decision}` as never)
      ? undefined
      : unavailableStep(kind, "decide", item, action);
  };
}
const offeredWhen = (wanted: string) => (facts: Record<string, string>) =>
  (facts.allowed ?? "").split(",").some((entry) => entry === wanted || entry.endsWith(`_${wanted}`));

async function correctionAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "submit" | "cancel" | "manager_approve" | "manager_reject" | "hr_approve" | "hr_reject",
  reason: string,
) {
  const item = correctionOf(target);
  await hr(action).actOnCorrection(
    action.context,
    item.id,
    hrCorrectionActionRequestSchema.parse({
      company_id: action.company,
      expected_version: item.version,
      action: act,
      reason,
      expected_evidence_hash: item.evidence?.hash ?? null,
      override_self_approval: false,
    }),
    key,
    corr(),
  );
  return { id: item.id };
}

const correctionActions: ActionDefinition[] = [
  {
    id: "hr-correction.create",
    mode: "create",
    record: "hr-correction",
    noun: "attendance correction",
    label: "New attendance correction",
    permissions: ["hr.attendance.correction.read", "hr.attendance.correction.create"],
    private: true,
    fields: [employeeField("Whose attendance needs correcting?"), correctionDateField, ...correctionFields],
    form: {
      schema: createHrCorrectionRequestSchema,
      set: {
        company_id: "The company in use.",
        expected_evidence_hash: "HR's attendance evidence for the day, read when the date is given.",
      },
    },
    available: (sources) => Boolean(sources.people),
    problem: (values) => {
      const kind = valueOf(values, "kind");
      const zone = values.work_date?.meta?.zone;
      if (!kind || !zone) return undefined;
      const shape = correctionKinds[kind]!;
      if (shape.in && !valueOf(values, "stated_in")) return "Give the check-in time.";
      if (shape.out && !valueOf(values, "stated_out")) return "Give the check-out time.";
      const meta = values.work_date!.meta!;
      const times = correctionTimes(
        kind,
        valueOf(values, "stated_in"),
        valueOf(values, "stated_out"),
        valueOf(values, "work_date")!,
        zone,
        meta.first_in ?? "",
        meta.start ?? "",
      );
      if (
        times.stated_in &&
        times.stated_out &&
        Date.parse(times.stated_out) - Date.parse(times.stated_in) > 86_400_000
      )
        return "The check-out must be within 24 hours of the check-in.";
      return undefined;
    },
    async preview(_action, values) {
      const meta = values.work_date?.meta;
      if (!meta) return {};
      return {
        rows: [
          { field: "Recorded that day", value: meta.day ?? "—" },
          { field: "Times read in", value: meta.zone ?? "UTC" },
          {
            field: "Decided by",
            value: meta.manager
              ? `${meta.manager} (reporting manager), then HR`
              : "The reporting manager, then HR (no manager with a user account is on record yet)",
          },
          ...(meta.blockers ? [{ field: "Before it can be submitted", value: meta.blockers }] : []),
        ],
      };
    },
    async execute(action, values, key) {
      const meta = values.work_date!.meta!;
      const kind = valueOf(values, "kind")!;
      const saved = await hr(action).createCorrection(
        action.context,
        createHrCorrectionRequestSchema.parse({
          company_id: action.company,
          employee_id: valueOf(values, "employee"),
          work_date: valueOf(values, "work_date"),
          kind,
          ...correctionTimes(
            kind,
            valueOf(values, "stated_in"),
            valueOf(values, "stated_out"),
            valueOf(values, "work_date")!,
            meta.zone!,
            meta.first_in ?? "",
            meta.start ?? "",
          ),
          reason: valueOf(values, "reason") ?? "",
          expected_evidence_hash: meta.hash,
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: correctionReadBack,
    expect: (values) => ({ state: "draft", kind: valueOf(values, "kind") ?? "" }),
    notice:
      "It is saved as a draft with the next ACR code. Submitted, it goes to the employee's reporting manager, then HR; once approved it changes that day's attendance.",
  },
  {
    ...correction,
    id: "hr-correction.update",
    mode: "update",
    label: "Change attendance correction",
    permissions: ["hr.attendance.correction.read", "hr.attendance.correction.create"],
    private: true,
    fields: correctionFields,
    available: (sources) => Boolean(sources.people),
    ready: async (action, target) => {
      const item = correctionOf(target);
      if (item.can_edit) return undefined;
      if (item.status !== "draft")
        return `${item.reference} ${correctionStates[item.status] ?? `is ${words(item.status)}`}, so its details can't change. Only a draft can be edited.`;
      return item.requested_by === action.context.actor.userId
        ? "HR doesn't allow editing it right now (its month may be locked)."
        : "Only the person who raised it can edit the draft.";
    },
    problem: (values, target) => {
      const item = correctionOf(target!);
      const kind = valueOf(values, "kind") ?? item.kind;
      const shape = correctionKinds[kind]!;
      const current = (key: string) => (key in values ? valueOf(values, key) : target!.values[key]?.value);
      if (shape.in && !current("stated_in")) return "Give the check-in time.";
      if (shape.out && !current("stated_out")) return "Give the check-out time.";
      return undefined;
    },
    async execute(action, values, key, target) {
      const item = correctionOf(target!);
      const current = (field: string) => (field in values ? valueOf(values, field) : target!.values[field]?.value);
      const kind = current("kind")!;
      const zone = item.evidence?.day.time_zone ?? (await zoneOf(action));
      await hr(action).updateCorrection(
        action.context,
        item.id,
        updateHrCorrectionRequestSchema.parse({
          company_id: action.company,
          expected_version: item.version,
          kind,
          ...correctionTimes(
            kind,
            current("stated_in"),
            current("stated_out"),
            item.work_date,
            zone,
            item.evidence?.day.first_in ?? "",
            item.evidence?.day.scheduled_start ?? "",
          ),
          reason: current("reason") ?? "",
          expected_evidence_hash: item.evidence?.hash,
        }),
        key,
        corr(),
      );
      return { id: item.id };
    },
    expect: (values, target) => ({ kind: valueOf(values, "kind") ?? correctionOf(target!).kind }),
    notice: "It stays a draft with the same code.",
  },
  step(correction, {
    id: "hr-correction.submit",
    label: "Submit",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    permissions: ["hr.attendance.correction.read", "hr.attendance.correction.submit"],
    fields: [],
    offer: offeredWhen("submit"),
    ready: async (action, target) =>
      correctionOf(target).allowed_actions.includes("submit")
        ? undefined
        : unavailableStep("correction", "submit", correctionOf(target), action),
    notice: "It goes to the employee's reporting manager, then HR.",
    execute: (action, _values, key, target) => correctionAct(action, target!, key, "submit", ""),
    expect: () => ({ state: "pending_manager" }),
  }),
  ...(["approve", "reject"] as const).map((decision) =>
    step(correction, {
      id: `hr-correction.${decision}`,
      label: decision === "approve" ? "Approve" : "Reject",
      done: decision === "approve" ? "Approved" : "Rejected",
      verbs: decision === "approve" ? ["approve"] : ["reject", "decline"],
      from: ["pending_manager", "pending_hr"],
      permissions: ["hr.attendance.correction.read"],
      fields: [
        decisionReason(
          decision === "approve" ? "Any note with the approval? Skip if none." : "Why is it rejected?",
          decision === "reject",
        ),
      ],
      offer: offeredWhen(decision),
      ready: decisionReady("correction", decision),
      notice:
        decision === "approve"
          ? "The manager's approval sends it to HR; HR's approval applies it to that day's attendance."
          : "A rejected correction is closed; a new one can be raised.",
      execute: (action, values, key, target) =>
        correctionAct(
          action,
          target!,
          key,
          `${correctionOf(target!).status === "pending_manager" ? "manager" : "hr"}_${decision}`,
          valueOf(values, "reason") ?? "",
        ),
      expect: (_values, target) => ({
        state:
          decision === "reject"
            ? "rejected"
            : correctionOf(target!).status === "pending_manager"
              ? "pending_hr"
              : "approved",
      }),
    }),
  ),
  step(correction, {
    id: "hr-correction.cancel",
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel", "withdraw", "remove", "delete"],
    from: ["draft", "pending_manager", "pending_hr"],
    permissions: ["hr.attendance.correction.read", "hr.attendance.correction.cancel"],
    fields: [decisionReason("Why is it cancelled? Skip if you'd rather not say.", false)],
    manual: true,
    manualHint: (code) => `To withdraw it, ask "cancel attendance correction ${code}".`,
    ready: async (action, target) =>
      correctionOf(target).allowed_actions.includes("cancel")
        ? undefined
        : unavailableStep("correction", "cancel", correctionOf(target), action),
    notice: "HR keeps it as cancelled; attendance stays as recorded.",
    execute: (action, values, key, target) =>
      correctionAct(action, target!, key, "cancel", valueOf(values, "reason") ?? ""),
    expect: () => ({ state: "cancelled" }),
  }),
];

// ——— Overtime requests ———

const overtimeStates: Record<string, string> = {
  draft: "is a draft; submit it to the reporting manager next",
  pending_manager: "is waiting for the reporting manager",
  pending_hr: "is waiting for HR, who sets the approved minutes",
  approved: "is approved",
  rejected: "was rejected",
  cancelled: "was cancelled",
};
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
const previousMonth = (month: string) => {
  const date = new Date(`${month}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 10);
};

/** Overtime is listed month by month: this month's first, then up to a year back. */
async function findOvertime(action: ActionContext, search: string) {
  let month = monthOf(await companyToday(action));
  for (let step = 0; step < 13; step++, month = previousMonth(month)) {
    const found = (
      await hr(action).listOvertime(
        action.context,
        hrOvertimeQuerySchema.parse({ company_id: action.company, month, search: search.slice(0, 100), limit: 50 }),
      )
    ).items;
    if (found.length) return found;
  }
  return [];
}
const overtimeDetail = (action: ActionContext, id: string) =>
  hr(action).getOvertime(action.context, action.company, id);

async function overtimeEvidence(action: ActionContext, employee: string, day: string) {
  const context = await hr(action).overtimeContext(
    action.context,
    hrOvertimeContextQuerySchema.parse({ company_id: action.company, on_date: day, employee_id: employee }),
  );
  return context.evidence;
}
const ruleText = (rule: HrOvertimeEvidence["rule"]) =>
  rule
    ? `${rule.category} days: at least ${durationText(rule.minimum_minutes)}, at most ${durationText(rule.daily_cap_minutes)} a day`
    : "none";

const overtimeDateField: ActionField = {
  key: "work_date",
  label: "Work date",
  prompt: "Which day was the overtime worked?",
  required: true,
  input: "date",
  async choices() {
    return [
      { label: "Yesterday", value: "yesterday" },
      { label: "Today", value: "today" },
    ];
  },
  async parse(text, action, scope) {
    const today = await companyToday(action);
    const day = parseDate(text, today);
    if (!day) return { error: "Enter a date such as yesterday, 2 Dec 2026 or 02/12/2026 (day first)." };
    if (day > today) return { error: "Overtime is requested for a day already worked: give an earlier date." };
    const employee = scope.values.employee?.value;
    if (!employee) return { error: "Choose the employee first." };
    let evidence: HrOvertimeEvidence | null;
    try {
      evidence = await overtimeEvidence(action, employee, day);
    } catch (error) {
      return { error: `HR can't read that day's attendance: ${errorText(error)}` };
    }
    if (!evidence) return { error: "HR has no attendance for that employee on that day." };
    if (evidence.attendance.period_locked)
      return { error: "Attendance for that month is locked, so overtime can't be requested for it." };
    if (!evidence.rule)
      return {
        error: `HR has no overtime rule for ${evidence.category} days on that date, and overtime is requested under one. Someone with hr.attendance.overtime_rule.manage sets it up on HR's Overtime page.`,
      };
    return {
      value: day,
      display: readableDate(day),
      meta: {
        hash: evidence.hash,
        category: evidence.category,
        eligible: String(evidence.eligible_minutes),
        minimum: String(evidence.rule.minimum_minutes),
        rule: ruleText(evidence.rule),
        day: dayText(evidence.attendance.day),
        manager: evidence.attendance.manager_name ?? "",
        blockers: evidence.blockers.join(" "),
      },
    };
  },
};
const minutesField = (key: string, label: string, prompt: string, required = true): ActionField => ({
  key,
  label,
  prompt,
  required,
  async parse(text) {
    const minutes = parseDuration(text);
    if (!minutes || minutes < 1 || minutes > 1440)
      return {
        error:
          'Give the overtime as minutes or hours, such as "90 minutes", "1.5 hours" or "2h 30m" (at most 24 hours).',
      };
    return { value: String(minutes), display: durationText(minutes) };
  },
});

function overtimeTarget(item: Overtime): ActionTarget {
  const name = item.display_name.replace(/\s+/g, " ");
  return {
    id: item.id,
    code: item.reference,
    name: `${item.employee_number} ${name} on ${readableDate(item.work_date)}`,
    version: item.version,
    state: item.status,
    record: item,
    values: {
      requested_minutes: { value: String(item.requested_minutes), display: durationText(item.requested_minutes) },
      reason: { value: item.reason, display: item.reason },
    },
    facts: [
      { field: "Overtime", value: `${item.reference} · ${capital(item.category)} day` },
      { field: "Employee", value: `${item.employee_number} · ${name}` },
      { field: "Work date", value: readableDate(item.work_date) },
      { field: "Requested", value: durationText(item.requested_minutes) },
      ...(item.approved_minutes ? [{ field: "Approved", value: durationText(item.approved_minutes) }] : []),
      ...(item.evidence
        ? [
            { field: "Evidenced overtime", value: durationText(item.evidence.eligible_minutes) },
            { field: "Recorded", value: dayText(item.evidence.attendance.day) },
          ]
        : item.evidence_unavailable
          ? [{ field: "Evidence", value: item.evidence_unavailable }]
          : []),
    ],
  };
}
const overtimeOf = (target: ActionTarget) => target.record as Overtime;

async function overtimeReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = await tolerant(() => overtimeDetail(action, id));
  if (!item) return undefined;
  return {
    name: `${item.employee_number} ${item.display_name.replace(/\s+/g, " ")} on ${readableDate(item.work_date)}`,
    evidence: {
      source: "hr-overtime",
      record_id: item.id,
      label: item.reference,
      detail: `${item.display_name.replace(/\s+/g, " ")} · ${readableDate(item.work_date)} · ${durationText(item.approved_minutes ?? item.requested_minutes)} ${item.category} · ${words(item.status)}`,
    },
    facts: {
      state: item.status,
      minutes: String(item.requested_minutes),
      approved: String(item.approved_minutes ?? ""),
      allowed: item.allowed_actions.join(","),
    },
  };
}

const overtime = {
  record: "hr-overtime",
  noun: "overtime request",
  example: "OT-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const found = await findOvertime(action, wanted);
    const byCode = found.filter((item) => item.reference.toLowerCase() === wanted.toLowerCase());
    const open = found.filter((item) => ["draft", "pending_manager", "pending_hr"].includes(item.status));
    const item = byCode.length === 1 ? byCode[0] : byCode.length === 0 && open.length === 1 ? open[0] : undefined;
    return item ? overtimeTarget(await overtimeDetail(action, item.id)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one overtime request "${identifier.trim()}" in the last year. Name it by its code, such as OT-001, or the employee when they have one open request.`,
  readBack: overtimeReadBack,
  stateLabel: (state: string) => overtimeStates[state],
};

async function overtimeAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "submit" | "cancel" | "manager_approve" | "manager_reject" | "hr_approve" | "hr_reject",
  reason: string,
  approved?: number,
) {
  const item = overtimeOf(target);
  await hr(action).actOnOvertime(
    action.context,
    item.id,
    hrOvertimeActionRequestSchema.parse({
      company_id: action.company,
      expected_version: item.version,
      action: act,
      ...(item.evidence ? { expected_evidence_hash: item.evidence.hash } : {}),
      ...(approved ? { approved_minutes: approved } : {}),
      reason,
      override_self_approval: false,
    }),
    key,
    corr(),
  );
  return { id: item.id };
}

const overtimeActions: ActionDefinition[] = [
  {
    id: "hr-overtime.create",
    mode: "create",
    record: "hr-overtime",
    noun: "overtime request",
    label: "New overtime request",
    permissions: ["hr.attendance.overtime.read", "hr.attendance.overtime.create"],
    private: true,
    fields: [
      employeeField("Who worked the overtime?"),
      overtimeDateField,
      minutesField("requested_minutes", "Requested", "How much overtime, in minutes or hours?"),
      decisionReason("What was it for?", true),
    ],
    form: {
      schema: createHrOvertimeRequestSchema,
      set: {
        company_id: "The company in use.",
        expected_evidence_hash: "HR's attendance evidence for the day, read when the date is given.",
      },
    },
    available: (sources) => Boolean(sources.people),
    async preview(_action, values) {
      const meta = values.work_date?.meta;
      if (!meta) return {};
      const asked = Number(valueOf(values, "requested_minutes") ?? 0);
      const eligible = Number(meta.eligible ?? 0);
      const minimum = Number(meta.minimum ?? 1);
      return {
        rows: [
          { field: "Recorded that day", value: meta.day ?? "—" },
          { field: "Evidenced overtime", value: `${durationText(eligible)} (${meta.category} day)` },
          { field: "Overtime rule", value: meta.rule ?? "—" },
          {
            field: "Decided by",
            value: meta.manager ? `${meta.manager} (reporting manager), then HR` : "The reporting manager, then HR",
          },
          ...(asked > eligible || asked < minimum
            ? [
                {
                  field: "Before it can be submitted",
                  value: `HR submits only between the rule's minimum (${durationText(minimum)}) and the evidenced overtime (${durationText(eligible)}); it can be saved as a draft meanwhile.`,
                },
              ]
            : []),
          ...(meta.blockers ? [{ field: "HR notes", value: meta.blockers }] : []),
        ],
      };
    },
    async execute(action, values, key) {
      const saved = await hr(action).createOvertime(
        action.context,
        createHrOvertimeRequestSchema.parse({
          company_id: action.company,
          employee_id: valueOf(values, "employee"),
          work_date: valueOf(values, "work_date"),
          requested_minutes: Number(valueOf(values, "requested_minutes")),
          reason: valueOf(values, "reason") ?? "",
          expected_evidence_hash: values.work_date!.meta!.hash,
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: overtimeReadBack,
    expect: (values) => ({ state: "draft", minutes: valueOf(values, "requested_minutes") ?? "" }),
    notice:
      "It is saved as a draft with the next OT code. Submitted, it goes to the reporting manager, then HR, who sets the approved minutes; payroll pays only approved overtime.",
  },
  {
    ...overtime,
    id: "hr-overtime.update",
    mode: "update",
    label: "Change overtime request",
    permissions: ["hr.attendance.overtime.read", "hr.attendance.overtime.create"],
    private: true,
    fields: [
      minutesField("requested_minutes", "Requested", "How much overtime, in minutes or hours?"),
      decisionReason("What was it for?", true),
    ],
    available: (sources) => Boolean(sources.people),
    ready: async (action, target) => {
      const item = overtimeOf(target);
      if (item.can_edit) return undefined;
      if (item.status !== "draft")
        return `${item.reference} ${overtimeStates[item.status] ?? `is ${words(item.status)}`}, so it can't change. Only a draft can be edited.`;
      if (!item.evidence)
        return `HR can't read that day's attendance now: ${item.evidence_unavailable ?? "it is unavailable"}.`;
      return item.requested_by === action.context.actor.userId
        ? "HR doesn't allow editing it right now (its month may be locked)."
        : "Only the person who raised it can edit the draft.";
    },
    async execute(action, values, key, target) {
      const item = overtimeOf(target!);
      const saved = await hr(action).replaceOvertime(
        action.context,
        item.id,
        replaceHrOvertimeRequestSchema.parse({
          company_id: action.company,
          expected_version: item.version,
          work_date: item.work_date,
          requested_minutes: Number(valueOf(values, "requested_minutes") ?? item.requested_minutes),
          reason: valueOf(values, "reason") ?? item.reason,
          expected_evidence_hash: item.evidence!.hash,
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    expect: (values, target) => ({
      state: "draft",
      minutes: valueOf(values, "requested_minutes") ?? String(overtimeOf(target!).requested_minutes),
    }),
    notice:
      "HR keeps overtime terms unchanged once saved: the draft is cancelled and a corrected draft with a new OT code replaces it, both recorded in its history.",
  },
  step(overtime, {
    id: "hr-overtime.submit",
    label: "Submit",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    permissions: ["hr.attendance.overtime.read", "hr.attendance.overtime.submit"],
    fields: [],
    offer: offeredWhen("submit"),
    ready: async (action, target) => {
      const item = overtimeOf(target);
      if (!item.allowed_actions.includes("submit")) return unavailableStep("overtime", "submit", item, action);
      const eligible = item.evidence?.eligible_minutes ?? 0;
      const minimum = item.evidence?.rule?.minimum_minutes ?? 1;
      return item.requested_minutes > eligible || item.requested_minutes < minimum
        ? `${item.reference} asks for ${durationText(item.requested_minutes)}, and HR submits only between the rule's minimum (${durationText(minimum)}) and the evidenced overtime (${durationText(eligible)}). Change the minutes first: ask "change overtime ${item.reference}".`
        : undefined;
    },
    notice: "It goes to the employee's reporting manager, then HR.",
    execute: (action, _values, key, target) => overtimeAct(action, target!, key, "submit", ""),
    expect: () => ({ state: "pending_manager" }),
  }),
  step(overtime, {
    id: "hr-overtime.approve",
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["pending_manager", "pending_hr"],
    permissions: ["hr.attendance.overtime.read"],
    fields: [
      {
        ...minutesField(
          "approved_minutes",
          "Approved",
          "How much do you approve? Skip to approve what was requested.",
          false,
        ),
        // HR sets the approved minutes at its own stage; the manager reviews what was requested.
        applies: (scope: FieldScope) => scope.values._stage?.value === "hr",
        skipped: "As requested",
      },
      decisionReason("Any note with the approval? Skip if none.", false),
    ],
    given: (target) => ({
      _stage: { value: overtimeOf(target).status === "pending_manager" ? "manager" : "hr", display: "" },
    }),
    offer: offeredWhen("approve"),
    ready: decisionReady("overtime", "approve"),
    problem: (values, target) => {
      const item = overtimeOf(target!);
      const minutes = Number(valueOf(values, "approved_minutes") ?? item.requested_minutes);
      const eligible = item.evidence?.eligible_minutes ?? 0;
      const minimum = item.evidence?.rule?.minimum_minutes ?? 1;
      return minutes > eligible || minutes < minimum
        ? `HR approves between the rule's minimum (${durationText(minimum)}) and the evidenced overtime (${durationText(eligible)}).`
        : undefined;
    },
    notice: "The manager's approval sends it to HR; HR's approval fixes the approved minutes, which payroll pays.",
    execute: (action, values, key, target) => {
      const item = overtimeOf(target!);
      const hrStage = item.status === "pending_hr";
      return overtimeAct(
        action,
        target!,
        key,
        hrStage ? "hr_approve" : "manager_approve",
        valueOf(values, "reason") ?? "",
        hrStage ? Number(valueOf(values, "approved_minutes") ?? item.requested_minutes) : undefined,
      );
    },
    expect: (values, target) =>
      overtimeOf(target!).status === "pending_manager"
        ? { state: "pending_hr" }
        : {
            state: "approved",
            approved: valueOf(values, "approved_minutes") ?? String(overtimeOf(target!).requested_minutes),
          },
  }),
  step(overtime, {
    id: "hr-overtime.reject",
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["pending_manager", "pending_hr"],
    permissions: ["hr.attendance.overtime.read"],
    fields: [decisionReason("Why is it rejected?", true)],
    offer: offeredWhen("reject"),
    ready: decisionReady("overtime", "reject"),
    notice: "A rejected request is closed; a new one can be raised.",
    execute: (action, values, key, target) =>
      overtimeAct(
        action,
        target!,
        key,
        overtimeOf(target!).status === "pending_manager" ? "manager_reject" : "hr_reject",
        valueOf(values, "reason") ?? "",
      ),
    expect: () => ({ state: "rejected" }),
  }),
  step(overtime, {
    id: "hr-overtime.cancel",
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel", "withdraw", "remove", "delete"],
    from: ["draft", "pending_manager", "pending_hr"],
    permissions: ["hr.attendance.overtime.read", "hr.attendance.overtime.cancel"],
    fields: [decisionReason("Why is it cancelled? Skip if you'd rather not say.", false)],
    manual: true,
    manualHint: (code) => `To withdraw it, ask "cancel overtime ${code}".`,
    ready: async (action, target) =>
      overtimeOf(target).allowed_actions.includes("cancel")
        ? undefined
        : unavailableStep("overtime", "cancel", overtimeOf(target), action),
    notice: "HR keeps it as cancelled.",
    execute: (action, values, key, target) =>
      overtimeAct(action, target!, key, "cancel", valueOf(values, "reason") ?? ""),
    expect: () => ({ state: "cancelled" }),
  }),
];

// ——— The monthly attendance close ———

const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
export const monthText = (month: string) =>
  `${capital(monthNames[Number(month.slice(5, 7)) - 1]!)} ${month.slice(0, 4)}`;

/** "November 2026", "Nov 2026", "2026-11", "11/2026", "last month", "this month", "November" (this year, or last year if still to come). */
export function parseMonth(text: string, today: string): string | undefined {
  const value = text
    .trim()
    .toLowerCase()
    .replace(/^(?:for|of)\s+/, "")
    .replace(/^(?:the )?(?:attendance )?(?:period )?(?:of |for )?/, "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const current = monthOf(today);
  if (/^(?:this|the current|current) month$/.test(value)) return current;
  if (/^(?:last|previous|the previous|the last) month$/.test(value)) return previousMonth(current);
  let match = /^(\d{4})-(\d{1,2})(?:-01)?$/.exec(value) ?? null;
  if (match) {
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? `${match[1]}-${String(month).padStart(2, "0")}-01` : undefined;
  }
  match = /^(\d{1,2})[/-](\d{4})$/.exec(value);
  if (match) {
    const month = Number(match[1]);
    return month >= 1 && month <= 12 ? `${match[2]}-${String(month).padStart(2, "0")}-01` : undefined;
  }
  match = /^([a-z]+)(?: (\d{4}))?$/.exec(value);
  if (!match) return undefined;
  const index = monthNames.findIndex((name) => name.startsWith(match![1]!.slice(0, 3)) && match![1]!.length >= 3);
  if (index < 0) return undefined;
  const month = String(index + 1).padStart(2, "0");
  if (match[2]) return `${match[2]}-${month}-01`;
  const year = Number(today.slice(0, 4));
  const guess = `${year}-${month}-01`;
  return guess > current ? `${year - 1}-${month}-01` : guess;
}

const periodStates: Record<string, string> = {
  none: "isn't open yet",
  open: "is open; process it once the month is over",
  processing: "is being processed",
  exceptions: "was processed with exceptions to resolve; process it again once they are fixed",
  hr_review: "is processed and ready for HR to lock",
  locked: "is locked: its attendance is final and handed to payroll",
};

interface PeriodRecord {
  month: string;
  period: Period | null;
  allowed: readonly string[];
  self: boolean;
}
const periodOf = (target: ActionTarget) => target.record as PeriodRecord;

async function periodWorkspace(action: ActionContext, month: string) {
  return hr(action).periodWorkspace(
    action.context,
    hrAttendancePeriodQuerySchema.parse({ company_id: action.company, month, limit: 1 }),
  );
}
function periodTarget(month: string, workspace: HrAttendancePeriodWorkspace): ActionTarget {
  const period = workspace.period;
  return {
    id: month,
    code: monthText(month),
    name: "attendance",
    version: period?.version ?? 0,
    state: period?.state ?? "none",
    record: {
      month,
      period,
      allowed: workspace.allowed_actions,
      self: workspace.self_decision_requires_override,
    } satisfies PeriodRecord,
    values: {},
    facts: [
      { field: "Attendance period", value: monthText(month) },
      { field: "State", value: period ? capital(words(period.state)) : "Not open yet" },
      ...(period?.processed_at
        ? [
            { field: "Employees", value: String(period.employee_count) },
            { field: "Exceptions", value: String(period.exception_count) },
          ]
        : []),
    ],
  };
}
async function periodReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const workspace = await tolerant(() => periodWorkspace(action, id));
  if (!workspace) return undefined;
  const period = workspace.period;
  return {
    name: `attendance for ${monthText(id)}`,
    evidence: {
      source: "hr-attendance-period",
      record_id: period?.id ?? id,
      label: monthText(id),
      detail: period
        ? `${capital(words(period.state))}${period.processed_at ? ` · ${period.employee_count} employees · ${period.exception_count} exceptions` : ""}`
        : "Not open",
    },
    facts: {
      state: period?.state ?? "none",
      allowed: workspace.allowed_actions.join(","),
      exceptions: String(period?.exception_count ?? 0),
    },
    ...(period?.state === "exceptions"
      ? {
          note: `${period.exception_count} employee day(s) need review (missing punches, pending corrections or overtime). Resolve them, then process the month again.`,
        }
      : {}),
  };
}

const period = {
  record: "hr-attendance-period",
  noun: "attendance period",
  example: "November 2026",
  async load(action: ActionContext, identifier: string) {
    const month = parseMonth(identifier, await companyToday(action));
    return month ? periodTarget(month, await periodWorkspace(action, month)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't tell which month "${identifier.trim()}" is. Name it like "November 2026" or "last month".`,
  readBack: periodReadBack,
  stateLabel: (state: string) => periodStates[state],
};

async function periodAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "open" | "process" | "lock",
  reason: string,
) {
  const record = periodOf(target);
  await hr(action).actOnPeriod(
    action.context,
    hrAttendancePeriodActionRequestSchema.parse({
      company_id: action.company,
      month: record.month,
      action: act,
      expected_version: record.period?.version ?? 0,
      ...(act === "lock" && record.period?.review_hash ? { expected_source_hash: record.period.review_hash } : {}),
      reason,
      override_self_approval: false,
    }),
    key,
    corr(),
  );
  return { id: record.month };
}

const periodActions: ActionDefinition[] = [
  step(period, {
    id: "hr-attendance-period.open",
    label: "Open the month",
    done: "Opened",
    verbs: ["open"],
    from: ["none"],
    permissions: ["hr.attendance.period.read", "hr.attendance.period.manage"],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("open"),
    notice:
      "Opening a month starts its close: once the month is over, it is processed, reviewed and locked for payroll.",
    execute: (action, values, key, target) => periodAct(action, target!, key, "open", valueOf(values, "reason") ?? ""),
    expect: () => ({ state: "open" }),
  }),
  step(period, {
    id: "hr-attendance-period.process",
    label: "Process the month",
    done: "Processed",
    verbs: ["process", "reprocess", "run"],
    from: ["open", "processing", "exceptions", "hr_review"],
    permissions: ["hr.attendance.period.read", "hr.attendance.period.manage"],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("process"),
    ready: async (action, target) => {
      const record = periodOf(target);
      const today = await companyToday(action);
      const next = new Date(`${record.month}T00:00:00Z`);
      next.setUTCMonth(next.getUTCMonth() + 1);
      return next.toISOString().slice(0, 10) >= today
        ? `${monthText(record.month)} isn't over yet: HR processes a month only once it has ended and every overnight shift has finished.`
        : undefined;
    },
    notice:
      "HR works out every employee's month from punches, approved corrections, leave and overtime. With exceptions it waits for them to be resolved; without, it is ready for an independent HR lock.",
    execute: (action, values, key, target) =>
      periodAct(action, target!, key, "process", valueOf(values, "reason") ?? ""),
  }),
  step(period, {
    id: "hr-attendance-period.lock",
    label: "Lock the month",
    done: "Locked",
    verbs: ["lock", "close", "finalise", "finalize"],
    from: ["hr_review"],
    permissions: ["hr.attendance.period.read", "hr.attendance.period.lock"],
    fields: [decisionReason("Any note with the lock? Skip if none.", false)],
    offer: offeredWhen("lock"),
    ready: async (action, target) => {
      const record = periodOf(target);
      if (record.allowed.includes("lock")) return undefined;
      if (record.period?.exception_count)
        return `${monthText(record.month)} still has ${record.period.exception_count} exception(s); resolve them and process it again before it can be locked.`;
      if (record.self)
        return `You opened or processed ${monthText(record.month)}, so HR needs someone else to lock it: an independent HR user with hr.attendance.period.lock. ${overrideNote}`;
      return `Locking needs hr.attendance.period.lock permission, held by someone who didn't open or process the month.`;
    },
    notice:
      "Locking is final: the month's attendance becomes payroll's input, and corrections and overtime for it can no longer change.",
    execute: (action, values, key, target) => periodAct(action, target!, key, "lock", valueOf(values, "reason") ?? ""),
    expect: () => ({ state: "locked" }),
  }),
];

export const attendanceActions: readonly ActionDefinition[] = [
  ...correctionActions,
  ...overtimeActions,
  ...periodActions,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
const definitionOf = (id: string) => attendanceActions.find((entry) => entry.id === id);
const started = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const correctionWords = String.raw`(?:attendance |punch |time )?corrections?|attendance (?:adjustments?|regularizations?|regularisations?)`;
const overtimeWords = String.raw`overtime(?: requests?| claims?)?|ot requests?|extra hours`;
const periodWords = String.raw`(?:the )?attendance(?: period| month| close)?(?: (?:for|of))?`;

const correctionCreate = new RegExp(
  String.raw`${lead}(?:(?:create|add|raise|request|record|log|make|enter|new) (?:a |an |the )?|submit (?:a |an |new ))(?:new )?(?:${correctionWords})(?: for (?:employee )?(.+?))?(?: (?:on |for )?(today|yesterday|\d{1,2} [a-z]+ \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}))?${end}`,
  "i",
);
const correctionFix = new RegExp(
  String.raw`${lead}(?:correct|fix|regularise|regularize) (?:the )?attendance (?:of|for) (?:employee )?(.+?)(?: (?:on |for )?(today|yesterday|\d{1,2} [a-z]+ \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}))?${end}`,
  "i",
);
const overtimeCreate = new RegExp(
  String.raw`${lead}(?:(?:create|add|raise|request|record|log|make|claim|enter|new) (?:a |an |the )?|submit (?:a |an |new ))(?:new )?(?:${overtimeWords})(?: for (?:employee )?(.+?))?(?: (?:on |for )?(today|yesterday|\d{1,2} [a-z]+ \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}))?${end}`,
  "i",
);
const overtimeHours = new RegExp(
  String.raw`${lead}(?:log|record|add|claim|request) (\d+(?:\.\d+)? ?(?:h|hrs?|hours?|m|mins?|minutes?)) (?:of )?(?:overtime|ot) for (?:employee )?(.+?)(?: (?:on |for )?(today|yesterday|\d{1,2} [a-z]+ \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}))?${end}`,
  "i",
);
const code = String.raw`(?:ACR|OT)-\d{3,10}`;
const verbs = String.raw`submit|send|approve|reject|decline|cancel|withdraw|remove|delete|change|edit|update|modify`;
const recordStep = new RegExp(
  String.raw`${lead}(${verbs}) (?:the )?(?:(${correctionWords}|${overtimeWords}) )?(?:for |of )?(${code}|.+?)(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const periodStep = new RegExp(
  String.raw`${lead}(open|process|reprocess|run|lock|close|finali[sz]e) ${periodWords} (?!balance)(.+?)${end}`,
  "i",
);
const periodStepAfter = new RegExp(
  String.raw`${lead}(open|process|reprocess|run|lock|close|finali[sz]e) (.+? \d{4}|this month|last month|the previous month)(?:'s)? attendance(?: period)?${end}`,
  "i",
);
const attendanceWord = /\b(?:attendance|punch(?:es)?|time|check[- ]?(?:in|out)|regulari[sz]ation)\b/i;
const stepIds: readonly [RegExp, string][] = [
  [/^(?:submit|send)$/i, "submit"],
  [/^approve$/i, "approve"],
  [/^(?:reject|decline)$/i, "reject"],
  [/^(?:cancel|withdraw|remove|delete)$/i, "cancel"],
  [/^(?:change|edit|update|modify)$/i, "update"],
];
const periodIds: readonly [RegExp, string][] = [
  [/^open$/i, "open"],
  [/^(?:process|reprocess|run)$/i, "process"],
  [/^(?:lock|close|finali[sz]e)$/i, "lock"],
];
const dateFields = (date: string | undefined) => (date ? { work_date: date } : {});

/**
 * "Raise an attendance correction for EMP-001 on 2 Dec 2026", "log 2 hours overtime for
 * EMP-001 yesterday", "approve ACR-001", "cancel overtime OT-003", "process attendance for
 * November 2026", "lock the attendance period for last month". Undefined otherwise.
 */
export function matchAttendanceRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = correctionCreate.exec(text) ?? correctionFix.exec(text);
  // A bare "correction" is about attendance only with an attendance word or an employee number.
  if (match && !attendanceWord.test(text) && !/\bEMP-\d/i.test(text)) match = null;
  if (match)
    return started("hr-correction.create", {
      fields: { ...(match[1] ? { employee: match[1] } : {}), ...dateFields(match[2]) },
    });
  match = overtimeHours.exec(text);
  if (match)
    return started("hr-overtime.create", {
      fields: { employee: match[2]!, requested_minutes: match[1]!, ...dateFields(match[3]) },
    });
  match = overtimeCreate.exec(text);
  if (match)
    return started("hr-overtime.create", {
      fields: { ...(match[1] ? { employee: match[1] } : {}), ...dateFields(match[2]) },
    });
  match = periodStep.exec(text) ?? periodStepAfter.exec(text);
  if (match) {
    const id = periodIds.find(([pattern]) => pattern.test(match![1]!))?.[1];
    if (id) return started(`hr-attendance-period.${id}`, { identifier: match[2]!.trim() });
  }
  match = recordStep.exec(text);
  if (match) {
    const identifier = match[3]!.trim();
    const byCode = new RegExp(`^${code}$`, "i").test(identifier);
    const noun = match[2];
    if (!byCode && !noun) return undefined;
    if (!byCode && !attendanceWord.test(text) && /^corrections?$/i.test(noun!) && !/^EMP-\d/i.test(identifier))
      return undefined;
    const record = byCode
      ? /^ACR-/i.test(identifier)
        ? "hr-correction"
        : "hr-overtime"
      : new RegExp(`^(?:${correctionWords})$`, "i").test(noun!)
        ? "hr-correction"
        : "hr-overtime";
    const id = stepIds.find(([pattern]) => pattern.test(match![1]!))?.[1];
    const definition = id ? definitionOf(`${record}.${id}`) : undefined;
    if (!definition || /^(?:a|an|new)$/i.test(identifier)) return undefined;
    const reason = match[4];
    return {
      definition,
      request: {
        identifier: byCode ? identifier.toUpperCase() : identifier,
        ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
      },
    };
  }
  return undefined;
}
