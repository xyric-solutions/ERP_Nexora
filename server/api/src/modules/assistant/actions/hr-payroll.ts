import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  createHrPayrollRecordSchema,
  hrPayrollJournalActionSchema,
  hrPayrollJournalQuerySchema,
  hrPayrollOptionsQuerySchema,
  hrPayrollPaymentActionSchema,
  hrPayrollPaymentQuerySchema,
  hrPayrollRecordActionSchema,
  hrPayrollRunActionSchema,
  hrPayrollRunQuerySchema,
  hrPayrollWorkspaceQuerySchema,
  hrPayslipQuerySchema,
  hrPayslipReleaseSchema,
  type HrPayrollItem,
  type HrPayrollJournalWorkspace,
  type HrPayrollOptions,
  type HrPayrollPaymentWorkspace,
  type HrPayrollRunWorkspace,
  type HrPayslipWorkspace,
} from "@nexora/contracts";
import { loanSchedule, validatePayrollFormula } from "../../hr/payroll-workspace.js";
import type { ActionRequest } from "./engine.js";
import {
  amountField,
  choiceField,
  companyToday,
  dateField,
  linesOf,
  money,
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
import { monthText, parseMonth } from "./hr-attendance.js";
import { decisionReason, help, hr, tolerant } from "./hr-hire.js";

/**
 * Payroll from the chat (assistant plan, Phase H, H9): pay components and salary
 * structures (created, deactivated, reactivated), payroll adjustments and loans or salary
 * advances (draft → submitted → approved by someone else; cancelled by their preparer),
 * and each month's governed workflow: the run (open → calculate → submit → approve, or
 * return), its accrual journal (prepare → accept → post), the salary payment batch
 * (prepare → approve → confirm each bank payment) and payslip release. Salary assignment and
 * revision are the hire chain's (hr-hire.ts). HR's own methods check the hr.payroll.*
 * permission, company, source hashes, frozen periods and maker-checker; the assistant reads
 * HR's allowed actions and blockers to say up front why a step can't be taken. Payroll is
 * private: never sent to Gemini, and never changed while impersonating (the engine refuses).
 */

const corr = () => randomUUID();
const words = (value: string) => value.replaceAll("_", " ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const named = (value: string) => value.replace(/\s+/g, " ").trim();
const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;
const shiftMonth = (month: string, by: number) => {
  const date = new Date(`${month}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 10);
};
const lastDay = (month: string) =>
  new Date(Date.parse(`${shiftMonth(month, 1)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const errorText = (error: unknown) =>
  error && typeof error === "object" && "message" in error ? String(error.message) : "Payroll couldn't read it.";
/** "PKR 85,000" from Payroll's four-decimal strings. */
export const pay = (value: string | null | undefined, currency?: string | null) =>
  value === null || value === undefined ? "—" : `${currency ? `${currency} ` : ""}${money(value)}`;
const yesNo = async () => [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];
const payrollAmount = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,4})?$/, "Enter a non-negative amount with up to four decimal places.");
const split = (label: string) => {
  const [code = label, ...rest] = label.split(" · ");
  return { code, name: rest.join(" · ") || code };
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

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

/** A payroll month: "November 2026", "this month", "next month", "last month". */
function monthField(
  key: string,
  label: string,
  prompt: string,
  options: { required?: boolean; skipped?: string; sends?: string } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.skipped ? { skipped: options.skipped } : {}),
    ...(options.sends ? { sends: options.sends } : {}),
    async choices() {
      return [
        { label: "This month", value: "this month" },
        { label: "Next month", value: "next month" },
        { label: "Last month", value: "last month" },
      ];
    },
    async parse(text, action) {
      const today = await companyToday(action);
      const month = /^next month$/i.test(text.trim()) ? shiftMonth(firstOfMonth(today), 1) : parseMonth(text, today);
      return month
        ? { value: month, display: monthText(month) }
        : { error: 'Name the month, such as "November 2026", "this month" or "next month".' };
    },
  };
}

// ——— Payroll's options and records ———

async function optionsOn(action: ActionContext, search = "", onDate?: string): Promise<HrPayrollOptions> {
  return hr(action).getPayrollOptions(
    action.context,
    hrPayrollOptionsQuerySchema.parse({
      company_id: action.company,
      search: search.slice(0, 120),
      on_date: onDate ?? (await companyToday(action)),
    }),
  );
}

type Section = "components" | "structures" | "adjustments" | "loans";
async function itemsOf(action: ActionContext, section: Section, search = "", month?: string) {
  const at = month ?? firstOfMonth(await companyToday(action));
  const items: HrPayrollItem[] = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const page = await hr(action).getPayrollWorkspace(
      action.context,
      hrPayrollWorkspaceQuerySchema.parse({
        company_id: action.company,
        section,
        month: at,
        search: search.slice(0, 120),
        limit: 50,
        offset,
      }),
    );
    items.push(...page.items);
    if (items.length >= page.total || !page.items.length) break;
  }
  return items;
}

/** Who Payroll pays: employees with an approved placement on the day (the hire chain's employees). */
const employeeField = (dateKey?: string) =>
  recordField(
    "employee",
    "Employee",
    "Which employee? Type their number or name.",
    async (action, search, scope) =>
      (await optionsOn(action, search, dateKey ? scope.values[dateKey]?.value : undefined)).employees.map(
        (entry): RecordChoice => ({ value: entry.id, ...split(named(entry.label)), label: named(entry.label) }),
      ),
    { noun: "employee", sends: "employee_id" },
  );

type Component = HrPayrollOptions["components"][number];
const componentField = (key: string, prompt: string, keep: (component: Component) => boolean = () => true) =>
  recordField(
    key,
    "Pay component",
    prompt,
    async (action, search) =>
      (await optionsOn(action)).components
        .filter(keep)
        .filter((component) => !search || component.label.toLowerCase().includes(search.toLowerCase()))
        .map((component): RecordChoice => ({
          value: component.id,
          ...split(component.label),
          label: component.label,
          meta: { kind: component.kind, method: component.method },
        })),
    { noun: "pay component", sends: "component_id" },
  );

const currencyField = (prompt: string): ActionField => ({
  ...choiceField(
    "currency",
    "Currency",
    prompt,
    async (action) =>
      [...new Set((await optionsOn(action)).structures.map((structure) => structure.currency_code))]
        .filter((code): code is string => Boolean(code))
        .map((code) => ({ label: code, value: code })),
    true,
    async (_action, text) =>
      /^[a-z]{3}$/i.test(text.trim()) ? [{ label: text.trim().toUpperCase(), value: text.trim().toUpperCase() }] : [],
  ),
  sends: "currency_code",
});

/** Each payroll record the assistant keeps, by the workspace section it lives in. */
const kinds = {
  component: {
    section: "components",
    record: "hr-pay-component",
    noun: "pay component",
    code: /^PAY-\d{3,10}$/i,
    permission: "setup",
    example: "PAY-001",
  },
  structure: {
    section: "structures",
    record: "hr-salary-structure",
    noun: "salary structure",
    code: /^SAL-\d{3,10}$/i,
    permission: "salary",
    example: "SAL-001",
  },
  adjustment: {
    section: "adjustments",
    record: "hr-payroll-adjustment",
    noun: "payroll adjustment",
    code: /^ADJ-\d{3,10}$/i,
    permission: "adjustment",
    example: "ADJ-001",
  },
  loan: {
    section: "loans",
    record: "hr-loan",
    noun: "loan or advance",
    code: /^(?:LN|ADV)-\d{3,10}$/i,
    permission: "loan",
    example: "LN-001",
  },
} as const;
type Kind = (typeof kinds)[keyof typeof kinds];

const itemStates: Record<string, string> = {
  active: "is active",
  inactive: "is inactive",
  draft: "is a draft; its preparer submits it next",
  submitted: "is waiting for an independent payroll approver",
  approved: "is approved",
  rejected: "was rejected",
  cancelled: "was cancelled",
  consumed: "was paid in an approved payroll run",
  settled: "is fully recovered",
};
const itemStatus = (state: string) => capital(words(state));
/** "PAY-001 · Basic salary", "LN-001 · EMP-111 Ali Raza". */
const itemLabel = (item: HrPayrollItem) =>
  item.title && item.title !== item.reference ? `${item.reference} · ${named(item.title)}` : item.reference;
const employeeOf = (item: HrPayrollItem) =>
  item.details.employee_number
    ? `${item.details.employee_number} ${named(item.details.employee_display_name ?? "")}`.trim()
    : named(item.employee_name ?? "");

/** A record's read-back id: its section, the month it lives in (adjustments) and its id. */
const itemId = (section: Section, id: string, month?: string | null) => `${section}|${month ?? ""}|${id}`;

async function findItem(action: ActionContext, kind: Kind, identifier: string) {
  const wanted = identifier
    .trim()
    .replace(/^(?:for|of)\s+/i, "")
    .trim();
  const lower = wanted.toLowerCase();
  const today = firstOfMonth(await companyToday(action));
  // Adjustments are kept by month: look a year back and a few months ahead.
  const months =
    kind.section === "adjustments" ? [0, -1, 1, -2, 2, -3, 3, ...Array.from({ length: 9 }, (_, i) => -4 - i)] : [0];
  for (const by of months) {
    const found = await itemsOf(action, kind.section, wanted, shiftMonth(today, by));
    const exact = found.filter(
      (item) =>
        item.reference.toLowerCase() === lower ||
        named(item.title).toLowerCase() === lower ||
        (item.details.employee_number ?? "").toLowerCase() === lower,
    );
    // Named by an employee: their only open one.
    const open = exact.filter((item) => ["draft", "submitted", "rejected"].includes(item.status));
    const pick = exact.length === 1 ? exact[0] : open.length === 1 ? open[0] : undefined;
    if (pick) return pick;
    if (exact.length > 1) return undefined;
  }
  return undefined;
}

