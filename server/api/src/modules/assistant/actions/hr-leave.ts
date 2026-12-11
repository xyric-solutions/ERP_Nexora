import { randomUUID } from "node:crypto";
import {
  createHrLeaveRequestSchema,
  createHrLeaveTypeRequestSchema,
  hrLeaveBalancePostingRequestSchema,
  hrLeaveBalanceQuerySchema,
  hrLeaveContextQuerySchema,
  hrLeaveLedgerQuerySchema,
  hrLeaveQuerySchema,
  hrLeaveRequestActionRequestSchema,
  hrLeaveRequestQuerySchema,
  hrLeaveTypeStatusRequestSchema,
  updateHrLeavePolicyRequestSchema,
  type HrLeaveBalance,
  type HrLeavePolicy,
  type HrLeaveRequestDetail,
  type HrLeaveType,
} from "@nexora/contracts";
import type { ActionRequest } from "./engine.js";
import {
  choiceField,
  companyToday,
  dateField,
  parseDate,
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

/**
 * Leave from the chat (assistant plan, Phase H, H8): leave requests (draft → the reporting
 * manager → HR when the policy needs it → approved; cancelled by the requester, or after
 * approval by an independent HR approver), leave types with their policy versions
 * (created, given a later policy, deactivated or reactivated) and balance postings
 * (opening, accrual, carry-forward, adjustment, expiry). HR's own methods check permission,
 * company, the leave evidence (by its hash), balances, locked periods and maker-checker;
 * HR's list of allowed actions decides what is offered. Leave is private: never sent to Gemini.
 */

type LeaveRequest = HrLeaveRequestDetail;
type Policy = HrLeavePolicy;

const corr = () => randomUUID();
const words = (value: string) => value.replaceAll("_", " ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const named = (value: string) => value.replace(/\s+/g, " ").trim();
/** "1", "1.5", "0.5" — a day quantity as HR keeps it (up to four decimals), from "10 days" or "1.5". */
function quantity(text: string, signed = false): string | undefined {
  const match = /^([+-]?)\s*(\d{1,4}(?:\.\d{1,4})?)\s*(?:days?|d)?$/i.exec(text.trim());
  if (!match || (!signed && match[1] === "-")) return undefined;
  return `${match[1] === "-" ? "-" : ""}${match[2]}`;
}
const units = (value: string | null | undefined) => Math.round(Number(value ?? 0) * 10000);
/** "1 day", "2.5 days", "0 days" from HR's four-decimal strings. */
export function dayCount(value: string | number) {
  const number = Number(value);
  const text = String(Number(number.toFixed(4)));
  return `${text} ${Math.abs(number) === 1 ? "day" : "days"}`;
}
const yesNo = async () => [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];
const daysAfter = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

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

// ——— Leave types ———

async function typesOf(action: ActionContext, search = "", asOf?: string) {
  const items: HrLeaveType[] = [];
  const day = asOf ?? (await companyToday(action));
  for (let offset = 0; offset < 500; offset += 50) {
    const page = await hr(action).listLeaveTypes(
      action.context,
      hrLeaveQuerySchema.parse({
        company_id: action.company,
        as_of: day,
        ...(search ? { search: search.slice(0, 100) } : {}),
        limit: 50,
        offset,
      }),
    );
    items.push(...page.items);
    if (items.length >= page.total || !page.items.length) break;
  }
  return items;
}
const typeLabel = (type: HrLeaveType) => `${type.code} · ${type.name}${type.paid ? "" : " (unpaid)"}`;
const leaveTypeField = (key: string, prompt: string, keep: (type: HrLeaveType) => boolean, noun: string) =>
  recordField(
    key,
    "Leave type",
    prompt,
    async (action, search) =>
      (await typesOf(action, search))
        .filter(keep)
        .map((type): RecordChoice => ({ value: type.id, code: type.code, name: type.name, label: typeLabel(type) })),
    { noun, sends: "leave_type_id" },
  );

const accrualMethods: Record<string, string> = {
  annual_grant: "Granted yearly",
  monthly_accrual: "Accrued monthly",
  on_completion: "On completing the period",
};
/** The screen's policy for a new leave type. */
const newPolicy = {
  annual_entitlement_days: "20",
  accrual_method: "annual_grant",
  maximum_balance_days: "40",
  minimum_request_days: "0.5",
  maximum_request_days: "30",
};

const quantityField = (
  key: string,
  label: string,
  prompt: string,
  options: { skipped?: string; applies?: ActionField["applies"]; required?: boolean; sends?: string } = {},
): ActionField => ({
  key,
  label,
  prompt,
  required: options.required ?? false,
  ...(options.skipped ? { skipped: options.skipped } : {}),
  ...(options.applies ? { applies: options.applies } : {}),
  ...(options.sends ? { sends: options.sends } : {}),
  async parse(text) {
    const value = /^(?:none|no|zero)$/i.test(text.trim()) ? "0" : quantity(text);
    return value === undefined
      ? { error: 'Give a number of days, such as "20", "1.5" or "0.5".' }
      : { value, display: dayCount(value) };
  },
});
const isPaid = (scope: FieldScope, current?: HrLeaveType) =>
  (scope.values.paid?.value ?? (current ? (current.paid ? "yes" : "no") : "yes")) === "yes";
const carrying = (scope: FieldScope) => scope.values.carry_forward?.value === "yes";

/** The policy questions, shared by a new leave type and a later policy version. */
const policyFields = (current?: HrLeaveType): ActionField[] => [
  quantityField("entitlement", "Days a year", "How many paid days a year? Skip for 20.", {
    skipped: "20 days",
    applies: (scope) => isPaid(scope, current),
    sends: "policy.annual_entitlement_days",
  }),
  {
    ...choiceField(
      "accrual",
      "Credited",
      "How is it credited: granted yearly, accrued monthly or on completing the period? Skip for granted yearly.",
      async () => Object.entries(accrualMethods).map(([value, label]) => ({ label, value })),
      false,
    ),
    skipped: "Granted yearly",
    sends: "policy.accrual_method",
  },
  {
    ...choiceField("carry_forward", "Carry forward", "Can unused days be carried forward? Skip for no.", yesNo, false),
    skipped: "No",
    sends: "policy.carry_forward",
  },
  quantityField("carry_limit", "Carry forward up to", "How many days at most can be carried forward?", {
    required: true,
    applies: carrying,
    sends: "policy.maximum_carry_forward_days",
  }),
  quantityField("maximum_balance", "Balance cap", "What is the most a balance may hold? Skip for 40 days.", {
    skipped: "40 days",
    sends: "policy.maximum_balance_days",
  }),
  quantityField("minimum_request", "Shortest request", "What is the shortest request? Skip for half a day.", {
    skipped: "0.5 days",
    sends: "policy.minimum_request_days",
  }),
  quantityField("maximum_request", "Longest request", "What is the longest single request? Skip for 30 days.", {
    skipped: "30 days",
    sends: "policy.maximum_request_days",
  }),
  {
    ...choiceField(
      "requires_hr",
      "HR approves too",
      "After the reporting manager, does HR approve it too? Skip for yes.",
      yesNo,
      false,
    ),
    skipped: "Yes",
    applies: (scope: FieldScope) => isPaid(scope, current),
    sends: "policy.requires_hr_approval",
  },
  quantityField(
    "document_after",
    "Document needed above",
    "Above how many days does a request need a supporting document? Skip if never.",
    { skipped: "Never", sends: "policy.document_required_after_days" },
  ),
];

/** The policy HR saves, from the answers (the screen's defaults, or the current policy, for the rest). */
function policyOf(values: FieldValues, paid: boolean, from: string, current?: Policy | null) {
  const answer = (key: string) => (key in values ? valueOf(values, key) : undefined);
  const carry = (answer("carry_forward") ?? (current ? (current.carry_forward ? "yes" : "no") : "no")) === "yes";
  const documentAfter =
    "document_after" in values
      ? (valueOf(values, "document_after") ?? null)
      : current
        ? current.document_required_after_days
        : null;
  return {
    effective_from: from,
    annual_entitlement_days: paid
      ? (answer("entitlement") ?? current?.annual_entitlement_days ?? newPolicy.annual_entitlement_days)
      : "0",
    accrual_method: (answer("accrual") ??
      current?.accrual_method ??
      newPolicy.accrual_method) as Policy["accrual_method"],
    carry_forward: carry,
    maximum_carry_forward_days: carry ? (answer("carry_limit") ?? current?.maximum_carry_forward_days ?? "0") : "0",
    maximum_balance_days:
      answer("maximum_balance") ?? current?.maximum_balance_days ?? (paid ? newPolicy.maximum_balance_days : "0"),
    minimum_request_days: answer("minimum_request") ?? current?.minimum_request_days ?? newPolicy.minimum_request_days,
    maximum_request_days: answer("maximum_request") ?? current?.maximum_request_days ?? newPolicy.maximum_request_days,
    requires_hr_approval: paid
      ? (answer("requires_hr") ?? (current ? (current.requires_hr_approval ? "yes" : "no") : "yes")) === "yes"
      : true,
    applicable_cost_center_ids: current?.applicable_cost_center_ids ?? [],
    applicable_employment_setup_ids: [],
    applicable_genders: [],
    document_required_after_days: documentAfter === "0" ? null : documentAfter,
  };
}
const issueOf = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? undefined : (result.error?.issues[0]?.message ?? "HR doesn't accept this policy.");

function typeTarget(type: HrLeaveType): ActionTarget {
  const policy = type.policy;
  const days = (value: string | null | undefined) =>
    value === null || value === undefined ? null : { value, display: dayCount(value) };
  return {
    id: type.id,
    code: type.code,
    name: type.name,
    version: type.version,
    state: type.status,
    record: type,
    values: policy
      ? {
          entitlement: days(policy.annual_entitlement_days),
          accrual: {
            value: policy.accrual_method,
            display: accrualMethods[policy.accrual_method] ?? policy.accrual_method,
          },
          carry_forward: { value: policy.carry_forward ? "yes" : "no", display: policy.carry_forward ? "Yes" : "No" },
          carry_limit: days(policy.maximum_carry_forward_days),
          maximum_balance: days(policy.maximum_balance_days),
          minimum_request: days(policy.minimum_request_days),
          maximum_request: days(policy.maximum_request_days),
          requires_hr: {
            value: policy.requires_hr_approval ? "yes" : "no",
            display: policy.requires_hr_approval ? "Yes" : "No",
          },
          document_after: policy.document_required_after_days ? days(policy.document_required_after_days) : null,
          effective_from: { value: policy.effective_from, display: readableDate(policy.effective_from) },
          reason: null,
        }
      : {},
    facts: [
      { field: "Leave type", value: typeLabel(type) },
      ...(policy
        ? [
            {
              field: "Policy",
              value: `${type.paid ? `${dayCount(policy.annual_entitlement_days)} a year, ${(accrualMethods[policy.accrual_method] ?? "").toLowerCase()}` : "Unpaid"} · from ${readableDate(policy.effective_from)}`,
            },
          ]
        : [{ field: "Policy", value: "None in effect today" }]),
    ],
  };
}
const typeOf = (target: ActionTarget) => target.record as HrLeaveType;

async function typeReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const types = await tolerant(() => typesOf(action));
  const type = types?.find((entry) => entry.id === id);
  if (!type) return undefined;
  return {
    name: type.name,
    evidence: {
      source: "hr-leave-type",
      record_id: type.id,
      label: type.code,
      detail: `${type.name} · ${type.paid ? "paid" : "unpaid"} · ${type.status}${type.policy ? ` · ${dayCount(type.policy.annual_entitlement_days)} a year` : ""}`,
    },
    facts: {
      name: type.name,
      state: type.status,
      policy_from: type.policy?.effective_from ?? "",
      entitlement: type.policy?.annual_entitlement_days ?? "",
    },
  };
}

const leaveType = {
  record: "hr-leave-type",
  noun: "leave type",
  example: "LT-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier
      .trim()
      .replace(/^(?:the )?(?:leave type )?/i, "")
      .replace(/ leave type$/i, "");
    const found = await typesOf(action, wanted);
    const lower = wanted.toLowerCase();
    const exact = found.filter((type) => type.code.toLowerCase() === lower || type.name.toLowerCase() === lower);
    const type = exact.length === 1 ? exact[0] : exact.length === 0 && found.length === 1 ? found[0] : undefined;
    return type ? typeTarget(type) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one leave type "${identifier.trim()}". Name it by its code, such as LT-001, or its exact name.`,
  readBack: typeReadBack,
  stateLabel: (state: string) => (state === "active" ? "is an active leave type" : "is inactive"),
};

const typeActions: ActionDefinition[] = [
  {
    id: "hr-leave-type.create",
    mode: "create",
    record: "hr-leave-type",
    noun: "leave type",
    label: "New leave type",
    permissions: ["hr.leave.type.read", "hr.leave.type.manage"],
    private: true,
    fields: [
      textField(
        "name",
        "Name",
        "What is the leave called? (For example, Annual Leave.)",
        createHrLeaveTypeRequestSchema.shape.name,
        {
          required: true,
        },
      ),
      choiceField("paid", "Paid", "Is it paid leave?", yesNo),
      ...policyFields(),
      {
        ...dateField("effective_from", "Policy from", "From which date does its policy apply? Skip for today.", {
          required: false,
          skipped: "Today",
        }),
        sends: "policy.effective_from",
      },
      decisionReason("Any note on why? Skip if none.", false),
    ],
    form: {
      schema: createHrLeaveTypeRequestSchema,
      set: {
        company_id: "The company in use.",
        code: "AUTO: HR reserves the next LT code when it saves.",
        "policy.applicable_cost_center_ids": "Every cost centre; limiting it to some is done on HR's Leave types page.",
        "policy.applicable_employment_setup_ids": "Retired by HR (cost centres are used instead).",
        "policy.applicable_genders": "None: HR refuses gender-restricted policies without a verified authority.",
      },
    },
    available: (sources) => Boolean(sources.people),
    problem: (values) => {
      const paid = valueOf(values, "paid") !== "no";
      return issueOf(
        createHrLeaveTypeRequestSchema.safeParse({
          company_id: "company",
          code: "AUTO",
          name: valueOf(values, "name") ?? "Leave",
          paid,
          policy: policyOf(values, paid, valueOf(values, "effective_from") ?? "2026-01-01"),
          reason: "",
        }),
      );
    },
    async preview(action, values) {
      const paid = valueOf(values, "paid") !== "no";
      const policy = policyOf(values, paid, valueOf(values, "effective_from") ?? (await companyToday(action)));
      return {
        rows: [
          {
            field: "Decided by",
            value: policy.requires_hr_approval ? "The reporting manager, then HR" : "The reporting manager",
          },
          ...(paid
            ? []
            : [{ field: "Note", value: "Unpaid leave has no entitlement and always needs HR's approval." }]),
        ],
      };
    },
    async execute(action, values, key) {
      const paid = valueOf(values, "paid") !== "no";
      const saved = await hr(action).createLeaveType(
        action.context,
        createHrLeaveTypeRequestSchema.parse({
          company_id: action.company,
          code: "AUTO",
          name: valueOf(values, "name"),
          paid,
          policy: policyOf(values, paid, valueOf(values, "effective_from") ?? (await companyToday(action))),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: typeReadBack,
    expect: (values) => ({ name: valueOf(values, "name") ?? "", state: "active" }),
    notice: "HR saves it active with the next LT code and its first policy version. Balances are credited separately.",
    nextStep: 'To credit balances, ask "post an opening leave balance".',
  },
  {
    ...leaveType,
    id: "hr-leave-type.update",
    mode: "update",
    label: "New leave policy",
    permissions: ["hr.leave.type.read", "hr.leave.type.manage"],
    private: true,
    fields: [
      ...policyFields(),
      dateField("effective_from", "Applies from", "From which date does the new policy apply?"),
      decisionReason("Any note on why? Skip if none.", false),
    ],
    available: (sources) => Boolean(sources.people),
    ready: async (_action, target) =>
      typeOf(target).policy?.effective_to
        ? `${typeOf(target).code}'s current policy already ends on ${readableDate(typeOf(target).policy!.effective_to!)}; a later version is added on HR's Leave types page.`
        : undefined,
    problem: (values, target) => {
      const type = typeOf(target!);
      const current = type.policy;
      const from = valueOf(values, "effective_from");
      if (current && !from)
        return `Say from when the new policy applies (after ${readableDate(current.effective_from)}): tell me to change "Applies from".`;
      if (current && from && from <= current.effective_from)
        return `The new policy must start after the current one (from ${readableDate(current.effective_from)}).`;
      return issueOf(
        updateHrLeavePolicyRequestSchema.safeParse({
          company_id: "company",
          expected_version: type.version,
          policy: policyOf(values, type.paid, from ?? "2026-01-01", current),
          reason: "",
        }),
      );
    },
    async execute(action, values, key, target) {
      const type = typeOf(target!);
      await hr(action).updateLeavePolicy(
        action.context,
        type.id,
        updateHrLeavePolicyRequestSchema.parse({
          company_id: action.company,
          expected_version: type.version,
          policy: policyOf(
            values,
            type.paid,
            valueOf(values, "effective_from") ?? (await companyToday(action)),
            type.policy,
          ),
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: type.id };
    },
    expect: () => ({ state: "active" }),
    notice:
      "HR keeps the current policy until the day before, and adds this as a new version: leave already taken keeps the policy it was taken under.",
  },
  step(leaveType, {
    id: "hr-leave-type.deactivate",
    label: "Deactivate",
    done: "Deactivated",
    verbs: ["deactivate", "remove", "delete", "retire", "disable"],
    from: ["active"],
    permissions: ["hr.leave.type.read", "hr.leave.type.manage"],
    fields: [decisionReason("Why is it being deactivated? Skip if you'd rather not say.", false)],
    manual: true,
    manualHint: (code) => `To retire it, ask "deactivate leave type ${code}".`,
    notice:
      "Removing a leave type deactivates it: its history and balances stay. HR refuses while drafts, pending requests or future approved leave use it.",
    async execute(action, values, key, target) {
      await hr(action).changeLeaveTypeStatus(
        action.context,
        typeOf(target!).id,
        hrLeaveTypeStatusRequestSchema.parse({
          company_id: action.company,
          expected_version: typeOf(target!).version,
          status: "inactive",
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: typeOf(target!).id };
    },
    expect: () => ({ state: "inactive" }),
  }),
  step(leaveType, {
    id: "hr-leave-type.activate",
    label: "Reactivate",
    done: "Reactivated",
    verbs: ["reactivate", "activate", "restore", "enable"],
    from: ["inactive"],
    permissions: ["hr.leave.type.read", "hr.leave.type.manage"],
    fields: [decisionReason("Any note? Skip if none.", false)],
    manual: true,
    manualHint: (code) => `To use it again, ask "reactivate leave type ${code}".`,
    async execute(action, values, key, target) {
      await hr(action).changeLeaveTypeStatus(
        action.context,
        typeOf(target!).id,
        hrLeaveTypeStatusRequestSchema.parse({
          company_id: action.company,
          expected_version: typeOf(target!).version,
          status: "active",
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: typeOf(target!).id };
    },
    expect: () => ({ state: "active" }),
  }),
];

// ——— Leave requests ———

const requestStates: Record<string, string> = {
  draft: "is a draft; submit it to the reporting manager next",
  pending_manager: "is waiting for the reporting manager",
  pending_hr: "is waiting for HR",
  approved: "is approved",
  rejected: "was rejected",
  cancelled: "was cancelled",
};
const portions: Record<string, string> = { full: "Full day", first_half: "First half", second_half: "Second half" };
const errorText = (error: unknown) =>
  error && typeof error === "object" && "message" in error ? String(error.message) : "HR couldn't read it.";

/** HR's leave evidence for the range: the working days it would charge, the balance, the route and what blocks it. */
async function leaveEvidence(
  action: ActionContext,
  employee: string,
  type: string,
  from: string,
  to: string,
  document?: string,
) {
  return hr(action).leaveContext(
    action.context,
    hrLeaveContextQuerySchema.parse({
      company_id: action.company,
      employee_id: employee,
      leave_type_id: type,
      from_date: from,
      to_date: to,
      ...(document ? { document_id: document } : {}),
    }),
  );
}
const chargeableOf = (days: { on_date: string; chargeable: boolean }[]) =>
  days.filter((day) => day.chargeable).map((day) => day.on_date);
const datesText = (dates: readonly string[]) =>
  dates.length <= 3
    ? dates.map((day) => readableDate(day)).join(", ")
    : `${readableDate(dates[0]!)} to ${readableDate(dates.at(-1)!)}`;

/** The last day of the leave, read with HR's evidence for the range (its hash is sent with the request). */
const untilField: ActionField = {
  key: "to_date",
  label: "To",
  prompt: "Until which day (inclusive)?",
  required: true,
  input: "date",
  async choices() {
    return [{ label: "Same day", value: "same day" }];
  },
  async parse(text, action, scope) {
    const from = scope.values.from_date?.value;
    if (!from) return { error: "Give the first day first." };
    const day = /^(?:the )?same day$|^just (?:that|the one) day$|^one day$/i.test(text.trim())
      ? from
      : parseDate(text, await companyToday(action));
    if (!day) return { error: "Enter a date such as 12 Dec 2026, or say same day." };
    if (day < from) return { error: "The last day can't be before the first." };
    if (daysAfter(from, day) > 61) return { error: "HR takes one request for at most 62 calendar days: split it." };
    const employee = scope.values.employee?.value;
    const type = scope.values.leave_type?.value;
    if (!employee || !type) return { error: "Choose the employee and leave type first." };
    let context;
    try {
      context = await leaveEvidence(action, employee, type, from, day);
    } catch (error) {
      return { error: `HR can't read that leave: ${errorText(error)}` };
    }
    const chargeable = chargeableOf(context.days);
    const policy = context.days.find((entry) => entry.chargeable && entry.policy)?.policy ?? null;
    const issues = [...new Set(context.days.filter((entry) => entry.chargeable).flatMap((entry) => entry.issues))];
    return {
      value: day,
      display: readableDate(day),
      meta: {
        hash: context.hash,
        chargeable: chargeable.join(","),
        available: context.balance?.paid ? context.balance.available : "",
        type_name: context.balance?.leave_type ?? context.types.find((entry) => entry.id === type)?.name ?? "",
        manager: context.manager_name ?? "",
        hr: String(Boolean(policy?.requires_hr_approval)),
        minimum: policy?.minimum_request_days ?? "",
        maximum: policy?.maximum_request_days ?? "",
        document_after: policy?.document_required_after_days ?? "",
        documents: String(context.documents.length),
        blockers: context.blockers.join(" "),
        issues: issues.join(" "),
      },
    };
  },
};
const single = (scope: FieldScope) =>
  Boolean(scope.values.to_date?.value) && scope.values.to_date?.value === scope.values.from_date?.value;
