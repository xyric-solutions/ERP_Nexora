import { randomUUID } from "node:crypto";
import {
  changeHrShiftStatusRequestSchema,
  closeHrShiftAllocationRequestSchema,
  createHrShiftAllocationRequestSchema,
  createHrShiftRequestSchema,
  hrShiftAllocationContextQuerySchema,
  hrShiftAllocationQuerySchema,
  hrShiftQuerySchema,
  updateHrShiftRequestSchema,
  type HrShiftAllocationDetail,
  type HrShiftDetail,
} from "@nexora/contracts";
import type { ActionRequest } from "./engine.js";
import {
  choiceField,
  companyToday,
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldScope,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import { decisionReason, findPeople, help, hiredStages, hr, tolerant } from "./hr-hire.js";
import { clockText, durationText, parseClock, parseDuration, zoneOf } from "./hr-time.js";

/**
 * Shifts from the chat (assistant plan, Phase H, H7): a shift's working window, breaks,
 * grace, thresholds and weekly off days (created, changed while unused, deactivated or
 * reactivated), and shift assignments to an employee, department or project (branch),
 * which are ended or cancelled rather than rewritten. HR's own methods check permission
 * (hr.attendance.shift.manage), the rules it keeps and the assignments that use a shift.
 */

type Shift = HrShiftDetail;
type Allocation = HrShiftAllocationDetail;

const corr = () => randomUUID();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const manage = ["hr.attendance.shift.read", "hr.attendance.shift.manage"] as const;
const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The screen's defaults for a new shift's rules. */
const defaults = {
  breakMinutes: 30,
  graceIn: 15,
  graceOut: 10,
  minimum: 120,
  halfDay: 240,
  overtimeAfter: 30,
  off: [0, 6],
};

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

// ——— Shift rules ———

/** "Saturday, Sunday", "Sat and Sun", "Friday", "none" → weekday numbers (Sunday is 0). */
export function parseOffDays(text: string): number[] | undefined {
  const value = text.trim().toLowerCase();
  if (/^(?:none|no(?:ne)?|no off days?|-)$/.test(value)) return [];
  if (/^(?:weekends?|sat(?:urday)?s? and sun(?:day)?s?)$/.test(value)) return [0, 6];
  const parts = value.split(/\s*(?:,|\band\b|&|\/|\s)\s*/).filter(Boolean);
  const days = parts.map((part) =>
    dayNames.findIndex((name) => part.length >= 3 && name.toLowerCase().startsWith(part)),
  );
  if (!days.length || days.some((day) => day < 0)) return undefined;
  const distinct = [...new Set(days)].sort();
  return distinct.length <= 6 ? distinct : undefined;
}
const offText = (days: readonly number[]) => (days.length ? days.map((day) => dayNames[day]).join(", ") : "None");

const clockField = (key: string, label: string, prompt: string, sends: string): ActionField => ({
  key,
  sends,
  label,
  prompt,
  required: true,
  async parse(text) {
    const minutes = parseClock(text);
    if (minutes === undefined) return { error: 'Give a time such as "09:00", "17:30" or "10 pm".' };
    return { value: String(minutes), display: clockText(minutes) };
  },
});
const minutesField = (
  key: string,
  label: string,
  prompt: string,
  min: number,
  max: number,
  options: { skipped?: string; applies?: ActionField["applies"]; required?: boolean; sends?: string } = {},
): ActionField => ({
  key,
  ...(options.sends ? { sends: options.sends } : {}),
  label,
  prompt,
  required: options.required ?? false,
  ...(options.skipped ? { skipped: options.skipped } : {}),
  ...(options.applies ? { applies: options.applies } : {}),
  async parse(text) {
    const minutes = /^(?:none|no|0)$/i.test(text.trim()) ? 0 : parseDuration(text);
    if (minutes === undefined || minutes < min || minutes > max)
      return {
        error: `Give a duration from ${durationText(min)} to ${durationText(max)}, such as "30 minutes" or "1.5 hours".`,
      };
    return { value: String(minutes), display: durationText(minutes) };
  },
});
const notFlexible = (scope: FieldScope) => scope.values.kind?.value !== "flexible";

const shiftFields = (creating: boolean): ActionField[] => [
  textField(
    "name",
    "Name",
    "What is the shift called? (For example, General or Night.)",
    createHrShiftRequestSchema.options[0].shape.name,
    {
      required: true,
    },
  ),
  ...(creating
    ? [
        choiceField("kind", "Kind", "Fixed, night (ending the next day) or flexible hours?", async () => [
          { label: "Fixed", value: "fixed" },
          { label: "Night", value: "night" },
          { label: "Flexible", value: "flexible" },
        ]),
      ]
    : []),
  clockField("start", "Starts", "When does it start?", "start_minute"),
  clockField("end", "Ends", "When does it end?", "end_minute"),
  minutesField(
    "break_minutes",
    "Unpaid break",
    "How long is the unpaid break? Skip for 30 minutes, or say none.",
    0,
    720,
    {
      sends: "breaks.minutes",
      skipped: "30 min",
    },
  ),
  minutesField("required", "Required work", "How many hours of work does the flexible window require?", 1, 1440, {
    sends: "required_work_minutes",
    applies: (scope) => scope.values.kind?.value === "flexible",
    required: true,
  }),
  {
    key: "off_days",
    sends: "weekly_off_days",
    label: "Weekly off days",
    prompt: "Which days are off each week? Skip for Saturday and Sunday, or say none.",
    required: false,
    skipped: "Saturday, Sunday",
    async parse(text) {
      const days = parseOffDays(text);
      return days
        ? { value: days.join(","), display: offText(days) }
        : { error: 'Name the days off, such as "Saturday, Sunday" or "Friday", or say none.' };
    },
  },
  {
    ...recordField(
      "time_zone",
      "Time zone",
      "Which time zone are its times in? Skip for the company's.",
      async (action, search) => {
        const zones = new Set([
          await zoneOf(action),
          ...((await tolerant(() => hr(action).getShiftContext(action.context, { company_id: action.company })))
            ?.time_zones ?? []),
        ]);
        return [...zones]
          .filter((zone) => !search || zone.toLowerCase().includes(search.toLowerCase()))
          .map((zone) => ({ value: zone, code: zone, name: zone, label: zone }));
      },
      { required: false, noun: "time zone", skipped: "The company's" },
    ),
  },
  recordField(
    "work_location",
    "Work location",
    "Is it for one work location? Skip for company-wide.",
    async (action, search) =>
      (
        (
          await tolerant(() =>
            hr(action).getShiftContext(action.context, { company_id: action.company, ...(search ? { search } : {}) }),
          )
        )?.locations ?? []
      ).map((location): RecordChoice => ({
        value: location.id,
        code: location.code,
        name: location.name,
        label: `${location.code} · ${location.name}`,
      })),
    { required: false, noun: "work location", skipped: "Company-wide", sends: "work_location_id" },
  ),
  minutesField(
    "grace_in",
    "Late after",
    "How many minutes of grace before an arrival counts as late? Skip for 15.",
    0,
    720,
    {
      sends: "grace_in_minutes",
      skipped: "15 min",
      applies: notFlexible,
    },
  ),
  minutesField("grace_out", "Early leave grace", "And grace for leaving early? Skip for 10 minutes.", 0, 720, {
    sends: "grace_out_minutes",
    skipped: "10 min",
    applies: notFlexible,
  }),
  minutesField(
    "half_day",
    "Half day below",
    "Below how much work is a day only a half day? Skip for 4 hours.",
    1,
    1439,
    {
      sends: "half_day_minutes",
      skipped: "4 h (or half the required work)",
    },
  ),
  minutesField("minimum", "Absent below", "Below how much work is the day absent? Skip for 2 hours.", 1, 1439, {
    sends: "minimum_present_minutes",
    skipped: "2 h (or the half-day mark)",
  }),
  minutesField(
    "overtime_after",
    "Overtime after",
    "How long past the required work before overtime counts? Skip for 30 minutes.",
    0,
    720,
    {
      sends: "overtime_after_minutes",
      skipped: "30 min",
    },
  ),
  decisionReason("Any note on why? Skip if none.", false),
];

interface ShiftTerms {
  kind: "fixed" | "night" | "flexible" | "multiple";
  name: string;
  start: number;
  end: number;
  breaks: { label: string; minutes: number; paid: boolean }[];
  required?: number | undefined;
  off: number[];
  zone: string;
  location: string | null;
  graceIn: number;
  graceOut: number;
  halfDay?: number | undefined;
  minimum?: number | undefined;
  overtimeAfter: number;
}
/** The request HR saves, from the answers (with the screen's defaults for anything skipped). */
function shiftRequest(terms: ShiftTerms) {
  const end = terms.kind === "night" && terms.end <= terms.start ? terms.end + 1440 : terms.end;
  const unpaid = terms.breaks.filter((entry) => !entry.paid).reduce((total, entry) => total + entry.minutes, 0);
  const net = end - terms.start - unpaid;
  const required = terms.kind === "flexible" ? (terms.required ?? net) : net;
  const halfDay = terms.halfDay ?? Math.max(1, Math.min(defaults.halfDay, Math.floor(required / 2)));
  const minimum = terms.minimum ?? Math.max(1, Math.min(defaults.minimum, halfDay));
  return {
    name: terms.name,
    time_zone: terms.zone,
    work_location_id: terms.location,
    kind: terms.kind,
    start_minute: terms.start,
    end_minute: end,
    required_work_minutes: required,
    grace_in_minutes: terms.kind === "flexible" ? 0 : terms.graceIn,
    grace_out_minutes: terms.kind === "flexible" ? 0 : terms.graceOut,
    minimum_present_minutes: minimum,
    half_day_minutes: halfDay,
    overtime_after_minutes: terms.overtimeAfter,
    weekly_off_days: terms.off,
    breaks: terms.breaks,
  };
}
const number = (values: FieldValues, key: string) => {
  const value = valueOf(values, key);
  return value === undefined || value === null ? undefined : Number(value);
};
function termsOf(values: FieldValues, zone: string, current?: Shift): ShiftTerms {
  const answer = (key: string) => (key in values ? number(values, key) : undefined);
  const breakMinutes = answer("break_minutes");
  const currentBreaks = current?.breaks ?? [{ label: "Lunch", minutes: defaults.breakMinutes, paid: false }];
  const breaks =
    breakMinutes === undefined
      ? "break_minutes" in values && values.break_minutes === null && !current
        ? [{ label: "Lunch", minutes: defaults.breakMinutes, paid: false }]
        : currentBreaks
      : [
          ...currentBreaks.filter((entry) => entry.paid),
          ...(breakMinutes ? [{ label: "Break", minutes: breakMinutes, paid: false }] : []),
        ];
  const off =
    "off_days" in values && values.off_days ? values.off_days.value.split(",").filter(Boolean).map(Number) : undefined;
  return {
    kind: (valueOf(values, "kind") ?? current?.kind ?? "fixed") as ShiftTerms["kind"],
    name: valueOf(values, "name") ?? current?.name ?? "",
    start: answer("start") ?? current?.start_minute ?? 540,
    end: answer("end") ?? (current ? current.end_minute % 1440 : 1020),
    breaks,
    required: answer("required") ?? current?.required_work_minutes ?? undefined,
    off: off ?? current?.weekly_off_days ?? defaults.off,
    zone: valueOf(values, "time_zone") ?? current?.time_zone ?? zone,
    location:
      "work_location" in values ? (valueOf(values, "work_location") ?? null) : (current?.work_location_id ?? null),
    graceIn: answer("grace_in") ?? current?.grace_in_minutes ?? defaults.graceIn,
    graceOut: answer("grace_out") ?? current?.grace_out_minutes ?? defaults.graceOut,
    halfDay: answer("half_day") ?? current?.half_day_minutes,
    minimum: answer("minimum") ?? current?.minimum_present_minutes,
    overtimeAfter: answer("overtime_after") ?? current?.overtime_after_minutes ?? defaults.overtimeAfter,
  };
}
/** What HR's schema says about the answers, in its own words (a window over 24 hours, breaks too long…). */
function shiftProblem(values: FieldValues, current?: Shift) {
  const terms = termsOf(values, current?.time_zone ?? "UTC", current);
  if (terms.kind === "fixed" && terms.end <= terms.start)
    return "A fixed shift ends after it starts on the same day; a shift that ends the next day is a night shift.";
  const request = shiftRequest(terms);
  const checked = (current ? updateHrShiftRequestSchema : createHrShiftRequestSchema).safeParse({
    company_id: "company",
    code: "AUTO",
    reason: "",
    ...(current ? { expected_version: current.version } : {}),
    ...request,
  });
  return checked.success ? undefined : (checked.error.issues[0]?.message ?? "HR doesn't accept these shift rules.");
}

async function shiftsOf(action: ActionContext, search = "", status?: "active" | "inactive") {
  return (
    await hr(action).listShifts(
      action.context,
      hrShiftQuerySchema.parse({
        company_id: action.company,
        ...(search ? { search: search.slice(0, 160) } : {}),
        ...(status ? { status } : {}),
        limit: 100,
      }),
    )
  ).items;
}
const shiftWindow = (item: { start_minute: number; end_minute: number; kind: string }) =>
  item.kind === "rotating"
    ? "rotating"
    : `${clockText(item.start_minute)}–${clockText(item.end_minute)}${item.end_minute >= 1440 ? " (next day)" : ""}`;

function shiftTarget(item: Shift): ActionTarget {
  const minutes = (value: number | null | undefined) =>
    value === null || value === undefined ? null : { value: String(value), display: durationText(value) };
  const unpaid = item.breaks.filter((entry) => !entry.paid).reduce((total, entry) => total + entry.minutes, 0);
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    version: item.version,
    state: item.status,
    record: item,
    values: {
      name: { value: item.name, display: item.name },
      start: { value: String(item.start_minute), display: clockText(item.start_minute) },
      end: { value: String(item.end_minute % 1440), display: clockText(item.end_minute) },
      break_minutes: minutes(unpaid),
      required: item.kind === "flexible" ? minutes(item.required_work_minutes) : null,
      off_days: { value: item.weekly_off_days.join(","), display: offText(item.weekly_off_days) },
      time_zone: item.time_zone ? { value: item.time_zone, display: item.time_zone } : null,
      work_location: item.work_location_id
        ? { value: item.work_location_id, display: item.work_location ?? item.work_location_id }
        : null,
      grace_in: minutes(item.grace_in_minutes),
      grace_out: minutes(item.grace_out_minutes),
      half_day: minutes(item.half_day_minutes),
      minimum: minutes(item.minimum_present_minutes),
      overtime_after: minutes(item.overtime_after_minutes),
      reason: null,
    },
    facts: [
      { field: "Shift", value: `${item.code} · ${item.name}` },
      { field: "Kind", value: capital(item.kind) },
      { field: "Hours", value: `${shiftWindow(item)}${item.time_zone ? ` (${item.time_zone})` : ""}` },
      { field: "Where", value: item.work_location ?? "Company-wide" },
    ],
  };
}
const shiftOf = (target: ActionTarget) => target.record as Shift;