function itemTarget(kind: Kind, item: HrPayrollItem): ActionTarget {
  const facts = [{ field: capital(kind.noun), value: itemLabel(item) }];
  if (item.employee_id) facts.push({ field: "Employee", value: employeeOf(item) });
  if (kind.section === "components") {
    facts.push({ field: "Kind", value: capital(item.details.kind ?? "—") });
    facts.push({ field: "Calculated as", value: item.details.method === "formula" ? "Formula" : "Fixed amount" });
  }
  if (kind.section === "adjustments" && item.effective_from)
    facts.push({ field: "Payroll month", value: monthText(item.effective_from) });
  if (item.amount)
    facts.push({
      field: kind.section === "loans" ? "Principal" : "Amount",
      value: pay(item.amount, item.currency_code),
    });
  if (kind.section === "loans") {
    if (item.details.instalment_count)
      facts.push({
        field: "Recovery",
        value: `${plural(Number(item.details.instalment_count), "instalment")}${item.effective_from ? ` from ${monthText(item.effective_from)}` : ""}`,
      });
    if (item.details.outstanding && Number(item.details.outstanding) > 0)
      facts.push({ field: "Outstanding", value: pay(item.details.outstanding, item.currency_code) });
  }
  facts.push({ field: "Status", value: itemStatus(item.status) });
  return {
    id: item.id,
    code: item.reference,
    name: item.title,
    version: item.version,
    state: item.status,
    record: item,
    values: {},
    facts,
  };
}

async function itemReadBack(kind: Kind, action: ActionContext, key: string): Promise<ReadBack | undefined> {
  const [, month, id] = key.split("|");
  const item = (await tolerant(() => itemsOf(action, kind.section, id!, month || undefined)))?.find(
    (entry) => entry.id === id,
  );
  if (!item) return undefined;
  const me = action.context.actor.userId;
  const who = item.employee_id ? employeeOf(item) : "";
  return {
    name: who ? `for ${who}` : named(item.title),
    evidence: {
      source: kind.record,
      record_id: item.id,
      label: item.reference,
      detail: [
        who || named(item.title),
        item.amount ? pay(item.amount, item.currency_code) : "",
        kind.section === "adjustments" && item.effective_from ? monthText(item.effective_from) : "",
        itemStatus(item.status),
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500),
    },
    facts: {
      state: item.status,
      name: named(item.title),
      mine: String(item.created_by === me),
      may_decide: String(item.created_by !== me && item.submitted_by !== me),
    },
    ...(item.status === "submitted" && (item.created_by === me || item.submitted_by === me)
      ? { note: `It is waiting for an independent payroll approver with hr.payroll.${kind.permission}.approve.` }
      : {}),
  };
}

const outcomes = {
  activate: "active",
  deactivate: "inactive",
  submit: "submitted",
  approve: "approved",
  reject: "rejected",
  cancel: "cancelled",
} as const;
type ItemAct = keyof typeof outcomes;

function itemStep(
  kind: Kind,
  act: ItemAct,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    reason?: { prompt: string; required: boolean };
    offer?: ActionDefinition["offer"];
    manual?: boolean;
    notice?: string;
    ready?: (action: ActionContext, item: HrPayrollItem) => Promise<string | undefined>;
  },
): ActionDefinition {
  const deciding = act === "approve" || act === "reject";
  const permission = `hr.payroll.${kind.permission}.${deciding ? "approve" : "manage"}`;
  return step(
    {
      record: kind.record,
      noun: kind.noun,
      example: kind.example,
      load: async (action, identifier) => {
        const item = await findItem(action, kind, identifier);
        return item ? itemTarget(kind, item) : undefined;
      },
      missing: (identifier) =>
        `I couldn't find exactly one ${kind.noun} "${identifier.trim()}". Name it by its code, such as ${kind.example}.`,
      readBack: (action, id) => itemReadBack(kind, action, id),
      stateLabel: (state) => itemStates[state],
    },
    {
      id: `${kind.record}.${act}`,
      label: options.label,
      done: options.done,
      verbs: options.verbs,
      from: options.from,
      permissions: [`hr.payroll.${kind.permission}.read`, permission],
      fields: options.reason ? [decisionReason(options.reason.prompt, options.reason.required)] : [],
      ...(options.offer ? { offer: options.offer } : {}),
      ...(options.manual ? { manual: true } : {}),
      ...(options.notice ? { notice: options.notice } : {}),
      async ready(action, target) {
        const item = target.record as HrPayrollItem;
        const me = action.context.actor.userId;
        if (!item.workflow_managed) return `${item.reference} is a legacy payroll record: it is read-only.`;
        if ((act === "submit" || act === "cancel") && item.created_by !== me)
          return `Only the person who drafted ${item.reference} can ${act} it.`;
        if (deciding && (item.created_by === me || item.submitted_by === me))
          return `You drafted or submitted ${item.reference}, so Payroll needs an independent approver: someone else holding ${permission}.`;
        return options.ready?.(action, item);
      },
      refused: () =>
        deciding
          ? `Payroll needs an independent approver: someone who didn't draft or submit it, isn't the employee, and holds ${permission}.`
          : undefined,
      async execute(action, values, key, target) {
        const item = target!.record as HrPayrollItem;
        await hr(action).actOnPayrollRecord(
          action.context,
          item.id,
          hrPayrollRecordActionSchema.parse({
            company_id: action.company,
            section: kind.section,
            expected_version: item.version,
            source_hash: item.source_hash,
            action: act,
            reason: valueOf(values, "reason") ?? "",
          }),
          key,
          corr(),
        );
        return { id: itemId(kind.section, item.id, kind.section === "adjustments" ? item.effective_from : null) };
      },
      expect: () => ({ state: outcomes[act] }),
    },
  );
}

/** Steps shared by adjustments and loans: draft → submitted → approved or rejected; cancelled by its preparer. */
function workflowSteps(kind: Kind, approveAgain: boolean, cancel: boolean): ActionDefinition[] {
  return [
    itemStep(kind, "submit", {
      label: "Submit for approval",
      done: "Submitted",
      verbs: ["submit", "send"],
      from: ["draft"],
      offer: (facts) => facts.mine === "true",
      notice: "Once submitted, someone other than you approves it before payroll uses it.",
    }),
    itemStep(kind, "approve", {
      label: "Approve",
      done: "Approved",
      verbs: ["approve"],
      from: approveAgain ? ["submitted", "rejected"] : ["submitted"],
      offer: (facts) => facts.may_decide === "true",
      reason: { prompt: "Any note with the approval? Skip if none.", required: false },
      notice:
        kind.section === "loans"
          ? "Approval sets its instalment schedule. An independent officer then links the posted bank payment that disburses it before payroll recovers it."
          : "Once approved, the month's payroll run includes it when it is calculated.",
    }),
    itemStep(kind, "reject", {
      label: "Reject",
      done: "Rejected",
      verbs: ["reject", "decline"],
      from: ["submitted"],
      offer: (facts) => facts.may_decide === "true",
      reason: { prompt: "Why is it rejected?", required: true },
    }),
    ...(cancel
      ? [
          itemStep(kind, "cancel", {
            label: "Cancel",
            done: "Cancelled",
            verbs: ["cancel", "withdraw", "delete", "remove"],
            from: ["draft", "submitted"],
            manual: true,
            reason: { prompt: "Why is it cancelled? Skip if you'd rather not say.", required: false },
          }),
        ]
      : []),
  ];
}

/** Configuration (components, structures): active once created; deactivated rather than removed. */
function statusSteps(
  kind: Kind,
  deactivateReady?: (action: ActionContext, item: HrPayrollItem) => Promise<string | undefined>,
) {
  return [
    itemStep(kind, "deactivate", {
      label: "Deactivate",
      done: "Deactivated",
      verbs: ["deactivate", "remove", "delete", "retire", "disable"],
      from: ["active"],
      manual: true,
      reason: { prompt: "Why is it deactivated? Skip to use Payroll's standard text.", required: false },
      notice: "It stays on record (payroll history keeps it); it just can't be used for new pay.",
      ...(deactivateReady ? { ready: deactivateReady } : {}),
    }),
    itemStep(kind, "activate", {
      label: "Reactivate",
      done: "Reactivated",
      verbs: ["reactivate", "activate", "restore", "enable"],
      from: ["inactive"],
      offer: () => true,
      reason: { prompt: "Any note? Skip to use Payroll's standard text.", required: false },
    }),
  ];
}

// ——— Pay components ———

const nextPosition = (components: readonly HrPayrollItem[]) =>
  Math.min(1000, Math.max(0, ...components.map((item) => Number(item.details.position ?? 0))) + 1);
const kindChoices = async () => [
  { label: "Earning", value: "earning" },
  { label: "Deduction", value: "deduction" },
];