/** Days the request charges: each working day in full, or half of a single day. */
function charged(values: FieldValues) {
  const meta = values.to_date?.meta ?? {};
  const dates = (meta.chargeable ?? "").split(",").filter(Boolean);
  const portion = valueOf(values, "portion") ?? "full";
  return {
    dates,
    allocations: dates.map((on_date) => ({ on_date, portion: dates.length === 1 ? portion : "full" })),
    total: dates.length === 1 && portion !== "full" ? 0.5 : dates.length,
  };
}
const needsDocument = (values: FieldValues) => {
  const after = values.to_date?.meta?.document_after;
  return Boolean(after) && charged(values).total * 10000 > units(after);
};

const requestFields: readonly ActionField[] = [
  employeeField("Who is the leave for?"),
  leaveTypeField(
    "leave_type",
    "Which leave type?",
    (type) => type.status === "active" && Boolean(type.policy),
    "active leave type",
  ),
  { ...dateField("from_date", "From", "From which day?"), sends: "from_date" },
  untilField,
  {
    ...choiceField("portion", "Day", "The whole day or half of it?", async () =>
      Object.entries(portions).map(([value, label]) => ({ label, value })),
    ),
    applies: single,
    sends: "days.portion",
  },
  {
    ...recordField(
      "document",
      "Supporting document",
      "This leave needs a verified supporting document. Which one?",
      async (action, search, scope) => {
        const values = scope.values;
        const context = await tolerant(() =>
          leaveEvidence(
            action,
            values.employee!.value,
            values.leave_type!.value,
            values.from_date!.value,
            values.to_date!.value,
          ),
        );
        return (context?.documents ?? [])
          .filter((document) => !search || document.name.toLowerCase().includes(search.toLowerCase()))
          .map((document) => ({ value: document.id, code: document.name, name: document.name, label: document.name }));
      },
      { noun: "verified document", sends: "document_id" },
    ),
    applies: (scope: FieldScope) => needsDocument(scope.values),
  },
  decisionReason("What is the leave for? Skip if you'd rather not say.", false),
];