async function shiftReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = await tolerant(() => hr(action).getShift(action.context, action.company, id));
  if (!item) return undefined;
  return {
    name: item.name,
    evidence: {
      source: "hr-shift",
      record_id: item.id,
      label: item.code,
      detail: `${item.name} · ${capital(item.kind)} · ${shiftWindow(item)}${item.time_zone ? ` ${item.time_zone}` : ""} · ${item.status}`,
    },
    facts: { name: item.name, state: item.status, start: String(item.start_minute), end: String(item.end_minute) },
  };
}

const shift = {
  record: "hr-shift",
  noun: "shift",
  example: "SHF-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier
      .trim()
      .replace(/^(?:the )?(?:shift )?/i, "")
      .replace(/ shift$/i, "");
    const found = await shiftsOf(action, wanted);
    const lower = wanted.toLowerCase();
    const exact = found.filter((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower);
    const item = exact.length === 1 ? exact[0] : exact.length === 0 && found.length === 1 ? found[0] : undefined;
    return item ? shiftTarget(await hr(action).getShift(action.context, action.company, item.id)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one shift "${identifier.trim()}". Name it by its code, such as SHF-001, or its exact name.`,
  readBack: shiftReadBack,
  stateLabel: (state: string) => (state === "active" ? "is an active shift" : "is inactive"),
};

const shiftDefinitions: ActionDefinition[] = [
  {
    id: "hr-shift.create",
    mode: "create",
    record: "hr-shift",
    noun: "shift",
    label: "New shift",
    permissions: [...manage],
    private: true,
    fields: shiftFields(true),
    form: {
      schema: createHrShiftRequestSchema,
      variant: "fixed",
      set: {
        company_id: "The company in use.",
        code: "AUTO: HR reserves the next SHF code when it saves.",
        "breaks.label": "Lunch for the default break, Break for one stated (paid breaks are set on HR's Shifts page).",
        "breaks.paid": "The break asked is unpaid.",
      },
    },
    available: (sources) => Boolean(sources.people),
    problem: (values) => shiftProblem(values),
    async preview(action, values) {
      const request = shiftRequest(termsOf(values, await zoneOf(action)));
      return {
        rows: [
          { field: "Net work", value: durationText(request.required_work_minutes) },
          {
            field: "Counts as",
            value: `absent below ${durationText(request.minimum_present_minutes)}, half day below ${durationText(request.half_day_minutes)}`,
          },
        ],
      };
    },
    async execute(action, values, key) {
      const saved = await hr(action).createShift(
        action.context,
        createHrShiftRequestSchema.parse({
          company_id: action.company,
          code: "AUTO",
          reason: valueOf(values, "reason") ?? "",
          ...shiftRequest(termsOf(values, await zoneOf(action))),
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: shiftReadBack,
    expect: (values) => ({ name: valueOf(values, "name") ?? "", state: "active" }),
    notice:
      "HR saves it with the next SHF code, active. Once an assignment or rotation uses it, its rules are kept as they are (a change is made as a new shift).",
    nextStep: 'To put people on it, ask "assign shift <code> to <employee or department>".',
  },
  {
    ...shift,
    id: "hr-shift.update",
    mode: "update",
    label: "Change shift",
    permissions: [...manage],
    private: true,
    fields: shiftFields(false),
    available: (sources) => Boolean(sources.people),
    ready: async (_action, target) => {
      const item = shiftOf(target);
      if (item.kind === "rotating")
        return `${item.code} is a rotating shift, whose rotation is changed on HR's Shifts page.`;
      return item.rules_locked
        ? `${item.code} · ${item.name} is used by an assignment or rotation, so HR keeps its rules as they are to preserve attendance history. Create a new shift with the new rules instead: ask "create a shift".`
        : undefined;
    },
    problem: (values, target) => shiftProblem(values, shiftOf(target!)),
    async execute(action, values, key, target) {
      const item = shiftOf(target!);
      await hr(action).updateShift(
        action.context,
        item.id,
        updateHrShiftRequestSchema.parse({
          company_id: action.company,
          code: item.code,
          reason: valueOf(values, "reason") ?? "",
          expected_version: item.version,
          ...shiftRequest(termsOf(values, item.time_zone ?? (await zoneOf(action)), item)),
        }),
        key,
        corr(),
      );
      return { id: item.id };
    },
    expect: (values, target) => ({ name: valueOf(values, "name") ?? shiftOf(target!).name }),
    notice: "It keeps its code; HR records the change in its history.",
  },
  step(shift, {
    id: "hr-shift.deactivate",
    label: "Deactivate",
    done: "Deactivated",
    verbs: ["deactivate", "remove", "delete", "retire", "disable"],
    from: ["active"],
    permissions: [...manage],
    fields: [decisionReason("Why is it being deactivated? Skip if you'd rather not say.", false)],
    manual: true,
    manualHint: (code) => `To retire it, ask "deactivate shift ${code}".`,
    notice:
      "Removing a shift deactivates it: it keeps its code and history. HR refuses while a current or future assignment or an active rotation uses it.",
    async execute(action, values, key, target) {
      await hr(action).changeShiftStatus(
        action.context,
        shiftOf(target!).id,
        changeHrShiftStatusRequestSchema.parse({
          company_id: action.company,
          expected_version: shiftOf(target!).version,
          status: "inactive",
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: shiftOf(target!).id };
    },
    expect: () => ({ state: "inactive" }),
  }),
  step(shift, {
    id: "hr-shift.activate",
    label: "Reactivate",
    done: "Reactivated",
    verbs: ["reactivate", "activate", "restore", "enable"],
    from: ["inactive"],
    permissions: [...manage],
    fields: [decisionReason("Any note? Skip if none.", false)],
    manual: true,
    manualHint: (code) => `To use it again, ask "reactivate shift ${code}".`,
    notice: "HR reactivates only a shift with its time zone and rules complete.",
    async execute(action, values, key, target) {
      await hr(action).changeShiftStatus(
        action.context,
        shiftOf(target!).id,
        changeHrShiftStatusRequestSchema.parse({
          company_id: action.company,
          expected_version: shiftOf(target!).version,
          status: "active",
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: shiftOf(target!).id };
    },
    expect: () => ({ state: "active" }),
  }),
];

// ——— Shift assignments ———

const scopes: Record<string, { label: string; noun: string }> = {
  employee: { label: "An employee", noun: "employee" },
  department: { label: "A department", noun: "department" },
  branch: { label: "A project (branch)", noun: "project (branch)" },
};
const allocationStates: Record<string, string> = {
  scheduled: "is scheduled to start",
  active: "is in effect",
  ended: "has ended",
  cancelled: "was cancelled",
};

async function targetsOf(action: ActionContext, scope: string, search: string): Promise<RecordChoice[]> {
  const today = await companyToday(action);
  if (scope === "employee")
    return (await findPeople(action, search))
      .filter((person) => hiredStages.includes(person.status))
      .map((person) => ({
        value: person.id,
        code: person.number,
        name: person.name,
        label: `${person.number} · ${person.name}`,
      }));
  const context = await hr(action).getShiftAllocationContext(
    action.context,
    hrShiftAllocationContextQuerySchema.parse({
      company_id: action.company,
      scope,
      on_date: today,
      ...(search ? { search: search.slice(0, 160) } : {}),
    }),
  );
  return context.targets.map((target) => ({
    value: target.id,
    code: target.code,
    name: target.name,
    label: `${target.code} · ${target.name}`,
  }));
}
async function allocationsOf(action: ActionContext, query: Record<string, unknown>) {
  return (
    await hr(action).listShiftAllocations(
      action.context,
      hrShiftAllocationQuerySchema.parse({ company_id: action.company, limit: 100, ...query }),
    )
  ).items;
}
/** The target's assignment covering the new start date, which the new one replaces. */
async function covering(action: ActionContext, scope: string, target: string, from: string) {
  const found = await allocationsOf(action, { scope, scope_id: target, on_date: from });
  return found.find(
    (item) =>
      item.scope_id === target &&
      (item.state === "active" || item.state === "scheduled") &&
      item.effective_from <= from &&
      (!item.effective_to || item.effective_to >= from),
  );
}

const allocationFields: readonly ActionField[] = [
  choiceField(
    "scope",
    "Assigned to",
    "Who is the shift for: an employee, a department or a project (branch)?",
    async () => Object.entries(scopes).map(([value, scope]) => ({ label: scope.label, value })),
  ),
  recordField(
    "target",
    "For",
    "Which one?",
    async (action, search, scope) => targetsOf(action, scope.values.scope?.value ?? "employee", search),
    { noun: "match", sends: "scope_id" },
  ),
  recordField(
    "shift",
    "Shift",
    "Which shift?",
    async (action, search) =>
      (await shiftsOf(action, search, "active"))
        .filter((item) => item.configured)
        .map((item) => ({
          value: item.id,
          code: item.code,
          name: item.name,
          label: `${item.code} · ${item.name} (${shiftWindow(item)})`,
        })),
    { noun: "active shift", sends: "shift_id" },
  ),
  dateField("effective_from", "From", "From which date? (Today or later.)"),
  dateField("effective_to", "Until", "Until when? Skip if open-ended.", { required: false, skipped: "Open-ended" }),
  decisionReason("Any note? Skip if none.", false),
];

function allocationTarget(item: Allocation): ActionTarget {
  return {
    id: item.id,
    code: item.reference,
    name: `${item.shift_name} for ${item.scope_name}`,
    version: item.version,
    state: item.state,
    record: item,
    values: {},
    facts: [
      { field: "Assignment", value: `${item.reference} · ${item.shift_code} ${item.shift_name}` },
      { field: "For", value: `${scopes[item.scope]?.noun ?? item.scope} ${item.scope_code} · ${item.scope_name}` },
      {
        field: "Dates",
        value: `${readableDate(item.effective_from)} to ${item.effective_to ? readableDate(item.effective_to) : "open-ended"}`,
      },
    ],
  };
}
const allocationOf = (target: ActionTarget) => target.record as Allocation;

async function allocationReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = await tolerant(() => hr(action).getShiftAllocation(action.context, action.company, id));
  if (!item) return undefined;
  return {
    name: `${item.shift_name} for ${item.scope_name}`,
    evidence: {
      source: "hr-shift-allocation",
      record_id: item.id,
      label: item.reference,
      detail: `${item.shift_code} ${item.shift_name} · ${item.scope_code} ${item.scope_name} · from ${item.effective_from}${item.effective_to ? ` to ${item.effective_to}` : ""} · ${item.state}`,
    },
    facts: { state: item.state, to: item.effective_to ?? "" },
  };
}

const allocation = {
  record: "hr-shift-allocation",
  noun: "shift assignment",
  example: "SAS-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const found = await allocationsOf(action, { search: wanted.slice(0, 160) });
    const byCode = found.filter((item) => item.reference.toLowerCase() === wanted.toLowerCase());
    const live = found.filter((item) => item.state === "active" || item.state === "scheduled");
    const item = byCode.length === 1 ? byCode[0] : byCode.length === 0 && live.length === 1 ? live[0] : undefined;
    return item
      ? allocationTarget(await hr(action).getShiftAllocation(action.context, action.company, item.id))
      : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one shift assignment "${identifier.trim()}". Name it by its code, such as SAS-001.`,
  readBack: allocationReadBack,
  stateLabel: (state: string) => allocationStates[state],
};

const allocationDefinitions: ActionDefinition[] = [
  {
    id: "hr-shift-allocation.create",
    mode: "create",
    record: "hr-shift-allocation",
    noun: "shift assignment",
    label: "New shift assignment",
    permissions: [...manage],
    private: true,
    fields: allocationFields,
    form: {
      schema: createHrShiftAllocationRequestSchema,
      set: {
        company_id: "The company in use.",
        replace_assignment_id: "The target's assignment covering the start date, found and shown in the summary.",
        expected_replace_version: "That assignment's version.",
      },
    },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      const usable = (await tolerant(() => shiftsOf(action, "", "active")))?.filter((item) => item.configured) ?? [];
      return usable.length
        ? undefined
        : help('HR has no active, configured shift to assign yet. Create one first: ask "create a shift".');
    },
    problem: (values) => {
      const from = valueOf(values, "effective_from");
      const to = valueOf(values, "effective_to");
      return from && to && to < from ? "The end date must be on or after the start date." : undefined;
    },
    async preview(action, values) {
      const today = await companyToday(action);
      const from = valueOf(values, "effective_from");
      if (from && from < today)
        return {
          problem:
            "HR starts a shift assignment today or later; a past day is corrected through an attendance correction.",
        };
      const scope = valueOf(values, "scope");
      const target = valueOf(values, "target");
      if (!scope || !target || !from) return {};
      const previous = await covering(action, scope, target, from);
      return previous
        ? {
            rows: [
              {
                field: "Replaces",
                value: `${previous.reference} · ${previous.shift_code} ${previous.shift_name} (from ${readableDate(previous.effective_from)}), which ends the day before`,
              },
            ],
          }
        : {};
    },
    async execute(action, values, key) {
      const scope = valueOf(values, "scope")!;
      const target = valueOf(values, "target")!;
      const from = valueOf(values, "effective_from")!;
      const previous = await covering(action, scope, target, from);
      const saved = await hr(action).createShiftAllocation(
        action.context,
        createHrShiftAllocationRequestSchema.parse({
          company_id: action.company,
          scope,
          scope_id: target,
          shift_id: valueOf(values, "shift"),
          effective_from: from,
          effective_to: valueOf(values, "effective_to") ?? null,
          reason: valueOf(values, "reason") ?? "",
          replace_assignment_id: previous?.id ?? null,
          expected_replace_version: previous?.version ?? null,
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: allocationReadBack,
    expect: () => ({}),
    notice:
      "HR saves it with the next SAS code. An employee's own assignment wins over their department's, which wins over their project's.",
  },
  step(allocation, {
    id: "hr-shift-allocation.end",
    label: "End",
    done: "Ended",
    verbs: ["end", "close", "stop"],
    from: ["active", "scheduled"],
    permissions: [...manage],
    fields: [
      dateField("effective_to", "Last day", "What is its last day?"),
      decisionReason("Any note? Skip if none.", false),
    ],
    manual: true,
    manualHint: (code) => `To end it, ask "end shift assignment ${code}".`,
    problem: (values, target) => {
      const to = valueOf(values, "effective_to");
      return to && to < allocationOf(target!).effective_from
        ? `It can't end before it starts (${readableDate(allocationOf(target!).effective_from)}).`
        : undefined;
    },
    notice: "HR keeps the days already worked under it; it stops applying after its last day.",
    async execute(action, values, key, target) {
      const item = allocationOf(target!);
      await hr(action).closeShiftAllocation(
        action.context,
        item.id,
        closeHrShiftAllocationRequestSchema.parse({
          company_id: action.company,
          expected_version: item.version,
          action: "close",
          effective_to: valueOf(values, "effective_to"),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: item.id };
    },
    expect: (values) => ({ to: valueOf(values, "effective_to") ?? "" }),
  }),
  step(allocation, {
    id: "hr-shift-allocation.cancel",
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel", "remove", "delete", "withdraw"],
    from: ["active", "scheduled"],
    permissions: [...manage],
    fields: [decisionReason("Why is it cancelled? Skip if you'd rather not say.", false)],
    manual: true,
    manualHint: (code) => `To cancel one that hasn't started, ask "cancel shift assignment ${code}".`,
    ready: async (action, target) =>
      allocationOf(target).effective_from < (await companyToday(action))
        ? `${allocationOf(target).reference} started on ${readableDate(allocationOf(target).effective_from)}, so HR ends it instead of cancelling it: ask "end shift assignment ${allocationOf(target).reference}".`
        : undefined,
    notice: "A cancelled assignment never applies; HR keeps it in the history.",
    async execute(action, values, key, target) {
      const item = allocationOf(target!);
      await hr(action).closeShiftAllocation(
        action.context,
        item.id,
        closeHrShiftAllocationRequestSchema.parse({
          company_id: action.company,
          expected_version: item.version,
          action: "cancel",
          effective_to: null,
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: item.id };
    },
    expect: () => ({ state: "cancelled" }),
  }),
];

export const shiftActions: readonly ActionDefinition[] = [...shiftDefinitions, ...allocationDefinitions];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
const definitionOf = (id: string) => shiftActions.find((entry) => entry.id === id);
const started = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const shiftCreate = new RegExp(
  String.raw`${lead}(?:create|add|set up|make|define|new) (?:a |an |the )?(?:new )?(?:(fixed|night|flexible|flexi) )?(?:work )?shift(?: (?:called|named) (.+?))?${end}`,
  "i",
);
const assign = new RegExp(
  String.raw`${lead}(?:assign|allocate|put|schedule) (?:the )?(?:shift )?(.+?)(?: shift)? (?:to|for) (?:employee |the )?(.+?)(?: (?:from|starting|effective) (.+?))?${end}`,
  "i",
);
/** "Put EMP-001 on the night shift", "move the Sales department to shift SHF-002". */
const putOn = new RegExp(
  String.raw`${lead}(?:put|move|switch|change) (?:employee )?(.+?) (?:on|onto|to) (?:the )?(?:shift )?(.+?)(?: shift)?(?: (?:from|starting|effective) (.+?))?${end}`,
  "i",
);
const assignCreate = new RegExp(
  String.raw`${lead}(?:create|add|make|new) (?:a |an |the )?(?:new )?shift (?:assignment|allocation)${end}`,
  "i",
);
const shiftStep = new RegExp(
  String.raw`${lead}(deactivate|remove|delete|retire|disable|reactivate|activate|restore|enable|change|edit|update|modify) (?:the )?shift (?!assignments?|allocations?)(.+?)${end}`,
  "i",
);
const codeStep = new RegExp(
  String.raw`${lead}(deactivate|remove|delete|retire|disable|reactivate|activate|restore|enable|change|edit|update|modify|end|close|stop|cancel|withdraw) (?:the )?(?:shift (?:assignment |allocation )?)?((?:SHF|SAS)-\d{3,10})${end}`,
  "i",
);
/** "Edit the General shift", "deactivate the Night shift". */
const namedShiftStep = new RegExp(
  String.raw`${lead}(deactivate|remove|delete|retire|disable|reactivate|activate|restore|enable|change|edit|update|modify) (?:the )?(.+?) shift${end}`,
  "i",
);
const allocationStep = new RegExp(
  String.raw`${lead}(end|close|stop|cancel|remove|delete|withdraw) (?:the )?shift (?:assignment|allocation) (?:for |of )?(.+?)${end}`,
  "i",
);
const shiftIds: readonly [RegExp, string][] = [
  [/^(?:deactivate|remove|delete|retire|disable)$/i, "deactivate"],
  [/^(?:reactivate|activate|restore|enable)$/i, "activate"],
  [/^(?:change|edit|update|modify)$/i, "update"],
];
const allocationIds: readonly [RegExp, string][] = [
  [/^(?:end|close|stop)$/i, "end"],
  [/^(?:cancel|remove|delete|withdraw)$/i, "cancel"],
];
/** Who a shift is given to, when it is clear: an employee code, or "the Sales department", "project Alpha". */
function assignee(text: string): Record<string, string> {
  const named = text.replace(/^(?:the|employee) /i, "");
  if (/^EMP-\d/i.test(named)) return { scope: "employee", target: named };
  const unit = /^(?:(department|project|branch) (.+)|(.+?) (department|project|branch))$/i.exec(named);
  if (!unit) return {};
  const kind = (unit[1] ?? unit[4])!.toLowerCase();
  return { scope: kind === "department" ? "department" : "branch", target: (unit[2] ?? unit[3])! };
}
const pickId = (ids: readonly [RegExp, string][], verb: string) => ids.find(([pattern]) => pattern.test(verb))?.[1];

/**
 * "Create a shift called Night", "assign shift SHF-002 to EMP-001 from 1 Jan 2027",
 * "deactivate shift SHF-003", "end shift assignment SAS-004". Undefined otherwise.
 */
export function matchShiftRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = shiftCreate.exec(text);
  if (match)
    return started("hr-shift.create", {
      fields: {
        ...(match[2] ? { name: match[2] } : {}),
        ...(match[1] ? { kind: match[1].toLowerCase().replace(/^flexi$/, "flexible") } : {}),
      },
    });
  if (assignCreate.test(text)) return started("hr-shift-allocation.create", { fields: {} });
  match = codeStep.exec(text);
  if (match) {
    const reference = match[2]!.toUpperCase();
    const id = reference.startsWith("SAS-") ? pickId(allocationIds, match[1]!) : pickId(shiftIds, match[1]!);
    return id
      ? started(`${reference.startsWith("SAS-") ? "hr-shift-allocation" : "hr-shift"}.${id}`, { identifier: reference })
      : undefined;
  }
  match = allocationStep.exec(text);
  if (match) {
    const id = pickId(allocationIds, match[1]!);
    return id ? started(`hr-shift-allocation.${id}`, { identifier: match[2]! }) : undefined;
  }
  match = shiftStep.exec(text);
  if (match) {
    const id = pickId(shiftIds, match[1]!);
    return id ? started(`hr-shift.${id}`, { identifier: match[2]! }) : undefined;
  }
  match = namedShiftStep.exec(text);
  if (match && !/\b(?:assignments?|allocations?)\b/i.test(match[2]!)) {
    const id = pickId(shiftIds, match[1]!);
    return id ? started(`hr-shift.${id}`, { identifier: match[2]! }) : undefined;
  }
  match = putOn.exec(text);
  if (match && (/^SHF-\d/i.test(match[2]!) || /\bshift\b/i.test(text)))
    return started("hr-shift-allocation.create", {
      fields: { shift: match[2]!, ...assignee(match[1]!), ...(match[3] ? { effective_from: match[3] } : {}) },
    });
  match = assign.exec(text);
  // "Assign SHF-002 to EMP-001": a shift (by code or with the word shift) given to someone.
  if (match && (/^SHF-\d/i.test(match[1]!) || /\bshift\b/i.test(text)) && !/^(?:a|an|the)$/i.test(match[1]!))
    return started("hr-shift-allocation.create", {
      fields: {
        shift: match[1]!.replace(/ shift$/i, ""),
        ...assignee(match[2]!),
        ...(match[3] ? { effective_from: match[3] } : {}),
      },
    });
  return undefined;
}