const componentCreate: ActionDefinition = {
  id: "hr-pay-component.create",
  mode: "create",
  record: "hr-pay-component",
  noun: "pay component",
  label: "New pay component",
  permissions: ["hr.payroll.setup.read", "hr.payroll.setup.manage"],
  private: true,
  available: (sources) => Boolean(sources.people),
  fields: [
    textField("name", "Name", "What is the pay component called?", z.string().trim().min(1).max(160), {
      required: true,
    }),
    choiceField("component_kind", "Kind", "Is it an earning or a deduction?", kindChoices),
    {
      ...choiceField(
        "method",
        "Calculated as",
        "Is it a fixed amount or a formula? Skip for a fixed amount.",
        async () => [
          { label: "Fixed amount", value: "fixed" },
          { label: "Formula", value: "formula" },
        ],
        false,
      ),
      skipped: "Fixed amount",
    },
    {
      key: "position",
      label: "Calculation order",
      prompt: "In what order is it calculated (1 to 1000)? Skip to put it after the existing components.",
      required: false,
      skipped: "After the existing components",
      async parse(text) {
        const value = Number(text.trim());
        return Number.isInteger(value) && value >= 1 && value <= 1000
          ? { value: String(value), display: String(value) }
          : { error: "Give a whole number from 1 to 1000." };
      },
    },
    {
      key: "formula",
      label: "Formula",
      prompt:
        "What is the formula? It may use PAID_DAYS, UNPAID_DAYS, CALENDAR_DAYS, numbers, + - * / and min, max or round, and the codes of components calculated earlier.",
      required: true,
      applies: (scope) => scope.values.method?.value === "formula",
      async parse(text, action, scope) {
        const formula = text.trim();
        if (!formula || formula.length > 500) return { error: "Give a formula of up to 500 characters." };
        const components = (await itemsOf(action, "components")).filter((item) => item.status === "active");
        const position = Number(scope.values.position?.value ?? nextPosition(components));
        const earlier = components
          .filter((item) => Number(item.details.position ?? 0) < position)
          .map((item) => item.reference);
        try {
          validatePayrollFormula(formula, new Set(["PAID_DAYS", "UNPAID_DAYS", "CALENDAR_DAYS", ...earlier]));
        } catch (error) {
          return {
            error: `${errorText(error)} Codes calculated before it: ${earlier.length ? earlier.slice(0, 10).join(", ") : "none yet"}.`,
          };
        }
        return { value: formula, display: formula };
      },
    },
    recordField(
      "account",
      "Posting account",
      "Which account does it post to? An earning posts to an expense account; a deduction to a liability account.",
      async (action, search, scope) => {
        const type = scope.values.component_kind?.value === "deduction" ? "liability" : "expense";
        return (await optionsOn(action)).accounts
          .filter((account) => account.type === type)
          .filter((account) => !search || account.label.toLowerCase().includes(search.toLowerCase()))
          .map((account): RecordChoice => ({ value: account.id, ...split(account.label), label: account.label }));
      },
      { noun: "account", sends: "account_id" },
    ),
    { ...choiceField("taxable", "Taxable", "Is it taxable? Skip for no.", yesNo, false), skipped: "No" },
    {
      ...choiceField("prorated", "Prorated", "Is it prorated by paid days? Skip for no.", yesNo, false),
      skipped: "No",
    },
    decisionReason("Any note? Skip to use Payroll's standard text.", false),
  ],
  form: {
    schema: createHrPayrollRecordSchema,
    variant: "component",
    set: {
      company_id: "The company in use.",
      kind: "component",
      code: "AUTO: Payroll reserves the next PAY code.",
    },
  },
  notice: "Payroll saves it active with the next PAY code; salary structures can use it at once.",
  async execute(action, values, key) {
    const method = valueOf(values, "method") ?? "fixed";
    const position = valueOf(values, "position") ?? String(nextPosition(await itemsOf(action, "components")));
    const saved = await hr(action).createPayrollRecord(
      action.context,
      createHrPayrollRecordSchema.parse({
        kind: "component",
        company_id: action.company,
        code: "AUTO",
        name: valueOf(values, "name"),
        component_kind: valueOf(values, "component_kind"),
        method,
        formula: method === "formula" ? valueOf(values, "formula") : null,
        taxable: valueOf(values, "taxable") === "yes",
        prorated: valueOf(values, "prorated") === "yes",
        account_id: valueOf(values, "account"),
        position: Number(position),
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: itemId("components", saved.id) };
  },
  readBack: (action, id) => itemReadBack(kinds.component, action, id),
  expect: (values) => ({ state: "active", name: valueOf(values, "name") ?? "" }),
};

const componentSteps = statusSteps(kinds.component, async (action, item) => {
  const using = (await itemsOf(action, "structures")).filter(
    (structure) =>
      structure.status === "active" &&
      structure.lines.some((line) => line.label === item.title || line.description === item.reference),
  );
  return using.length
    ? `Active salary structure${using.length === 1 ? "" : "s"} ${using
        .slice(0, 5)
        .map((structure) => structure.reference)
        .join(
          ", ",
        )} still use${using.length === 1 ? "s" : ""} ${item.reference}: deactivate ${using.length === 1 ? "it" : "them"} first.`
    : undefined;
});

// ——— Salary structures ———

const structureCreate: ActionDefinition = {
  id: "hr-salary-structure.create",
  mode: "create",
  record: "hr-salary-structure",
  noun: "salary structure",
  label: "New salary structure",
  permissions: ["hr.payroll.salary.read", "hr.payroll.salary.manage"],
  private: true,
  available: (sources) => Boolean(sources.people),
  async prepare(action) {
    const components = (await tolerant(() => optionsOn(action)))?.components;
    return components && !components.length
      ? help(
          'There is no active pay component yet, so a salary structure has nothing to hold. Create one first: ask "create a pay component".',
        )
      : undefined;
  },
  fields: [
    {
      ...textField(
        "name",
        "Name",
        "What is the structure called? Skip to name it by its code.",
        z.string().trim().max(160),
      ),
      skipped: "Its code",
    },
    {
      ...textField("description", "Description", "Any description? Skip if none.", z.string().trim().max(1000)),
      skipped: "None",
    },
    currencyField("In which currency does it pay (for example PKR)?"),
    {
      key: "items",
      label: "Components",
      prompt: "",
      required: true,
      async parse() {
        return { error: "" };
      },
      lines: {
        noun: "component",
        min: 1,
        max: 50,
        describe: (line) =>
          `${line.component?.display} · ${line.amount?.display ?? line.formula?.display ?? "its own formula"}`,
        fields: [
          componentField("component", "Which pay component does it include?"),
          {
            ...amountField("amount", "Amount", "What amount does it pay each month?", payrollAmount, {
              applies: (scope: FieldScope) => scope.line?.values.component?.meta?.method === "fixed",
            }),
          },
          {
            ...textField(
              "formula",
              "Formula",
              "A formula for it here? Skip to use the component's own formula.",
              z.string().trim().min(1).max(500),
              { applies: (scope) => scope.line?.values.component?.meta?.method === "formula" },
            ),
            skipped: "Its own formula",
          },
        ],
      },
    },
    decisionReason("Any note? Skip to use Payroll's standard text.", false),
  ],
  form: {
    schema: createHrPayrollRecordSchema,
    variant: "structure",
    set: {
      company_id: "The company in use.",
      kind: "structure",
      code: "AUTO: Payroll reserves the next SAL code.",
    },
  },
  problem(values) {
    const chosen = linesOf(values, "items").map((line) => valueOf(line, "component"));
    return new Set(chosen).size !== chosen.length ? "Each component can appear only once." : undefined;
  },
  notice: "Payroll saves it active with the next SAL code; salaries can be assigned on it at once.",
  async execute(action, values, key) {
    const saved = await hr(action).createPayrollRecord(
      action.context,
      createHrPayrollRecordSchema.parse({
        kind: "structure",
        company_id: action.company,
        code: "AUTO",
        name: valueOf(values, "name") ?? "",
        description: valueOf(values, "description") ?? "",
        currency_code: valueOf(values, "currency"),
        items: linesOf(values, "items").map((line) => {
          const fixed = line.component?.meta?.method === "fixed";
          return {
            component_id: valueOf(line, "component"),
            amount: fixed ? (valueOf(line, "amount") ?? null) : null,
            formula: fixed ? null : (valueOf(line, "formula") ?? null),
          };
        }),
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: itemId("structures", saved.id) };
  },
  readBack: (action, id) => itemReadBack(kinds.structure, action, id),
  expect: () => ({ state: "active" }),
};

// ——— Payroll adjustments (one-off inputs) ———

const adjustmentCreate: ActionDefinition = {
  id: "hr-payroll-adjustment.create",
  mode: "create",
  record: "hr-payroll-adjustment",
  noun: "payroll adjustment",
  label: "New payroll adjustment",
  permissions: ["hr.payroll.adjustment.read", "hr.payroll.adjustment.manage"],
  private: true,
  available: (sources) => Boolean(sources.people),
  fields: [
    employeeField(),
    componentField("component", "Which pay component is it (a bonus or allowance earning, or a deduction)?"),
    monthField("month", "Payroll month", "For which payroll month? Skip for this month.", {
      required: false,
      skipped: "This month",
      sends: "effective_month",
    }),
    { ...amountField("amount", "Amount", "What amount?", payrollAmount), sends: "amount" },
    decisionReason("What is it for? Skip to use Payroll's standard text.", false),
  ],
  form: {
    schema: createHrPayrollRecordSchema,
    variant: "adjustment",
    set: { company_id: "The company in use.", kind: "adjustment" },
  },
  problem: (values) =>
    /[1-9]/.test(valueOf(values, "amount") ?? "") ? undefined : "The amount must be more than zero.",
  notice:
    "It is saved as a draft with the next ADJ code: submitted next, and approved by someone else before that month's run includes it.",
  async execute(action, values, key) {
    const month = valueOf(values, "month") ?? firstOfMonth(await companyToday(action));
    const saved = await hr(action).createPayrollRecord(
      action.context,
      createHrPayrollRecordSchema.parse({
        kind: "adjustment",
        company_id: action.company,
        employee_id: valueOf(values, "employee"),
        component_id: valueOf(values, "component"),
        effective_month: month,
        amount: valueOf(values, "amount"),
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: itemId("adjustments", saved.id, month) };
  },
  readBack: (action, id) => itemReadBack(kinds.adjustment, action, id),
  expect: () => ({ state: "draft" }),
};

// ——— Loans and salary advances ———

const loanCreate: ActionDefinition = {
  id: "hr-loan.create",
  mode: "create",
  record: "hr-loan",
  noun: "loan or advance",
  label: "New loan or salary advance",
  permissions: ["hr.payroll.loan.read", "hr.payroll.loan.manage"],
  private: true,
  available: (sources) => Boolean(sources.people),
  async prepare(action) {
    const components = (await tolerant(() => optionsOn(action)))?.components;
    return components && !components.some((component) => component.kind === "deduction" && component.method === "fixed")
      ? help(
          'Payroll recovers a loan through an active fixed deduction component, and there is none yet. Create one first: ask "create a pay component" (a fixed deduction).',
        )
      : undefined;
  },
  fields: [
    {
      ...choiceField(
        "loan_kind",
        "Kind",
        "Is it a loan or a salary advance? Skip for a loan.",
        async () => [
          { label: "Loan", value: "loan" },
          { label: "Salary advance", value: "advance" },
        ],
        false,
      ),
      skipped: "Loan",
    },
    employeeField(),
    componentField(
      "component",
      "Which deduction recovers it from pay?",
      (component) => component.kind === "deduction" && component.method === "fixed",
    ),
    currencyField("In which currency is it paid (for example PKR)?"),
    { ...amountField("principal", "Principal", "How much is lent?", payrollAmount), sends: "principal" },
    {
      key: "instalments",
      label: "Instalments",
      prompt: "Over how many monthly instalments is it recovered? Skip for one.",
      required: false,
      skipped: "1",
      sends: "instalment_count",
      async parse(text) {
        const value = Number(text.trim().replace(/\s*(?:instalments?|installments?|months?)$/i, ""));
        return Number.isInteger(value) && value >= 1 && value <= 600
          ? { value: String(value), display: String(value) }
          : { error: "Give a whole number of instalments from 1 to 600." };
      },
    },
    monthField("start_month", "First recovery", "From which payroll month is it recovered? Skip for this month.", {
      required: false,
      skipped: "This month",
    }),
    decisionReason("What is it for? Skip to use Payroll's standard text.", false),
  ],
  form: {
    schema: createHrPayrollRecordSchema,
    variant: "loan",
    set: {
      company_id: "The company in use.",
      kind: "loan",
      reference: "AUTO: Payroll reserves the next LN or ADV code.",
    },
  },
  problem: (values) =>
    /[1-9]/.test(valueOf(values, "principal") ?? "") ? undefined : "The principal must be more than zero.",
  async preview(action, values) {
    const principal = valueOf(values, "principal");
    if (!principal) return {};
    const count = Number(valueOf(values, "instalments") ?? 1);
    const start = valueOf(values, "start_month") ?? firstOfMonth(await companyToday(action));
    let amounts: string[];
    try {
      amounts = loanSchedule(principal, count, 2);
    } catch (error) {
      return { problem: errorText(error) };
    }
    const currency = valueOf(values, "currency");
    const first = amounts[0]!;
    const last = amounts.at(-1)!;
    return {
      rows: [
        {
          field: "Recovery",
          value: `${plural(count, "instalment")} of ${pay(first, currency)}${last !== first ? ` (the last ${pay(last, currency)})` : ""}, ${monthText(start)}${count > 1 ? ` to ${monthText(shiftMonth(start, count - 1))}` : ""}`,
        },
      ],
    };
  },
  notice:
    "It is saved as a draft with the next LN or ADV code: submitted next, approved by someone else, then disbursed through a posted bank payment before payroll recovers it.",
  async execute(action, values, key) {
    const start = valueOf(values, "start_month") ?? firstOfMonth(await companyToday(action));
    const saved = await hr(action).createPayrollRecord(
      action.context,
      createHrPayrollRecordSchema.parse({
        kind: "loan",
        company_id: action.company,
        loan_kind: valueOf(values, "loan_kind") ?? "loan",
        employee_id: valueOf(values, "employee"),
        component_id: valueOf(values, "component"),
        reference: "AUTO",
        currency_code: valueOf(values, "currency"),
        start_month: start,
        principal: valueOf(values, "principal"),
        instalment_count: Number(valueOf(values, "instalments") ?? 1),
        reason: valueOf(values, "reason") ?? "",
      }),
      key,
      corr(),
    );
    return { id: itemId("loans", saved.id) };
  },
  readBack: (action, id) => itemReadBack(kinds.loan, action, id),
  expect: () => ({ state: "draft" }),
};

// ——— The month's run ———

interface MonthRecord<T> {
  month: string;
  workspace: T;
}
const monthOf = <T>(target: ActionTarget) => target.record as MonthRecord<T>;
const monthGiven = (target: ActionTarget): FieldValues => {
  const { month } = monthOf<unknown>(target);
  return { _month: { value: month, display: monthText(month) } };
};
const missingMonth = (identifier: string) =>
  `I couldn't tell which month "${identifier.trim()}" is. Name it like "November 2026" or "last month".`;
async function monthNamed(action: ActionContext, identifier: string) {
  return parseMonth(
    identifier.replace(/^(?:payroll|the payroll|salar(?:y|ies)|run)\s+/i, ""),
    await companyToday(action),
  );
}

async function runWorkspace(action: ActionContext, month: string) {
  return hr(action).getPayrollRunWorkspace(
    action.context,
    hrPayrollRunQuerySchema.parse({ company_id: action.company, month, limit: 1 }),
  );
}
const runStates: Record<string, string> = {
  none: "isn't open yet",
  open: "is open; it is calculated next",
  calculated: "is calculated; its maker submits it for review next",
  under_review: "is waiting for an independent payroll approver",
  approved: "is approved; its payroll journal is prepared next",
  posted: "is posted to the ledger; salaries are paid and payslips released next",
  paid: "is paid",
  closed: "is closed",
};
function runTarget(month: string, workspace: HrPayrollRunWorkspace): ActionTarget {
  const period = workspace.period;
  return {
    id: month,
    code: monthText(month),
    name: "payroll",
    version: period?.version ?? 0,
    state: period?.state ?? "none",
    record: { month, workspace } satisfies MonthRecord<HrPayrollRunWorkspace>,
    values: {},
    facts: [
      { field: "Payroll month", value: monthText(month) },
      { field: "State", value: period ? capital(words(period.state)) : "Not open yet" },
      ...(period?.run_number ? [{ field: "Run", value: `Run ${period.run_number}` }] : []),
      ...(workspace.totals
        ? [
            { field: "Employees", value: String(workspace.total) },
            { field: "Gross pay", value: pay(workspace.totals.gross, workspace.totals.currency_code) },
            { field: "Net pay", value: pay(workspace.totals.net, workspace.totals.currency_code) },
          ]
        : []),
    ],
  };
}
async function runReadBack(action: ActionContext, month: string): Promise<ReadBack | undefined> {
  const workspace = await tolerant(() => runWorkspace(action, month));
  if (!workspace) return undefined;
  const period = workspace.period;
  return {
    name: `payroll for ${monthText(month)}`,
    evidence: {
      source: "hr-payroll-run",
      record_id: period?.id ?? month,
      label: monthText(month),
      detail: period
        ? `${capital(words(period.state))}${period.run_number ? ` · run ${period.run_number}` : ""}${workspace.totals ? ` · ${workspace.total} employees · net ${pay(workspace.totals.net, workspace.totals.currency_code)}` : ""}`
        : "Not open",
    },
    facts: { state: period?.state ?? "none", allowed: workspace.allowed_actions.join(",") },
    ...(workspace.blocked.length && period?.state !== "approved"
      ? { note: `Payroll reports: ${workspace.blocked.slice(0, 3).join(" ")}` }
      : {}),
  };
}
const run = {
  record: "hr-payroll-run",
  noun: "payroll run",
  example: "November 2026",
  unnamed: (verb: string) => `Tell me which month's payroll, for example "${verb} payroll for November 2026".`,
  async load(action: ActionContext, identifier: string) {
    const month = await monthNamed(action, identifier);
    return month ? runTarget(month, await runWorkspace(action, month)) : undefined;
  },
  missing: missingMonth,
  readBack: runReadBack,
  stateLabel: (state: string) => runStates[state],
};
const runAllowed = (target: ActionTarget, act: string) =>
  monthOf<HrPayrollRunWorkspace>(target).workspace.allowed_actions.includes(act);
const blockedText = (blocked: readonly string[]) => blocked.slice(0, 3).join(" ");
const offeredWhen = (act: string) => (facts: Record<string, string>) => (facts.allowed ?? "").split(",").includes(act);

async function runAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "open" | "calculate" | "submit" | "return" | "approve",
  values: FieldValues,
) {
  const { month, workspace } = monthOf<HrPayrollRunWorkspace>(target);
  const policy = valueOf(values, "policy") ?? valueOf(values, "_policy");
  await hr(action).actOnPayrollRun(
    action.context,
    hrPayrollRunActionSchema.parse({
      company_id: action.company,
      month,
      action: act,
      reason: valueOf(values, "reason") ?? "",
      expected_version: workspace.period?.version ?? 0,
      source_hash: workspace.source_hash,
      ...(act === "open" && policy ? { policy_id: policy } : {}),
    }),
    key,
    corr(),
  );
  return { id: month };
}
const reviewer =
  "an independent payroll approver: someone who didn't open, calculate or submit the run, isn't paid in it, and holds hr.payroll.period.approve";

const runSteps: ActionDefinition[] = [
  step(run, {
    id: "hr-payroll-run.open",
    label: "Open payroll",
    done: "Opened",
    verbs: ["open", "start"],
    from: ["none"],
    permissions: ["hr.payroll.period.read", "hr.payroll.period.manage"],
    given: (target) => {
      const { workspace } = monthOf<HrPayrollRunWorkspace>(target);
      return {
        ...monthGiven(target),
        ...(workspace.policies.length === 1
          ? { _policy: { value: workspace.policies[0]!.id, display: workspace.policies[0]!.currency_code } }
          : {}),
      };
    },
    fields: [
      {
        ...choiceField("policy", "Payroll policy", "Which payroll policy does the run use?", async (action, scope) =>
          (await runWorkspace(action, scope.values._month!.value)).policies.map((policy) => ({
            label: `${policy.currency_code} · ${words(policy.rounding_mode)} rounding`,
            value: policy.id,
          })),
        ),
        applies: (scope: FieldScope) => !scope.values._policy,
      },
      decisionReason("Any note? Skip if none.", false),
    ],
    offer: offeredWhen("open"),
    ready: async (_action, target) => {
      if (runAllowed(target, "open")) return undefined;
      const { month, workspace } = monthOf<HrPayrollRunWorkspace>(target);
      if (!workspace.policies.length)
        return "There is no payroll policy yet (its currency, rounding and net pay account). Set one up in HR › Payroll › Payroll runs, then open the month.";
      if (workspace.attendance?.state !== "locked" || !workspace.attendance.input_count)
        return `Attendance for ${monthText(month)} must be locked first: payroll is calculated from it. Ask "lock attendance for ${monthText(month)}".`;
      return "Opening payroll needs hr.payroll.period.manage permission.";
    },
    notice:
      "Opening the month takes its locked attendance as payroll's input. The run is calculated next, then submitted and approved by someone else.",
    execute: (action, values, key, target) => runAct(action, target!, key, "open", values),
    expect: () => ({ state: "open" }),
  }),
  step(run, {
    id: "hr-payroll-run.calculate",
    label: "Calculate payroll",
    done: "Calculated",
    verbs: ["calculate", "recalculate", "run", "process"],
    from: ["open", "calculated"],
    permissions: [
      "hr.payroll.period.read",
      "hr.payroll.recalculate",
      "hr.payroll.result.read",
      "hr.payroll.salary.read",
      "hr.attendance.payroll_input.read",
    ],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("calculate"),
    ready: async (_action, target) =>
      runAllowed(target, "calculate") ? undefined : "Calculating payroll needs hr.payroll.recalculate permission.",
    notice:
      "Payroll works out every employee's pay from approved salaries, the locked attendance, approved overtime, adjustments and loan recoveries. Calculating again replaces the previous results.",
    execute: (action, values, key, target) => runAct(action, target!, key, "calculate", values),
    expect: () => ({ state: "calculated" }),
  }),
  step(run, {
    id: "hr-payroll-run.submit",
    label: "Submit for review",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["calculated"],
    permissions: ["hr.payroll.period.read", "hr.payroll.period.manage", "hr.payroll.result.read"],
    fields: [decisionReason("Any note for the reviewer? Skip if none.", false)],
    offer: offeredWhen("submit"),
    ready: async (action, target) => {
      if (runAllowed(target, "submit")) return undefined;
      const period = monthOf<HrPayrollRunWorkspace>(target).workspace.period;
      const me = action.context.actor.userId;
      if (period && ![period.created_by, period.calculated_by].includes(me))
        return "Only the person who opened or calculated the run can submit it.";
      return "Payroll can't submit it yet: an employee's jurisdiction setup changed since it was calculated, so calculate it again first.";
    },
    notice: `Once submitted, ${reviewer} approves it or returns it.`,
    execute: (action, values, key, target) => runAct(action, target!, key, "submit", values),
    expect: () => ({ state: "under_review" }),
  }),
  step(run, {
    id: "hr-payroll-run.return",
    label: "Return for recalculation",
    done: "Returned",
    verbs: ["return", "send back", "reject"],
    from: ["under_review"],
    permissions: ["hr.payroll.period.read", "hr.payroll.period.approve", "hr.payroll.result.read"],
    fields: [decisionReason("Why is it returned?", true)],
    offer: offeredWhen("return"),
    ready: async (_action, target) =>
      runAllowed(target, "return") ? undefined : `You took part in this run, so it needs ${reviewer}.`,
    notice: "The run goes back to open: it is calculated and submitted again.",
    execute: (action, values, key, target) => runAct(action, target!, key, "return", values),
    expect: () => ({ state: "open" }),
  }),
  step(run, {
    id: "hr-payroll-run.approve",
    label: "Approve payroll",
    done: "Approved",
    verbs: ["approve", "finalise", "finalize"],
    from: ["under_review"],
    permissions: ["hr.payroll.period.read", "hr.payroll.period.approve", "hr.payroll.result.read"],
    fields: [decisionReason("Any note with the approval? Skip if none.", false)],
    offer: offeredWhen("approve"),
    ready: async (_action, target) => {
      if (runAllowed(target, "approve")) return undefined;
      const { workspace } = monthOf<HrPayrollRunWorkspace>(target);
      if (workspace.review_access === "forbidden" || !workspace.allowed_actions.includes("return"))
        return `You took part in this run, so it needs ${reviewer}.`;
      return `Payroll can't approve it yet: ${blockedText(workspace.blocked)}`;
    },
    notice:
      "Approval is final for the month: approved adjustments and due loan instalments are consumed, and the payroll journal is prepared next.",
    execute: (action, values, key, target) => runAct(action, target!, key, "approve", values),
    expect: () => ({ state: "approved" }),
  }),
];

// ——— The month's accrual journal ———

async function journalWorkspace(action: ActionContext, month: string, postingDate?: string) {
  return hr(action).getPayrollJournalWorkspace(
    action.context,
    hrPayrollJournalQuerySchema.parse({
      company_id: action.company,
      month,
      ...(postingDate ? { posting_date: postingDate } : {}),
    }),
  );
}
const journalStates: Record<string, string> = {
  none: "isn't prepared yet",
  prepared: "is prepared; an independent Finance reviewer accepts it next",
  accepted: "is accepted; a separate Finance officer posts it next",
  rejected: "was rejected; it can be prepared again",
  posted: "is posted to the ledger",
};
function journalTarget(month: string, workspace: HrPayrollJournalWorkspace): ActionTarget {
  const proposal = workspace.proposal;
  return {
    id: month,
    code: monthText(month),
    name: "payroll journal",
    version: proposal?.version ?? 0,
    state: proposal?.state ?? "none",
    record: { month, workspace } satisfies MonthRecord<HrPayrollJournalWorkspace>,
    values: {},
    facts: [
      { field: "Payroll journal", value: monthText(month) },
      { field: "State", value: proposal ? capital(words(proposal.state)) : "Not prepared" },
      { field: "Posting date", value: readableDate(workspace.posting_date) },
      ...(workspace.totals.employee_count
        ? [
            { field: "Employees", value: String(workspace.totals.employee_count) },
            { field: "Debits and credits", value: pay(workspace.totals.debit, workspace.currency_code) },
          ]
        : []),
    ],
  };
}
async function journalReadBack(action: ActionContext, month: string): Promise<ReadBack | undefined> {
  const workspace = await tolerant(() => journalWorkspace(action, month));
  if (!workspace) return undefined;
  const proposal = workspace.proposal;
  return {
    name: `the payroll journal for ${monthText(month)}`,
    evidence: {
      source: "hr-payroll-journal",
      record_id: proposal?.id ?? month,
      label: monthText(month),
      detail: `${proposal ? capital(words(proposal.state)) : "Not prepared"} · ${readableDate(workspace.posting_date)}${proposal?.external_entry_number ? ` · ${proposal.external_entry_number}` : ""}`,
    },
    facts: { state: proposal?.state ?? "none", allowed: workspace.allowed_actions.join(",") },
  };
}
const journal = {
  record: "hr-payroll-journal",
  noun: "payroll journal",
  example: "November 2026",
  unnamed: (verb: string) =>
    `Tell me which month's payroll journal, for example "${verb} the payroll journal for November 2026".`,
  async load(action: ActionContext, identifier: string) {
    const month = await monthNamed(action, identifier.replace(/^journal\s+/i, ""));
    return month ? journalTarget(month, await journalWorkspace(action, month)) : undefined;
  },
  missing: missingMonth,
  readBack: journalReadBack,
  stateLabel: (state: string) => journalStates[state],
};
const journalReadyFor =
  (act: "prepare" | "accept" | "reject" | "post") => async (_action: ActionContext, target: ActionTarget) => {
    const { workspace } = monthOf<HrPayrollJournalWorkspace>(target);
    if (workspace.allowed_actions.includes(act)) return undefined;
    if (act === "prepare" && workspace.period?.state !== "approved")
      return "The payroll run for the month must be approved before its journal is prepared.";
    if (workspace.blocked.length && act !== "reject") {
      const text = blockedText(workspace.blocked);
      return `Payroll can't ${act} the journal yet: ${text}${/cost[- ]cent|dimension/i.test(text) ? " Map the cost centres on HR › Payroll › Payroll journal and prepare it there." : ""}`;
    }
    return act === "prepare"
      ? "Preparing the payroll journal needs finance.journal.create permission."
      : act === "post"
        ? "A separate Finance officer posts it: someone who didn't open, calculate, submit, approve or accept it, isn't paid in it, and holds finance.journal.post."
        : `An independent reviewer ${act}s it: someone who didn't take part in the run or prepare the journal, isn't paid in it, and holds workflow.approval.${act === "accept" ? "approve" : "reject"}.`;
  };
async function journalAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "prepare" | "accept" | "reject" | "post",
  values: FieldValues,
) {
  const { month } = monthOf<HrPayrollJournalWorkspace>(target);
  // Read it again for the date chosen: its evidence (and hash) depend on the posting date.
  const workspace = await journalWorkspace(action, month, valueOf(values, "posting_date") ?? undefined);
  if (!workspace.allowed_actions.includes(act))
    throw new Error(blockedText(workspace.blocked) || "The payroll journal changed. Ask again to review it.");
  const reason = valueOf(values, "reason");
  await hr(action).actOnPayrollJournal(
    action.context,
    hrPayrollJournalActionSchema.parse({
      company_id: action.company,
      month,
      posting_date: workspace.posting_date,
      action: act,
      expected_version: workspace.proposal?.version ?? 0,
      source_hash: workspace.source_hash,
      ...(reason ? { reason } : {}),
    }),
    key,
    corr(),
  );
  return { id: month };
}
const journalPermissions = ["hr.payroll.report.read", "hr.payroll.result.read", "finance.journal.read"];

const journalSteps: ActionDefinition[] = [
  step(journal, {
    id: "hr-payroll-journal.prepare",
    label: "Prepare the payroll journal",
    done: "Prepared",
    verbs: ["prepare", "create", "make"],
    from: ["none", "rejected"],
    permissions: [...journalPermissions, "finance.journal.create"],
    given: monthGiven,
    fields: [
      {
        key: "posting_date",
        label: "Posting date",
        prompt: "On what date is it posted? It must fall in the month and not after today. Skip for Payroll's date.",
        required: false,
        skipped: "The month's end (or today, if earlier)",
        input: "date",
        async choices() {
          return [{ label: "Today", value: "today" }];
        },
        async parse(text, action, scope) {
          const today = await companyToday(action);
          const month = scope.values._month!.value;
          const day = parseDate(text, today);
          if (!day) return { error: "Enter a date such as 30 Nov 2026." };
          if (day.slice(0, 7) !== month.slice(0, 7) || day > today)
            return {
              error: `Choose a date in ${monthText(month)}, no later than today (${readableDate(lastDay(month) < today ? lastDay(month) : today)} at the latest).`,
            };
          return { value: day, display: readableDate(day) };
        },
      },
      decisionReason("Any note? Skip if none.", false),
    ],
    offer: offeredWhen("prepare"),
    ready: journalReadyFor("prepare"),
    notice:
      "Payroll prepares the accrual journal from the approved results: an independent Finance reviewer accepts it, then a separate officer posts it.",
    execute: (action, values, key, target) => journalAct(action, target!, key, "prepare", values),
    expect: () => ({ state: "prepared" }),
  }),
  step(journal, {
    id: "hr-payroll-journal.accept",
    label: "Accept the payroll journal",
    done: "Accepted",
    verbs: ["accept", "approve"],
    from: ["prepared"],
    permissions: [...journalPermissions, "workflow.approval.approve"],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("accept"),
    ready: journalReadyFor("accept"),
    execute: (action, values, key, target) => journalAct(action, target!, key, "accept", values),
    expect: () => ({ state: "accepted" }),
  }),
  step(journal, {
    id: "hr-payroll-journal.reject",
    label: "Reject the payroll journal",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["prepared", "accepted"],
    permissions: [...journalPermissions, "workflow.approval.reject"],
    fields: [decisionReason("Why is it rejected?", true)],
    offer: offeredWhen("reject"),
    ready: journalReadyFor("reject"),
    notice: "A rejected journal can be prepared again for review.",
    execute: (action, values, key, target) => journalAct(action, target!, key, "reject", values),
    expect: () => ({ state: "rejected" }),
  }),
  step(journal, {
    id: "hr-payroll-journal.post",
    label: "Post the payroll journal",
    done: "Posted",
    verbs: ["post"],
    from: ["accepted"],
    permissions: [...journalPermissions, "finance.journal.post"],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("post"),
    ready: journalReadyFor("post"),
    notice:
      "Posting writes the payroll accrual to the general ledger for its posting date. It can't be undone from the chat.",
    execute: (action, values, key, target) => journalAct(action, target!, key, "post", values),
    expect: () => ({ state: "posted" }),
  }),
];

// ——— The month's salary payment batch ———

async function paymentWorkspace(action: ActionContext, month: string) {
  return hr(action).getPayrollPaymentWorkspace(
    action.context,
    hrPayrollPaymentQuerySchema.parse({ company_id: action.company, month }),
  );
}
const paymentStates: Record<string, string> = {
  none: "isn't prepared yet",
  draft: "is prepared; an independent officer approves it next",
  released: "is approved; each salary transfer is confirmed against its posted bank payment",
  cancelled: "was rejected; it can be prepared again",
  paid: "is fully paid",
  closed: "is closed",
};
function paymentTarget(month: string, workspace: HrPayrollPaymentWorkspace): ActionTarget {
  const batch = workspace.batch;
  return {
    id: month,
    code: monthText(month),
    name: "salary payments",
    version: batch?.version ?? 0,
    state: batch?.state ?? "none",
    record: { month, workspace } satisfies MonthRecord<HrPayrollPaymentWorkspace>,
    values: {},
    facts: [
      { field: "Salary payments", value: `${monthText(month)}${batch ? ` · ${batch.reference}` : ""}` },
      { field: "State", value: batch ? capital(words(batch.state)) : "Not prepared" },
      ...(workspace.totals.employee_count
        ? [
            { field: "Employees", value: String(workspace.totals.employee_count) },
            { field: "Net pay", value: pay(workspace.totals.net, workspace.currency_code) },
            { field: "Still to confirm", value: pay(workspace.totals.outstanding, workspace.currency_code) },
          ]
        : []),
    ],
  };
}
async function paymentReadBack(action: ActionContext, month: string): Promise<ReadBack | undefined> {
  const workspace = await tolerant(() => paymentWorkspace(action, month));
  if (!workspace) return undefined;
  const batch = workspace.batch;
  return {
    name: `the salary payments for ${monthText(month)}`,
    evidence: {
      source: "hr-payroll-payment",
      record_id: batch?.id ?? month,
      label: batch?.reference ?? monthText(month),
      detail: `${monthText(month)} · ${batch ? capital(words(batch.state)) : "Not prepared"} · confirmed ${pay(workspace.totals.confirmed, workspace.currency_code)} of ${pay(workspace.totals.net, workspace.currency_code)}`,
    },
    facts: {
      state: batch?.state ?? "none",
      allowed: workspace.allowed_actions.join(","),
      outstanding: workspace.totals.outstanding,
    },
  };
}
const payment = {
  record: "hr-payroll-payment",
  noun: "salary payment batch",
  example: "November 2026",
  unnamed: (verb: string) =>
    `Tell me which month's salary payments, for example "${verb === "confirm" ? "confirm the salary payment of EMP-001" : `${verb} salary payments`} for November 2026".`,
  async load(action: ActionContext, identifier: string) {
    const month = await monthNamed(action, identifier.replace(/^(?:payments?|batch)\s+/i, ""));
    return month ? paymentTarget(month, await paymentWorkspace(action, month)) : undefined;
  },
  missing: missingMonth,
  readBack: paymentReadBack,
  stateLabel: (state: string) => paymentStates[state],
};
const independentPayment =
  "an independent officer: someone who didn't take part in the run or prepare the batch, isn't paid in it";
async function paymentAct(
  action: ActionContext,
  target: ActionTarget,
  key: string,
  act: "prepare" | "approve" | "reject",
  values: FieldValues,
) {
  const { month, workspace } = monthOf<HrPayrollPaymentWorkspace>(target);
  const reason = valueOf(values, "reason");
  await hr(action).actOnPayrollPayment(
    action.context,
    hrPayrollPaymentActionSchema.parse({
      company_id: action.company,
      month,
      action: act,
      expected_version: workspace.batch?.version ?? 0,
      source_hash: workspace.source_hash,
      ...(reason ? { reason } : {}),
    }),
    key,
    corr(),
  );
  return { id: month };
}
type SalaryPayment = HrPayrollPaymentWorkspace["payments"][number];
const paymentLabel = (entry: SalaryPayment) =>
  `${entry.employee_number} · ${named(entry.employee_name)} · ${money(entry.amount)}`;

const paymentSteps: ActionDefinition[] = [
  step(payment, {
    id: "hr-payroll-payment.prepare",
    label: "Prepare salary payments",
    done: "Prepared",
    verbs: ["prepare", "create", "make"],
    from: ["none", "cancelled"],
    permissions: [
      "hr.payroll.payment.read",
      "hr.payroll.result.read",
      "banking.payment.read",
      "hr.payroll.payment.manage",
    ],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("prepare"),
    ready: async (_action, target) => {
      const { workspace } = monthOf<HrPayrollPaymentWorkspace>(target);
      if (workspace.allowed_actions.includes("prepare")) return undefined;
      return workspace.blocked.length
        ? `Payroll can't prepare the salary payments yet: ${blockedText(workspace.blocked)}`
        : "Preparing salary payments needs hr.payroll.payment.manage permission.";
    },
    notice:
      "Payroll prepares one salary payment per employee from the posted accrual. An independent officer approves the batch; each transfer is then made in Banking and confirmed here.",
    execute: (action, values, key, target) => paymentAct(action, target!, key, "prepare", values),
    expect: () => ({ state: "draft" }),
  }),
  step(payment, {
    id: "hr-payroll-payment.approve",
    label: "Approve salary payments",
    done: "Approved",
    verbs: ["approve", "release"],
    from: ["draft"],
    permissions: [
      "hr.payroll.payment.read",
      "hr.payroll.result.read",
      "banking.payment.read",
      "workflow.approval.approve",
    ],
    fields: [decisionReason("Any note? Skip if none.", false)],
    offer: offeredWhen("approve"),
    ready: async (_action, target) => {
      const { workspace } = monthOf<HrPayrollPaymentWorkspace>(target);
      if (workspace.allowed_actions.includes("approve")) return undefined;
      return workspace.blocked.length
        ? `Payroll can't approve the batch yet: ${blockedText(workspace.blocked)}`
        : `It needs ${independentPayment}, and holds workflow.approval.approve.`;
    },
    notice:
      "Once approved, each salary transfer is paid in Banking and then confirmed here against its posted payment.",
    execute: (action, values, key, target) => paymentAct(action, target!, key, "approve", values),
    expect: () => ({ state: "released" }),
  }),
  step(payment, {
    id: "hr-payroll-payment.reject",
    label: "Reject salary payments",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["draft"],
    permissions: [
      "hr.payroll.payment.read",
      "hr.payroll.result.read",
      "banking.payment.read",
      "workflow.approval.reject",
    ],
    fields: [decisionReason("Why is it rejected?", true)],
    offer: offeredWhen("reject"),
    ready: async (_action, target) =>
      monthOf<HrPayrollPaymentWorkspace>(target).workspace.allowed_actions.includes("reject")
        ? undefined
        : `It needs ${independentPayment}, and holds workflow.approval.reject.`,
    notice: "The batch is cancelled; it can be prepared again.",
    execute: (action, values, key, target) => paymentAct(action, target!, key, "reject", values),
    expect: () => ({ state: "cancelled" }),
  }),
  step(payment, {
    id: "hr-payroll-payment.confirm",
    label: "Confirm a salary payment",
    done: "Confirmed",
    verbs: ["confirm"],
    from: ["released"],
    permissions: [
      "hr.payroll.payment.read",
      "hr.payroll.result.read",
      "banking.payment.read",
      "hr.payroll.payment.confirm",
    ],
    given: monthGiven,
    fields: [
      recordField(
        "payment",
        "Employee",
        "Whose salary payment is it? Type their number or name.",
        async (action, search, scope) =>
          (await paymentWorkspace(action, scope.values._month!.value)).payments
            .filter((entry) => entry.can_confirm && entry.state === "pending")
            .filter(
              (entry) =>
                !search ||
                [entry.employee_number, named(entry.employee_name)].some((value) =>
                  value.toLowerCase().includes(search.toLowerCase()),
                ),
            )
            .map((entry): RecordChoice => ({
              value: entry.id,
              code: entry.employee_number,
              name: named(entry.employee_name),
              label: paymentLabel(entry),
              meta: { employee: entry.employee_id, amount: entry.amount },
            })),
        { noun: "salary payment waiting for confirmation", sends: "payment_id" },
      ),
      recordField(
        "bank_line",
        "Bank payment",
        "Which posted bank payment paid it?",
        async (action, search, scope) => {
          const chosen = scope.values.payment?.meta ?? {};
          return (await paymentWorkspace(action, scope.values._month!.value)).bank_lines
            .filter((line) => line.employee_id === chosen.employee && line.amount === chosen.amount)
            .filter((line) => !search || line.reference.toLowerCase().includes(search.toLowerCase()))
            .map((line): RecordChoice => ({
              value: line.id,
              code: line.reference,
              name: `${readableDate(line.posting_date)} · ${line.currency_code} ${money(line.amount)}`,
              label: `${line.reference} · ${readableDate(line.posting_date)} · ${line.currency_code} ${money(line.amount)}`,
            }));
        },
        { noun: "posted bank payment for that salary", sends: "bank_payment_line_id" },
      ),
      textField(
        "bank_reference",
        "Bank reference",
        "What is the bank's reference for the transfer?",
        z.string().trim().min(1).max(120),
        {
          required: true,
        },
      ),
      {
        ...dateField("confirmed_on", "Confirmed on", "On what date did the bank confirm it? Skip for today.", {
          required: false,
          notFuture: true,
        }),
        skipped: "Today",
      },
    ],
    ready: async (_action, target) => {
      const { workspace } = monthOf<HrPayrollPaymentWorkspace>(target);
      const waiting = workspace.payments.filter((entry) => entry.state === "pending");
      if (!waiting.length) return "Every salary payment in the batch is already confirmed.";
      if (!waiting.some((entry) => entry.can_confirm))
        return workspace.blocked.length
          ? `Payroll can't confirm payments yet: ${blockedText(workspace.blocked)}`
          : `It needs ${independentPayment}, and holds hr.payroll.payment.confirm.`;
      return undefined;
    },
    notice:
      "Confirming links the employee's salary to the posted bank payment that paid it; the batch is paid once every salary is confirmed.",
    async execute(action, values, key, target) {
      const { month, workspace } = monthOf<HrPayrollPaymentWorkspace>(target!);
      const fresh = await paymentWorkspace(action, month);
      await hr(action).actOnPayrollPayment(
        action.context,
        hrPayrollPaymentActionSchema.parse({
          company_id: action.company,
          month,
          action: "confirm",
          expected_version: fresh.batch?.version ?? workspace.batch?.version ?? 0,
          source_hash: fresh.source_hash,
          payment_id: valueOf(values, "payment"),
          bank_payment_line_id: valueOf(values, "bank_line"),
          bank_reference: valueOf(values, "bank_reference"),
          confirmed_on: valueOf(values, "confirmed_on") ?? (await companyToday(action)),
        }),
        key,
        corr(),
      );
      return { id: month };
    },
  }),
];

// ——— Payslip release ———

async function payslipWorkspace(action: ActionContext, month: string, search = "", offset = 0) {
  return hr(action).getPayslipWorkspace(
    action.context,
    hrPayslipQuerySchema.parse({
      company_id: action.company,
      month,
      search: search.slice(0, 120),
      state: "pending",
      limit: 50,
      offset,
    }),
  );
}
function payslipTarget(month: string, workspace: HrPayslipWorkspace): ActionTarget {
  const period = workspace.period;
  return {
    id: month,
    code: monthText(month),
    name: "payslips",
    version: 1,
    // Payslips are released from a posted month; "released" once none is left to release.
    state: !period
      ? "none"
      : workspace.counts.pending
        ? ["posted", "paid", "closed"].includes(period.state)
          ? "posted"
          : period.state
        : "released",
    record: { month, workspace } satisfies MonthRecord<HrPayslipWorkspace>,
    values: {},
    facts: [
      { field: "Payslips", value: monthText(month) },
      { field: "Released", value: `${workspace.counts.released} of ${workspace.counts.results}` },
      { field: "Waiting", value: String(workspace.counts.pending) },
    ],
  };
}
async function payslipReadBack(action: ActionContext, month: string): Promise<ReadBack | undefined> {
  const workspace = await tolerant(() => payslipWorkspace(action, month));
  if (!workspace) return undefined;
  return {
    name: `payslips for ${monthText(month)}`,
    evidence: {
      source: "hr-payslip",
      record_id: workspace.period?.id ?? month,
      label: monthText(month),
      detail: `${workspace.counts.released} of ${workspace.counts.results} released`,
    },
    facts: { state: workspace.counts.pending ? "posted" : "released", pending: String(workspace.counts.pending) },
  };
}
const payslips = {
  record: "hr-payslip",
  noun: "payslips",
  example: "November 2026",
  unnamed: (verb: string) => `Tell me which month's payslips, for example "${verb} payslips for November 2026".`,
  async load(action: ActionContext, identifier: string) {
    const month = await monthNamed(action, identifier.replace(/^payslips?\s+/i, ""));
    return month ? payslipTarget(month, await payslipWorkspace(action, month)) : undefined;
  },
  missing: missingMonth,
  readBack: payslipReadBack,
  stateLabel: (state: string) =>
    ({
      none: "has no payroll run yet",
      released: "has every payslip released",
      posted: "is posted; its payslips can be released",
    })[state] ??
    (runStates[state] ? `${runStates[state]}; payslips are released once its journal is posted` : undefined),
};

const payslipSteps: ActionDefinition[] = [
  step(payslips, {
    id: "hr-payslip.release",
    label: "Release payslips",
    done: "Released",
    verbs: ["release", "publish"],
    from: ["posted"],
    permissions: ["hr.payroll.payslip.read", "hr.payroll.result.read", "hr.payroll.payslip.release"],
    given: monthGiven,
    fields: [
      recordField(
        "employee",
        "Whose payslip",
        "Whose payslip? Skip to release every payslip waiting.",
        async (action, search, scope) =>
          (await payslipWorkspace(action, scope.values._month!.value, search)).items
            .filter((item) => item.can_release)
            .map((item): RecordChoice => ({
              value: item.result_id,
              code: item.employee_number,
              name: named(item.employee_name),
              label: `${item.employee_number} · ${named(item.employee_name)}`,
            })),
        { noun: "payslip waiting for release", required: false, skipped: "Every payslip waiting" },
      ),
      decisionReason("Any note? Skip if none.", false),
    ],
    ready: async (_action, target) => {
      const { workspace } = monthOf<HrPayslipWorkspace>(target);
      if (workspace.can_release) return undefined;
      return workspace.blocked.length
        ? `Payroll can't release payslips yet: ${blockedText(workspace.blocked)}`
        : "Payslips are released by an independent officer: someone who didn't open, calculate or submit the run, isn't paid in it, and holds hr.payroll.payslip.release.";
    },
    notice: "Released payslips are published to the employees as frozen documents; a release can't be withdrawn.",
    async execute(action, values, key, target) {
      const { month } = monthOf<HrPayslipWorkspace>(target!);
      const one = valueOf(values, "employee");
      // HR releases at most 50 at a time; each batch is read fresh (its hash changes after a release).
      for (let batch = 0; batch < 20; batch += 1) {
        const workspace = await payslipWorkspace(action, month);
        const ids = workspace.items
          .filter((item) => item.can_release && (!one || item.result_id === one))
          .map((item) => item.result_id);
        if (!ids.length) break;
        await hr(action).releasePayslips(
          action.context,
          hrPayslipReleaseSchema.parse({
            company_id: action.company,
            month,
            result_ids: ids.slice(0, 50),
            source_hash: workspace.source_hash,
            ...(valueOf(values, "reason") ? { reason: valueOf(values, "reason") } : {}),
          }),
          batch ? `${key}-${batch}` : key,
          corr(),
        );
        if (one) break;
      }
      return { id: month };
    },
    expect: (values) => (valueOf(values, "employee") ? {} : { pending: "0" }),
  }),
];

export const payrollActions: readonly ActionDefinition[] = [
  componentCreate,
  ...componentSteps,
  structureCreate,
  ...statusSteps(kinds.structure),
  adjustmentCreate,
  ...workflowSteps(kinds.adjustment, false, false),
  loanCreate,
  ...workflowSteps(kinds.loan, true, true),
  ...runSteps,
  ...journalSteps,
  ...paymentSteps,
  ...payslipSteps,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const end = String.raw`[.!?]?$`;
const definitionOf = (id: string) => payrollActions.find((entry) => entry.id === id);
const started = (id: string, request: ActionRequest) => {
  const definition = definitionOf(id);
  return definition ? { definition, request } : undefined;
};
const newWord = String.raw`(?:create|add|set up|make|define|new|record|enter|raise|request|give|grant|issue)`;
/** "Create a pay component called Housing", "add an earning called Bonus", "new deduction called EOBI". */
const componentCreateText = new RegExp(
  String.raw`${lead}${newWord} (?:a |an |the )?(?:new )?(?:(earning|deduction)|pay(?:roll)? component|salary component)(?: component)?(?: (?:called|named) (.+?))?${end}`,
  "i",
);
const structureCreateText = new RegExp(
  String.raw`${lead}${newWord} (?:a |an |the )?(?:new )?(?:salary|pay) structure(?: (?:called|named) (.+?))?${end}`,
  "i",
);
/** "Add a payroll adjustment for EMP-111", "add a bonus of 5,000 for Ali Raza", "record a payroll deduction for EMP-111". */
const adjustmentCreateText = new RegExp(
  String.raw`${lead}${newWord} (?:a |an |the )?(?:new |one[- ]off )?(?:payroll (?:adjustment|input|deduction|bonus)|pay adjustment|salary adjustment|bonus|arrears?)(?: of ([\d,.]+))?(?: (?:for|to) (?:employee )?(.+?))?(?: of ([\d,.]+))?(?: (?:in|for) ((?:this|next|last) month|[a-z]+ \d{4}))?${end}`,
  "i",
);
/** "Give a loan to EMP-111", "request a salary advance of 20,000 for Ali Raza". */
const loanCreateText = new RegExp(
  String.raw`${lead}${newWord} (?:a |an |the )?(?:new )?(?:employee |staff )?(loan|salary advance|advance(?: salary)?|advance against salary)(?: of ([\d,.]+))?(?: (?:for|to) (?:employee )?(.+?))?(?: of ([\d,.]+))?${end}`,
  "i",
);
const monthWords = String.raw`(?:this|next|last|previous|the current|current) month|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?: \d{4})?|\d{4}-\d{2}|\d{1,2}/\d{4}`;
/** "Open payroll for November 2026", "approve the payroll run for last month", "post the payroll journal for November". */
const monthStepText = new RegExp(
  String.raw`${lead}(open|start|calculate|recalculate|run|process|submit|send|return|send back|approve|finali[sz]e|reject|decline|prepare|create|make|accept|post|release|publish) (?:the )?(?:(payroll journal|payroll accrual|journal for payroll|salary payments?(?: batch)?|payroll payments?(?: batch)?|payment batch|payslips?|payroll(?: run)?|salar(?:y|ies)(?: run)?)) ?(?:(?:for|of) )?(?:the month of )?(${monthWords})?(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
/** "Confirm the salary payment of EMP-111 for November 2026". */
const confirmText = new RegExp(
  String.raw`${lead}confirm (?:the )?(?:salary|payroll) payment (?:(?:of|for) (?:employee )?(.+?) )?(?:for|of) (${monthWords})${end}`,
  "i",
);
/** "Release the payslip of EMP-111 for November 2026". */
const onePayslipText = new RegExp(
  String.raw`${lead}(?:release|publish) (?:the )?(?:payslip (?:of|for) (?:employee )?(.+?)|(.+?)(?:'s|’s) payslip) (?:for|of) (${monthWords})${end}`,
  "i",
);
const code = String.raw`(?:PAY|SAL|ADJ|LN|ADV)-\d{3,10}`;
const recordStepText = new RegExp(
  String.raw`${lead}(submit|send|approve|reject|decline|cancel|withdraw|delete|remove|deactivate|retire|disable|reactivate|activate|restore|enable) (?:the )?(?:(pay(?:roll)? component|salary structure|payroll adjustment|payroll input|adjustment|loan|salary advance|advance) )?(${code}|.+?)(?:[,.]? (?:because|as|reason:?|since) (.+?))?${end}`,
  "i",
);
const kindByCode = (identifier: string) =>
  /^PAY-/i.test(identifier)
    ? "hr-pay-component"
    : /^SAL-/i.test(identifier)
      ? "hr-salary-structure"
      : /^ADJ-/i.test(identifier)
        ? "hr-payroll-adjustment"
        : /^(?:LN|ADV)-/i.test(identifier)
          ? "hr-loan"
          : undefined;
const kindByNoun = (noun: string) =>
  /component/i.test(noun)
    ? "hr-pay-component"
    : /structure/i.test(noun)
      ? "hr-salary-structure"
      : /adjustment|input/i.test(noun)
        ? "hr-payroll-adjustment"
        : /loan|advance/i.test(noun)
          ? "hr-loan"
          : undefined;
const verbIds: readonly [RegExp, string][] = [
  [/^(?:submit|send)$/i, "submit"],
  [/^approve$/i, "approve"],
  [/^(?:reject|decline)$/i, "reject"],
  [/^(?:cancel|withdraw)$/i, "cancel"],
  [/^(?:delete|remove|deactivate|retire|disable)$/i, "deactivate"],
  [/^(?:reactivate|activate|restore|enable)$/i, "activate"],
];
const amountOf = (text?: string) => text?.replace(/,/g, "");
const monthIds: readonly [RegExp, string, RegExp][] = [
  // [what is named, the record, the verbs it takes]
  [/journal|accrual/i, "hr-payroll-journal", /^(?:prepare|create|make|accept|approve|reject|decline|post)$/i],
  [/payments?|batch/i, "hr-payroll-payment", /^(?:prepare|create|make|approve|release|reject|decline)$/i],
  [/payslips?/i, "hr-payslip", /^(?:release|publish)$/i],
  // "Post payroll for November": its accrual journal is what is posted.
  [/payroll|salar/i, "hr-payroll-journal", /^post$/i],
  [
    /payroll|salar/i,
    "hr-payroll-run",
    /^(?:open|start|calculate|recalculate|run|process|submit|send|return|send back|reject|approve|finali[sz]e)$/i,
  ],
];
const monthStep = (record: string, verb: string) => {
  const lower = verb.toLowerCase();
  if (record === "hr-payroll-run")
    return /^(?:open|start)$/.test(lower)
      ? "open"
      : /^(?:calculate|recalculate|run|process)$/.test(lower)
        ? "calculate"
        : /^(?:submit|send)$/.test(lower)
          ? "submit"
          : /^(?:return|send back|reject)$/.test(lower)
            ? "return"
            : "approve";
  if (record === "hr-payroll-journal")
    return /^(?:prepare|create|make)$/.test(lower)
      ? "prepare"
      : /^(?:accept|approve)$/.test(lower)
        ? "accept"
        : /^(?:reject|decline)$/.test(lower)
          ? "reject"
          : "post";
  if (record === "hr-payroll-payment")
    return /^(?:prepare|create|make)$/.test(lower)
      ? "prepare"
      : /^(?:approve|release)$/.test(lower)
        ? "approve"
        : "reject";
  return "release";
};

/**
 * "Create a pay component called Housing", "create a salary structure", "add a bonus of 5,000
 * for EMP-111", "give a loan of 50,000 to EMP-111", "approve ADJ-001", "deactivate PAY-003",
 * "open payroll for November 2026", "approve the payroll run for last month", "post the payroll
 * journal for November 2026", "prepare salary payments for November 2026", "confirm the salary
 * payment of EMP-111 for November 2026", "release payslips for November 2026". Undefined otherwise.
 */
export function matchPayrollRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  let match = structureCreateText.exec(text);
  if (match) return started("hr-salary-structure.create", { fields: match[1] ? { name: match[1] } : {} });
  match = componentCreateText.exec(text);
  if (match)
    return started("hr-pay-component.create", {
      fields: {
        ...(match[1] ? { component_kind: match[1].toLowerCase() } : {}),
        ...(match[2] ? { name: match[2] } : {}),
      },
    });
  match = loanCreateText.exec(text);
  if (match) {
    const amount = amountOf(match[2] ?? match[4]);
    return started("hr-loan.create", {
      fields: {
        loan_kind: /advance/i.test(match[1]!) ? "advance" : "loan",
        ...(match[3] ? { employee: match[3] } : {}),
        ...(amount ? { principal: amount } : {}),
      },
    });
  }
  match = adjustmentCreateText.exec(text);
  if (match) {
    const amount = amountOf(match[1] ?? match[3]);
    return started("hr-payroll-adjustment.create", {
      fields: {
        ...(match[2] ? { employee: match[2] } : {}),
        ...(amount ? { amount } : {}),
        ...(match[4] ? { month: match[4] } : {}),
      },
    });
  }
  match = confirmText.exec(text);
  if (match)
    return started("hr-payroll-payment.confirm", {
      identifier: match[2]!,
      ...(match[1] ? { fields: { payment: match[1] } } : {}),
    });
  match = onePayslipText.exec(text);
  if (match)
    return started("hr-payslip.release", { identifier: match[3]!, fields: { employee: (match[1] ?? match[2])! } });
  match = monthStepText.exec(text);
  if (match) {
    const [, verb, noun, month, reason] = match;
    const found = monthIds.find(([pattern, , verbs]) => pattern.test(noun!) && verbs.test(verb!));
    if (found) {
      const definition = definitionOf(`${found[1]}.${monthStep(found[1], verb!)}`);
      if (definition)
        return {
          definition,
          request: {
            ...(month ? { identifier: month } : {}),
            ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
          },
        };
    }
  }
  match = recordStepText.exec(text);
  if (match) {
    const [, verb, noun, named_, reason] = match;
    // "approve the loan of Ali Raza": the person, without "of" or "for".
    const identifier = new RegExp(code, "i").exec(text)?.[0] ?? named_!.trim().replace(/^(?:of|for)\s+/i, "");
    const isCode = new RegExp(`^${code}$`, "i").test(identifier);
    // A bare "adjustment" is payroll's only by its code: a bank reconciliation has adjustments too (ADJ-1A2B3C4D).
    const record =
      (isCode ? kindByCode(identifier) : undefined) ??
      (noun && (isCode || !/^adjustment$/i.test(noun)) ? kindByNoun(noun) : undefined);
    if (!record) return undefined;
    let id = verbIds.find(([pattern]) => pattern.test(verb!))?.[1];
    // A draft adjustment, loan or advance is cancelled; a component or structure is deactivated.
    if (id === "deactivate" && (record === "hr-payroll-adjustment" || record === "hr-loan")) id = "cancel";
    if (id === "cancel" && (record === "hr-pay-component" || record === "hr-salary-structure")) id = "deactivate";
    const definition = id ? definitionOf(`${record}.${id}`) : undefined;
    if (!definition || /^(?:a|an|new)$/i.test(identifier)) return undefined;
    return {
      definition,
      request: {
        identifier: isCode ? identifier.toUpperCase() : identifier,
        ...(reason && definition.fields.some((field) => field.key === "reason") ? { fields: { reason } } : {}),
      },
    };
  }
  return undefined;
}