function requestTarget(item: LeaveRequest): ActionTarget {
  const name = named(item.display_name);
  return {
    id: item.id,
    code: item.reference,
    name: `${item.employee_number} ${name} · ${item.leave_type}`,
    version: item.version,
    state: item.status,
    record: item,
    values: {},
    facts: [
      { field: "Leave", value: `${item.reference} · ${item.leave_type}${item.paid ? "" : " (unpaid)"}` },
      { field: "Employee", value: `${item.employee_number} · ${name}` },
      {
        field: "Dates",
        value: `${readableDate(item.from_date)}${item.to_date !== item.from_date ? ` to ${readableDate(item.to_date)}` : ""} (${dayCount(item.requested_days)})`,
      },
      ...(item.context?.manager_name ? [{ field: "Reporting manager", value: item.context.manager_name }] : []),
      ...(item.context?.balance?.paid
        ? [{ field: "Available now", value: dayCount(item.context.balance.available) }]
        : []),
    ],
  };
}
const requestOf = (target: ActionTarget) => target.record as LeaveRequest;

async function requestReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = await tolerant(() => hr(action).getLeaveRequest(action.context, action.company, id));
  if (!item) return undefined;
  return {
    name: `${item.employee_number} ${named(item.display_name)} · ${item.leave_type}`,
    evidence: {
      source: "hr-leave-request",
      record_id: item.id,
      label: item.reference,
      detail: `${named(item.display_name)} · ${item.leave_type} · ${readableDate(item.from_date)}${item.to_date !== item.from_date ? ` to ${readableDate(item.to_date)}` : ""} · ${dayCount(item.requested_days)} · ${words(item.status)}`,
    },
    facts: { state: item.status, days: item.requested_days, allowed: item.allowed_actions.join(",") },
  };
}

