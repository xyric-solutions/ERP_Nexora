import { randomUUID } from "node:crypto";
import { createHrEmployeeDraftRequestSchema, hrOrganizationUnitDirectoryQuerySchema } from "@nexora/contracts";
import { hiringNeeds } from "./hr-hire.js";
import {
  amountField,
  dateField,
  money,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Employee drafts (assistant plan, Phase 7, wave C; Phase H, U7). Names and contact details
 * are personal data: this definition is private, so nothing the user says about the employee
 * is ever sent to Gemini; every answer is checked by Nexora alone. Once saved, the hire steps
 * that follow (submit, approval, placement, hire request, salary: see hr-hire.ts) are offered.
 */
type Unit = { id: string; parent_id: string | null; type: string; code: string; name: string; status: string };

async function units(action: ActionContext): Promise<Unit[]> {
  try {
    return (
      await action.sources.people!.listOrganizationUnits(
        action.context,
        hrOrganizationUnitDirectoryQuerySchema.parse({ company_id: action.company }),
      )
    ).items as Unit[];
  } catch {
    // Reading the organisation needs its own HR permission; without it, placement is left for later.
    return [];
  }
}

const asChoice = (unit: Unit): RecordChoice => ({
  value: unit.id,
  code: unit.code,
  name: unit.name,
  label: `${unit.code} · ${unit.name}`,
});
const matching = (search: string) => (unit: Unit) =>
  !search || `${unit.code} ${unit.name}`.toLowerCase().includes(search.toLowerCase());

/** Whether a unit sits under another, at any depth. */
function within(all: readonly Unit[], unit: Unit, ancestor: string) {
  const parents = new Map(all.map((entry) => [entry.id, entry.parent_id]));
  for (let parent = unit.parent_id, depth = 0; parent && depth < 50; parent = parents.get(parent) ?? null, depth++)
    if (parent === ancestor) return true;
  return false;
}

const shape = createHrEmployeeDraftRequestSchema.shape;

/** The salary proposed for them, when the user may see and set pay: kept with the draft, never paid from. */
const salaryAmount = amountField(
  "proposed_salary",
  "Proposed monthly salary",
  "What monthly salary is proposed? Skip to set it later.",
  shape.proposed_salary.unwrap().shape.amount,
  { required: false },
);
const proposedSalaryField: ActionField = {
  ...salaryAmount,
  sends: "proposed_salary.amount",
  async parse(text, action, scope) {
    const can = (permission: string) => action.context.actor.permissions.includes(permission);
    if (!can("hr.payroll.salary.manage") || !can("hr.payroll.salary.read"))
      return { error: "Recording a salary needs Payroll salary access, which you don't have: skip it." };
    const currency = /\b(PKR|USD|EUR|GBP|AED|SAR|CNY|QAR)\b/i.exec(text)?.[1]?.toUpperCase();
    const bare = text
      .replace(/\b(?:PKR|USD|EUR|GBP|AED|SAR|CNY|QAR|rupees|rs)\b\.?/gi, "")
      .replace(/\b(?:per|a|each|every) month\b|\bmonthly\b/gi, "")
      .trim();
    const parsed = await salaryAmount.parse(bare, action, scope);
    return "error" in parsed
      ? parsed
      : {
          ...parsed,
          display: `${currency ? `${currency} ` : ""}${parsed.display}`,
          ...(currency ? { meta: { currency } } : {}),
        };
  },
};

export const employeeCreate: ActionDefinition = {
  id: "employee.create",
  mode: "create",
  record: "employee",
  noun: "employee draft",
  label: "New employee draft",
  permissions: ["hr.employee.create", "hr.employee.read"],
  private: true,
  available: (sources) => Boolean(sources.people),
  fields: [
    textField("first_name", "First name", "What is the employee's first name?", shape.first_name, { required: true }),
    textField("middle_name", "Middle name", "Do they have a middle name? Skip if none.", shape.middle_name.unwrap()),
    textField("last_name", "Last name", "And their last name?", shape.last_name, { required: true }),
    textField(
      "preferred_name",
      "Preferred name",
      "Do they go by another name at work? Skip if not.",
      shape.preferred_name.unwrap(),
    ),
    {
      ...dateField("joined_on", "Joining date", "When do they join (or when did they)?"),
      // Given in one request without a date: today, shown to be checked.
      usual: async () => "today",
    },
    textField("work_email", "Work email", "What is their work email address?", shape.work_email.unwrap(), {
      hint: "Enter a valid email address, such as ali.raza@company.example.",
    }),
    textField("phone", "Phone", "What is their phone number?", shape.phone.unwrap()),
    recordField(
      "location_id",
      "Location",
      "Which location do they work at? Skip to set it later.",
      async (action, search) =>
        (await units(action))
          .filter((unit) => unit.type === "division" && unit.status === "active")
          .filter(matching(search))
          .map(asChoice),
      { noun: "location", required: false },
    ),
    recordField(
      "project_id",
      "Project",
      "Which project under that location? Skip to set it later.",
      async (action, search, scope) => {
        const all = await units(action);
        const location = scope.values.location_id?.value;
        return all
          .filter(
            (unit) => unit.type === "branch" && unit.status === "active" && (!location || within(all, unit, location)),
          )
          .filter(matching(search))
          .map(asChoice);
      },
      { noun: "project", required: false, applies: (scope) => Boolean(scope.values.location_id) },
    ),
    proposedSalaryField,
  ],
  form: {
    schema: createHrEmployeeDraftRequestSchema,
    set: {
      company_id: "The company in use.",
      "proposed_salary.currency_code": "The currency typed with the salary, else the company's own.",
      employee_number: 'Sent as "AUTO": HR numbers the employee from its sequence, as the screen does.',
    },
  },
  caution: async (action) => {
    // Said before the first question, so nothing is missed later in the chain; the draft can still be saved.
    const needs = await hiringNeeds(action);
    return needs.length
      ? `The draft can be saved now, but before this employee can be hired HR still needs ${needs.join(", ")}.`
      : undefined;
  },
  async execute(action, values, key) {
    const optional = (field: string) => (values[field] ? { [field]: values[field]!.value } : {});
    const input = createHrEmployeeDraftRequestSchema.parse({
      company_id: action.company,
      employee_number: "AUTO",
      first_name: valueOf(values, "first_name"),
      last_name: valueOf(values, "last_name"),
      joined_on: valueOf(values, "joined_on"),
      ...optional("middle_name"),
      ...optional("preferred_name"),
      ...optional("work_email"),
      ...optional("phone"),
      ...optional("location_id"),
      ...optional("project_id"),
      ...(values.proposed_salary
        ? {
            proposed_salary: {
              amount: values.proposed_salary.value,
              ...(values.proposed_salary.meta?.currency ? { currency_code: values.proposed_salary.meta.currency } : {}),
            },
          }
        : {}),
    });
    return action.sources.people!.createEmployeeDraft(action.context, input, key, randomUUID());
  },
  async readBack(action, id): Promise<ReadBack> {
    const draft = await action.sources.people!.getEmployeeDraft(action.context, id);
    // Pay is shown only to someone who may read pay.
    const salary = action.context.actor.permissions.includes("hr.payroll.salary.read")
      ? await action.sources.people!.assistantProposedSalary?.(action.context, action.company, id)
      : undefined;
    return {
      name: `${draft.display_name} (${draft.status ?? "draft"})`,
      evidence: {
        source: "employee-draft",
        record_id: draft.id,
        label: draft.employee_number,
        detail: `Draft · ${draft.display_name} · joins ${draft.joined_on}${salary ? ` · proposed salary ${salary.currency_code} ${money(salary.amount)} a month` : ""}`,
      },
      facts: {
        first: draft.first_name,
        last: draft.last_name,
        joined: draft.joined_on,
        state: draft.status ?? "draft",
        may_decide: "false",
        salary: "not_hired",
        proposed: salary?.amount ?? "",
      },
    };
  },
  expect: (values) => ({
    first: valueOf(values, "first_name")!,
    last: valueOf(values, "last_name")!,
    joined: valueOf(values, "joined_on")!,
    ...(values.proposed_salary ? { proposed: values.proposed_salary.value } : {}),
  }),
  // Test report 2026-12-10 (issue 12): what a draft can't do yet is said before it is saved.
  notice:
    "This saves a draft profile only, not a hired employee: a proposed salary is kept with it, but nothing is paid from it. To hire them later the company also needs a job placement and a salary from an active salary structure (HR › Payroll › Salary structures).",
  nextStep:
    "Next step: submit it for approval; an HR approver other than you approves it, then the placement, the hire request and the salary follow.",
};