const request = {
  record: "hr-leave-request",
  noun: "leave request",
  example: "LVR-001",
  async load(action: ActionContext, identifier: string) {
    const wanted = identifier.trim().replace(/^(?:for|of)\s+/i, "");
    const found = (
      await hr(action).listLeaveRequests(
        action.context,
        hrLeaveRequestQuerySchema.parse({
          company_id: action.company,
          as_of: await companyToday(action),
          search: wanted.slice(0, 100),
          limit: 50,
        }),
      )
    ).items;
    const byCode = found.filter((item) => item.reference.toLowerCase() === wanted.toLowerCase());
    const open = found.filter((item) => ["draft", "pending_manager", "pending_hr"].includes(item.status));
    const item = byCode.length === 1 ? byCode[0] : byCode.length === 0 && open.length === 1 ? open[0] : undefined;
    return item ? requestTarget(await hr(action).getLeaveRequest(action.context, action.company, item.id)) : undefined;
  },
  missing: (identifier: string) =>
    `I couldn't find exactly one leave request "${identifier.trim()}". Name it by its code, such as LVR-001, or the employee when they have one open request.`,
  readBack: requestReadBack,
  stateLabel: (state: string) => requestStates[state],
};

const overrideNote =
  "HR lets a super administrator decide their own request only as an audited override, which is made on HR's Leave approval page.";
/** Why HR won't let this user take the step, when its allowed actions leave it out. */
function unavailable(verb: "submit" | "decide" | "cancel", item: LeaveRequest, action: ActionContext) {
  const blockers = (item.context?.blockers ?? []).join(" ");
  if (!item.context)
    return `HR can't read this leave's evidence now: ${item.context_unavailable ?? "it is unavailable"}.`;
  if (item.context.blockers.some((entry) => entry.includes("locked attendance")))
    return "The leave overlaps a locked attendance month, so it can't change.";
  if (!item.workflow_managed) return "This is an older leave request, kept by HR as read-only history.";
  if (verb === "submit") {
    if (item.requested_by !== action.context.actor.userId)
      return "Only the person who raised the request can submit it.";
    if (blockers) return `HR can't take it forward yet: ${blockers}`;
    return "Submitting needs hr.leave.request.submit permission.";
  }
  if (verb === "cancel") {
    if (item.status === "approved")
      return item.self_decision_requires_override
        ? `You raised, submitted, decided or are the subject of ${item.reference}, so HR needs an independent HR approver to cancel approved leave. ${overrideNote}`
        : "Cancelling approved leave needs hr.leave.request.cancel and hr.leave.request.hr_approve permission.";
    if (item.requested_by !== action.context.actor.userId)
      return "Only the person who raised the request can cancel it.";
    return "Cancelling needs hr.leave.request.cancel permission.";
  }
  if (item.status === "pending_manager" && item.manager_user_id !== action.context.actor.userId)
    return `It is waiting for ${item.context.manager_name ?? "the employee's reporting manager"}, who decides it first.`;
  if (item.self_decision_requires_override)
    return `You raised, submitted or are the subject of it${item.status === "pending_hr" ? ", or decided it as manager" : ""}, so HR needs someone else to decide. ${overrideNote}`;
  if (blockers) return `HR can't approve it while: ${blockers}`;
  const stage = item.status === "pending_manager" ? "manager" : "hr";
  return `Deciding at this stage needs hr.leave.request.${stage}_approve (or _reject) permission.`;
}
const offeredWhen = (wanted: string) => (facts: Record<string, string>) =>
  (facts.allowed ?? "").split(",").some((entry) => entry === wanted || entry.endsWith(`_${wanted}`));

async function requestAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "submit" | "cancel" | "manager_approve" | "manager_reject" | "hr_approve" | "hr_reject" | "cancel_approved",
  reason: string,
) {
  const item = requestOf(target);
  const checked = act === "submit" || act.endsWith("_approve") || act === "cancel_approved";
  await hr(action).actOnLeaveRequest(
    action.context,
    item.id,
    hrLeaveRequestActionRequestSchema.parse({
      company_id: action.company,
      action: act,
      expected_version: item.version,
      ...(checked && item.context ? { expected_evidence_hash: item.context.hash } : {}),
      reason,
      override_self_approval: false,
    }),
    key,
    corr(),
  );
  return { id: item.id };
}

const requestActions: ActionDefinition[] = [
  {
    id: "hr-leave-request.create",
    mode: "create",
    record: "hr-leave-request",
    noun: "leave request",
    label: "New leave request",
    permissions: ["hr.leave.request.read", "hr.leave.request.create"],
    private: true,
    fields: requestFields,
    form: {
      schema: createHrLeaveRequestSchema,
      set: {
        company_id: "The company in use.",
        to_date: "Asked as the last day.",
        "days.on_date": "Each working day HR's calendar charges in the range.",
        expected_evidence_hash: "HR's leave evidence for the range, read when the last day is given.",
      },
    },
    available: (sources) => Boolean(sources.people),
    async prepare(action) {
      const usable =
        (await tolerant(() => typesOf(action)))?.filter((type) => type.status === "active" && type.policy) ?? [];
      return usable.length
        ? undefined
        : help('HR has no active leave type with a policy in effect yet. Create one first: ask "create a leave type".');
    },
    problem: (values) => {
      const meta = values.to_date?.meta;
      if (!meta) return undefined;
      if (meta.blockers) return `HR can't take this leave: ${meta.blockers}`;
      const { dates, total } = charged(values);
      if (!dates.length) return "Those dates have no working days to charge (they are off days or holidays).";
      if (meta.issues) return `HR can't charge those days yet: ${meta.issues}`;
      const amount = total * 10000;
      if ((meta.minimum && amount < units(meta.minimum)) || (meta.maximum && amount > units(meta.maximum)))
        return `${meta.type_name || "This leave"} is taken ${meta.minimum ? `from ${dayCount(meta.minimum)}` : ""}${meta.maximum ? ` up to ${dayCount(meta.maximum)}` : ""} at a time; this is ${dayCount(total)}.`;
      if (meta.available && units(meta.available) < amount)
        return `Only ${dayCount(meta.available)} of ${meta.type_name || "this leave"} is available, and this is ${dayCount(total)}. A balance is credited first: ask "post a leave balance".`;
      if (needsDocument(values) && !valueOf(values, "document"))
        return meta.documents === "0"
          ? `Above ${dayCount(meta.document_after!)} this leave needs a verified supporting document, and the employee has none on record yet.`
          : "Choose the supporting document.";
      return undefined;
    },
    async preview(_action, values) {
      const meta = values.to_date?.meta;
      if (!meta) return {};
      const { dates, total } = charged(values);
      return {
        rows: [
          { field: "Days charged", value: `${dayCount(total)}${dates.length ? ` (${datesText(dates)})` : ""}` },
          ...(meta.available
            ? [{ field: "Available", value: `${dayCount(meta.available)} of ${meta.type_name}` }]
            : []),
          {
            field: "Decided by",
            value: `${meta.manager ? `${meta.manager} (reporting manager)` : "The reporting manager"}${meta.hr === "true" ? ", then HR" : ""}`,
          },
        ],
      };
    },
    async execute(action, values, key) {
      const meta = values.to_date!.meta!;
      const document = valueOf(values, "document");
      let hash = meta.hash!;
      if (document) {
        // HR's evidence includes the document: read it again with it, and make sure nothing else moved.
        const context = await leaveEvidence(
          action,
          valueOf(values, "employee")!,
          valueOf(values, "leave_type")!,
          valueOf(values, "from_date")!,
          valueOf(values, "to_date")!,
          document,
        );
        if (chargeableOf(context.days).join(",") !== meta.chargeable || context.blockers.length)
          throw new Error("HR's leave evidence changed since the summary. Ask again to review it.");
        hash = context.hash;
      }
      const saved = await hr(action).createLeaveRequest(
        action.context,
        createHrLeaveRequestSchema.parse({
          company_id: action.company,
          employee_id: valueOf(values, "employee"),
          leave_type_id: valueOf(values, "leave_type"),
          from_date: valueOf(values, "from_date"),
          to_date: valueOf(values, "to_date"),
          document_id: document ?? null,
          days: charged(values).allocations,
          reason: valueOf(values, "reason") ?? "",
          expected_evidence_hash: hash,
        }),
        key,
        corr(),
      );
      return { id: saved.id };
    },
    readBack: requestReadBack,
    expect: (values) => ({ state: "draft", days: String(charged(values).total) }),
    notice:
      "It is saved as a draft with the next LVR code. Submitted, it goes to the employee's reporting manager (then HR when the policy says so); approved, it is taken from the balance.",
  },
  step(request, {
    id: "hr-leave-request.submit",
    label: "Submit",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    permissions: ["hr.leave.request.read", "hr.leave.request.submit"],
    fields: [],
    offer: offeredWhen("submit"),
    ready: async (action, target) =>
      requestOf(target).allowed_actions.includes("submit")
        ? undefined
        : unavailable("submit", requestOf(target), action),
    notice: "It goes to the employee's reporting manager.",
    execute: (action, _values, key, target) => requestAct(action, target!, key, "submit", ""),
    expect: () => ({ state: "pending_manager" }),
  }),
  ...(["approve", "reject"] as const).map((decision) =>
    step(request, {
      id: `hr-leave-request.${decision}`,
      label: decision === "approve" ? "Approve" : "Reject",
      done: decision === "approve" ? "Approved" : "Rejected",
      verbs: decision === "approve" ? ["approve", "grant"] : ["reject", "decline", "refuse"],
      from: ["pending_manager", "pending_hr"],
      permissions: ["hr.leave.request.read"],
      fields: [
        decisionReason(
          decision === "approve" ? "Any note with the approval? Skip if none." : "Why is it rejected?",
          decision === "reject",
        ),
      ],
      offer: offeredWhen(decision),
      ready: async (action, target) => {
        const item = requestOf(target);
        const stage = item.status === "pending_manager" ? "manager" : "hr";
        return item.allowed_actions.includes(`${stage}_${decision}` as never)
          ? undefined
          : unavailable("decide", item, action);
      },
      notice:
        decision === "approve"
          ? "The manager's approval sends it to HR when the policy needs HR; once approved, the days are taken from the balance."
          : "A rejected request is closed; a new one can be raised.",
      execute: (action, values, key, target) =>
        requestAct(
          action,
          target!,
          key,
          `${requestOf(target!).status === "pending_manager" ? "manager" : "hr"}_${decision}`,
          valueOf(values, "reason") ?? "",
        ),
      expect: (_values, target) => {
        const item = requestOf(target!);
        return {
          state:
            decision === "reject"
              ? "rejected"
              : item.status === "pending_manager" && item.requires_hr_approval
                ? "pending_hr"
                : "approved",
        };
      },
    }),
  ),
  step(request, {
    id: "hr-leave-request.cancel",
    label: "Cancel",
    done: "Cancelled",
    verbs: ["cancel", "withdraw", "revoke"],
    from: ["draft", "pending_manager", "pending_hr", "approved"],
    permissions: ["hr.leave.request.read", "hr.leave.request.cancel"],
    fields: [
      {
        ...decisionReason("Why is it cancelled?", true),
        // A reason is needed only to reverse approved leave.
        applies: (scope: FieldScope) => scope.values._approved?.value === "yes",
      },
      {
        ...decisionReason("Why is it cancelled? Skip if you'd rather not say.", false),
        key: "note",
        applies: (scope: FieldScope) => scope.values._approved?.value !== "yes",
      },
    ],
    given: (target) => ({
      _approved: { value: requestOf(target).status === "approved" ? "yes" : "no", display: "" },
    }),
    manual: true,
    manualHint: (code) => `To withdraw it, ask "cancel leave ${code}".`,
    ready: async (action, target) => {
      const item = requestOf(target);
      const wanted = item.status === "approved" ? "cancel_approved" : "cancel";
      return item.allowed_actions.includes(wanted) ? undefined : unavailable("cancel", item, action);
    },
    notice: "Cancelling approved leave is an HR decision: it is recorded, and the days are given back to the balance.",
    execute: (action, values, key, target) =>
      requestAct(
        action,
        target!,
        key,
        requestOf(target!).status === "approved" ? "cancel_approved" : "cancel",
        valueOf(values, "reason") ?? valueOf(values, "note") ?? "",
      ),
    expect: () => ({ state: "cancelled" }),
  }),
];

// ——— Balance postings ———

const postingKinds: Record<string, { label: string; period: boolean }> = {
  opening: { label: "Opening balance", period: false },
  accrual: { label: "Accrual", period: true },
  carry_forward: { label: "Carry forward", period: true },
  adjustment: { label: "Adjustment (+ or −)", period: false },
  expiry: { label: "Expiry", period: true },
};
const withPeriod = (scope: FieldScope) => Boolean(postingKinds[scope.values.kind?.value ?? ""]?.period);

async function balanceOf(
  action: ActionContext,
  employee: string,
  type: string,
  asOf: string,
): Promise<HrLeaveBalance | undefined> {
  return (
    await hr(action).listLeaveBalances(
      action.context,
      hrLeaveBalanceQuerySchema.parse({
        company_id: action.company,
        as_of: asOf,
        employee_id: employee,
        leave_type_id: type,
        limit: 1,
      }),
    )
  ).items[0];
}
/** The signed quantity HR posts: an expiry takes days away, the others add them (an adjustment may be either). */
function signedDays(values: FieldValues) {
  const days = valueOf(values, "days") ?? "0";
  const kind = valueOf(values, "kind");
  return kind === "expiry" && !days.startsWith("-") ? `-${days}` : days;
}

/** The posting date, read with the balance as of that day (its hash is sent with the posting). */
const postingDateField: ActionField = {
  key: "effective_on",
  label: "Posting date",
  prompt: "On which date is it posted? (Today or earlier.)",
  required: true,
  input: "date",
  sends: "effective_on",
  async choices() {
    return [{ label: "Today", value: "today" }];
  },
  async parse(text, action, scope) {
    const today = await companyToday(action);
    const day = parseDate(text, today);
    if (!day) return { error: "Enter a date such as today or 1 Dec 2026." };
    if (day > today) return { error: "HR doesn't post balances in the future: give today or an earlier date." };
    const employee = scope.values.employee?.value;
    const type = scope.values.leave_type?.value;
    if (!employee || !type) return { error: "Choose the employee and leave type first." };
    let balance: HrLeaveBalance | undefined;
    try {
      balance = await balanceOf(action, employee, type, day);
    } catch (error) {
      return { error: `HR can't read that balance: ${errorText(error)}` };
    }
    if (!balance)
      return { error: "HR has no balance for that employee and leave type on that date (no placement covers it)." };
    const type_ = (await typesOf(action, "", day)).find((entry) => entry.id === type);
    return {
      value: day,
      display: readableDate(day),
      meta: {
        hash: balance.hash,
        balance: balance.balance,
        available: balance.available,
        type_name: balance.leave_type,
        maximum: type_?.policy?.maximum_balance_days ?? "",
        carry: type_?.policy ? String(type_.policy.carry_forward) : "",
        carry_limit: type_?.policy?.maximum_carry_forward_days ?? "",
      },
    };
  },
};

function postingId(employee: string, type: string, on: string, id: string) {
  return [employee, type, on, id].join("|");
}
async function postingReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const [employee, type, on, posting] = id.split("|");
  if (!employee || !type || !on || !posting) return undefined;
  const ledger = await tolerant(() =>
    hr(action).leaveLedger(
      action.context,
      hrLeaveLedgerQuerySchema.parse({
        company_id: action.company,
        employee_id: employee,
        leave_type_id: type,
        as_of: on,
        limit: 100,
      }),
    ),
  );
  const item = ledger?.items.find((entry) => entry.id === posting);
  if (!ledger || !item) return undefined;
  return {
    name: `${ledger.balance.employee_number} ${named(ledger.balance.display_name)} · ${ledger.balance.leave_type}`,
    evidence: {
      source: "hr-leave-balance",
      record_id: posting,
      label: `${ledger.balance.employee_number} ${ledger.balance.leave_type}`,
      detail: `${capital(words(item.kind))} of ${dayCount(item.days)} on ${readableDate(item.effective_on)} · balance ${dayCount(ledger.balance.balance)}, available ${dayCount(ledger.balance.available)}`,
    },
    facts: { kind: item.kind, days: item.days },
  };
}

const postingActions: ActionDefinition[] = [
  {
    id: "hr-leave-balance.post",
    mode: "create",
    record: "hr-leave-balance",
    noun: "leave balance posting",
    label: "Leave balance posting",
    permissions: ["hr.leave.balance.read", "hr.leave.balance.adjust"],
    private: true,
    fields: [
      employeeField("Whose balance is it?"),
      leaveTypeField(
        "leave_type",
        "Which leave type? (Paid leave only.)",
        (type) => type.status === "active" && type.paid && Boolean(type.policy),
        "active paid leave type",
      ),
      choiceField(
        "kind",
        "Posting",
        "What is posted: an opening balance, an accrual, a carry forward, an adjustment or an expiry?",
        async () => Object.entries(postingKinds).map(([value, kind]) => ({ label: kind.label, value })),
      ),
      {
        key: "days",
        label: "Days",
        prompt: "How many days? (For an adjustment, a minus takes days away, such as -2.)",
        required: true,
        async parse(text, _action, scope) {
          const adjustment = scope.values.kind?.value === "adjustment";
          const value = quantity(text, adjustment);
          if (!value || Number(value) === 0)
            return {
              error: adjustment
                ? 'Give a non-zero number of days, such as "2" or "-1.5".'
                : 'Give a number of days, such as "10" or "1.5".',
            };
          return { value, display: dayCount(value) };
        },
      },
      postingDateField,
      {
        ...dateField("period_start", "Period from", "Which period does it cover? Its first day:", {
          applies: withPeriod,
        }),
        sends: "period_start",
      },
      {
        ...dateField("period_end", "Period to", "And its last day (no later than the posting date)?", {
          applies: withPeriod,
        }),
        sends: "period_end",
      },
      decisionReason("Why is it posted?", true),
    ],
    form: {
      schema: hrLeaveBalancePostingRequestSchema,
      set: {
        company_id: "The company in use.",
        expected_balance_hash: "HR's balance as of the posting date, read when the date is given.",
      },
    },
    available: (sources) => Boolean(sources.people),
    problem: (values) => {
      const meta = values.effective_on?.meta;
      if (!meta) return undefined;
      const amount = units(signedDays(values));
      const kind = valueOf(values, "kind");
      if (amount < 0 && units(meta.available) + amount < 0)
        return `That would take more than the ${dayCount(meta.available ?? "0")} available (leave already approved or reserved is kept).`;
      if (amount > 0 && units(meta.maximum) > 0 && units(meta.balance) + amount > units(meta.maximum))
        return `${meta.type_name} balances hold at most ${dayCount(meta.maximum!)}; this would make ${dayCount((units(meta.balance) + amount) / 10000)}.`;
      if (kind === "carry_forward" && (meta.carry !== "true" || amount > units(meta.carry_limit)))
        return meta.carry !== "true"
          ? `${meta.type_name}'s policy doesn't carry days forward.`
          : `${meta.type_name} carries forward at most ${dayCount(meta.carry_limit!)}.`;
      const start = valueOf(values, "period_start");
      const end = valueOf(values, "period_end");
      const on = valueOf(values, "effective_on");
      if (start && end && (end < start || (on && end > on)))
        return "The period must end on or after it starts, and no later than the posting date.";
      return undefined;
    },
    async preview(_action, values) {
      const meta = values.effective_on?.meta;
      if (!meta) return {};
      const after = (units(meta.balance) + units(signedDays(values))) / 10000;
      return {
        rows: [
          { field: "Balance", value: `${dayCount(meta.balance ?? "0")} → ${dayCount(after)}` },
          { field: "Posted as", value: `${dayCount(signedDays(values))} of ${meta.type_name}` },
        ],
      };
    },
    async execute(action, values, key) {
      const employee = valueOf(values, "employee")!;
      const type = valueOf(values, "leave_type")!;
      const on = valueOf(values, "effective_on")!;
      const saved = await hr(action).postLeaveBalance(
        action.context,
        hrLeaveBalancePostingRequestSchema.parse({
          company_id: action.company,
          employee_id: employee,
          leave_type_id: type,
          effective_on: on,
          kind: valueOf(values, "kind"),
          days: signedDays(values),
          period_start: valueOf(values, "period_start") ?? null,
          period_end: valueOf(values, "period_end") ?? null,
          expected_balance_hash: values.effective_on!.meta!.hash,
          reason: valueOf(values, "reason") ?? "",
        }),
        key,
        corr(),
      );
      return { id: postingId(employee, type, on, saved.id) };
    },
    readBack: postingReadBack,
    expect: (values) => ({ kind: valueOf(values, "kind") ?? "", days: signedDays(values) }),
    notice:
      "HR posts it at once to the employee's leave ledger with the next LBP code; a posting is never edited, a later adjustment corrects it.",
  },
];

export const leaveActions: readonly ActionDefinition[] = [...requestActions, ...typeActions, ...postingActions];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
const dateWord = String.raw`(?:today|tomorrow|yesterday|\d{1,2}(?:st|nd|rd|th)? [a-z]+(?: \d{4})?|[a-z]+ \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4})`;
const definitionOf = (id: string) => leaveActions.find((entry) => entry.id === id);
const started = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const leaveNoun = String.raw`(?:leave(?: requests?| applications?)?|time off|leave application)`;
/** "Apply for annual leave for EMP-111 from 7 Dec 2026 to 9 Dec 2026", "request leave for Ali tomorrow". */
const requestCreate = new RegExp(
  String.raw`${lead}(?:(?:apply for|request|book|raise|create|add|enter|log|record|new|submit (?:a|an|new)) (?:a |an |the |some )?(?:new )?(?:([a-z]+(?: [a-z]+)?) )?${leaveNoun})(?: for (?:employee )?(.+?))?(?: (?:from |on |for )?(${dateWord}))?(?: (?:to|until|till|through|-) (${dateWord}))?${end}`,
  "i",
);
const typeCreate = new RegExp(
  String.raw`${lead}(?:create|add|set up|make|define|new) (?:a |an |the )?(?:new )?leave type(?: (?:called|named) (.+?))?${end}`,
  "i",
);
const typeStep = new RegExp(
  String.raw`${lead}(deactivate|remove|delete|retire|disable|reactivate|activate|restore|enable|change|edit|update|modify) (?:the )?(?:leave type|leave policy(?: (?:of|for))?) (.+?)${end}`,
  "i",
);
const postingCreate = new RegExp(
  String.raw`${lead}(?:post|credit|add|record|enter|adjust|give) (?:an? |the )?(?:(opening|accrual|carry[- ]forward|expiry|adjustment) )?(?:leave )?(?:balance )?(?:posting|adjustment|credit|balance|accrual|carry[- ]forward|expiry)?(?: (?:of|for) (.+?))?${end}`,
  "i",
);
const postingWords =
  /\b(?:leave balance|balance posting|opening (?:leave )?balance|leave (?:accrual|credit|adjustment|carry[- ]forward|expiry)|(?:accrual|carry[- ]forward|expiry) of leave)\b/i;
const code = String.raw`(?:LVR|LT)-\d{3,10}`;
const recordStep = new RegExp(
  String.raw`${lead}(submit|send|approve|grant|reject|decline|refuse|cancel|withdraw|revoke|deactivate|remove|delete|retire|disable|reactivate|activate|restore|enable|change|edit|update|modify) (?:the )?(?:${leaveNoun} |leave type )?(?:(?:for|of) )?(${code}|.+?)(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const requestIds: readonly [RegExp, string][] = [
  [/^(?:submit|send)$/i, "submit"],
  [/^(?:approve|grant)$/i, "approve"],
  [/^(?:reject|decline|refuse)$/i, "reject"],
  [/^(?:cancel|withdraw|revoke)$/i, "cancel"],
];
const typeIds: readonly [RegExp, string][] = [
  [/^(?:deactivate|remove|delete|retire|disable)$/i, "deactivate"],
  [/^(?:reactivate|activate|restore|enable)$/i, "activate"],
  [/^(?:change|edit|update|modify)$/i, "update"],
];
const pickId = (ids: readonly [RegExp, string][], verb: string) => ids.find(([pattern]) => pattern.test(verb))?.[1];

/**
 * "Apply for annual leave for EMP-111 from 7 Dec 2026 to 9 Dec 2026", "approve LVR-001",
 * "reject the leave request for EMP-111 because cover is short", "cancel leave LVR-002",
 * "create a leave type called Study Leave", "deactivate leave type LT-003",
 * "post an opening leave balance for EMP-111". Undefined otherwise.
 */
export function matchLeaveRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = typeCreate.exec(text);
  if (match) return started("hr-leave-type.create", { fields: match[1] ? { name: match[1] } : {} });
  match = typeStep.exec(text);
  if (match) {
    const id = pickId(typeIds, match[1]!);
    return id ? started(`hr-leave-type.${id}`, { identifier: match[2]! }) : undefined;
  }
  if (postingWords.test(text)) {
    match = postingCreate.exec(text);
    if (match) {
      const named = /\b(opening|accrual|carry[- ]forward|expiry|adjust(?:ment)?)\b/i.exec(text)?.[1]?.toLowerCase();
      const kind = named?.startsWith("adjust") ? "adjustment" : named?.replace(/[- ]/, "_");
      return started("hr-leave-balance.post", {
        fields: {
          ...(kind ? { kind } : {}),
          ...(match[2] ? { employee: match[2].replace(/^leave (?:for|of) /i, "") } : {}),
        },
      });
    }
  }
  match = requestCreate.exec(text);
  // "Request leave", "apply for annual leave for EMP-111 from …": the leave type is named before "leave".
  if (match && !/^(?:a|an|the|my)$/i.test(match[1] ?? "")) {
    const type = match[1] && !/^(?:some|new)$/i.test(match[1]) ? `${match[1]} leave` : undefined;
    return started("hr-leave-request.create", {
      fields: {
        ...(match[2] ? { employee: match[2] } : {}),
        ...(type ? { leave_type: type } : {}),
        ...(match[3] ? { from_date: match[3] } : {}),
        ...(match[4] ? { to_date: match[4] } : match[3] && !match[4] ? {} : {}),
      },
    });
  }
  match = recordStep.exec(text);
  if (match) {
    // A code anywhere names the record ("reject the application for leave LVR-002").
    const identifier = new RegExp(code, "i").exec(text)?.[0] ?? match[2]!.trim();
    const byCode = new RegExp(`^${code}$`, "i").test(identifier);
    const leaveWord = /\b(?:leave|time off)\b/i.test(text);
    if (!byCode && !leaveWord) return undefined;
    const isType = /^LT-/i.test(identifier) || /\bleave type\b/i.test(text);
    const id = isType ? pickId(typeIds, match[1]!) : pickId(requestIds, match[1]!);
    if (!id || /^(?:a|an|new)$/i.test(identifier)) return undefined;
    const definition = definitionOf(`${isType ? "hr-leave-type" : "hr-leave-request"}.${id}`);
    if (!definition) return undefined;
    const reason = match[3];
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
