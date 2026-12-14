import { randomUUID } from "node:crypto";
import {
  changeHrMasterStatusRequestSchema,
  changeHrOrganizationUnitStatusRequestSchema,
  createHrJobGradeRequestSchema,
  createHrMasterRequestSchema,
  createHrOrganizationUnitRequestSchema,
  hrMasterDirectoryQuerySchema,
  hrOrganizationUnitDirectoryQuerySchema,
  updateHrJobGradeRequestSchema,
  updateHrMasterRequestSchema,
  updateHrOrganizationUnitRequestSchema,
  type AssistantEvidence,
  type HrJobGradeDirectory,
  type HrMasterDirectory,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldValue,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import type { ActionRequest } from "./engine.js";
import { hr, tolerant, unitChoice, unitMatches, unitsOf, type Unit } from "./hr-hire.js";

/**
 * Organisation & Masters from the chat (assistant plan, Phase H, H4): HR's designations,
 * job grades, jobs, cost centres and work locations, and its organisation units — Locations
 * (divisions), Projects (branches) and departments (D13). Each can be created, changed,
 * deactivated and reactivated through HR's own repository methods, which check permission,
 * company access, the hierarchy and every usage rule. Removing one deactivates it: its code
 * and history stay, and HR never reissues the code. New codes are reserved by HR inside its
 * own transaction ("AUTO"), so two people adding at once never get the same one.
 *
 * Business units and warehouses are legacy organisation levels HR keeps for existing records
 * only; they are not created here.
 */

type MasterType = "designation" | "job_grade" | "job" | "cost_center" | "work_location";
type UnitType = "division" | "branch" | "department";
type MasterRecord = HrMasterDirectory["items"][number];
type GradeDetail = HrJobGradeDirectory["items"][number];
type GradeRecord = MasterRecord &
  Partial<Pick<GradeDetail, "grade_level" | "currency_code" | "band_minimum" | "band_midpoint" | "band_maximum">>;

interface Kind {
  /** Record kind and id prefix ("hr-designation"). */
  record: string;
  noun: string;
  plural: string;
  /** Code prefix HR allocates ("DSG"). */
  prefix: string;
  /** Where it lives in Nexora, for "see them in …". */
  page: string;
  source: AssistantEvidence["source"];
}
interface MasterKind extends Kind {
  family: "master";
  type: MasterType;
}
interface UnitKind extends Kind {
  family: "unit";
  type: UnitType;
  /** The level it sits under; a Location sits directly under the company. */
  parent: UnitType | "company";
  parentNoun: string;
}
type AnyKind = MasterKind | UnitKind;

const masterKinds: readonly MasterKind[] = [
  {
    family: "master",
    type: "designation",
    record: "hr-designation",
    noun: "designation",
    plural: "designations",
    prefix: "DSG",
    page: "HR › Organisation & Masters › Designations",
    source: "hr-designation",
  },
  {
    family: "master",
    type: "job_grade",
    record: "hr-job-grade",
    noun: "job grade",
    plural: "job grades",
    prefix: "GRD",
    page: "HR › Organisation & Masters › Job Grades",
    source: "hr-job-grade",
  },
  {
    family: "master",
    type: "job",
    record: "hr-job",
    noun: "job",
    plural: "jobs",
    prefix: "JOB",
    page: "HR › Organisation & Masters › Jobs",
    source: "hr-job",
  },
  {
    family: "master",
    type: "cost_center",
    record: "hr-cost-centre",
    noun: "cost centre",
    plural: "cost centres",
    prefix: "CC",
    page: "HR › Organisation & Masters › Cost Centres",
    source: "hr-cost-centre",
  },
  {
    family: "master",
    type: "work_location",
    record: "hr-work-location",
    noun: "work location",
    plural: "work locations",
    prefix: "LOC",
    page: "HR › Organisation & Masters › Work Locations",
    source: "hr-work-location",
  },
];
const unitKinds: readonly UnitKind[] = [
  {
    family: "unit",
    type: "division",
    record: "hr-location",
    noun: "HR location",
    plural: "HR locations",
    prefix: "LCN",
    parent: "company",
    parentNoun: "company",
    page: "HR › Organisation & Masters › Organisation Structure",
    source: "hr-organization-unit",
  },
  {
    family: "unit",
    type: "branch",
    record: "hr-project",
    noun: "HR project",
    plural: "HR projects",
    prefix: "PRJ",
    parent: "division",
    parentNoun: "HR location",
    page: "HR › Organisation & Masters › Organisation Structure",
    source: "hr-organization-unit",
  },
  {
    family: "unit",
    type: "department",
    record: "hr-department",
    noun: "department",
    plural: "departments",
    prefix: "DEPT",
    parent: "branch",
    parentNoun: "HR project",
    page: "HR › Organisation & Masters › Organisation Structure",
    source: "hr-organization-unit",
  },
];
const allKinds: readonly AnyKind[] = [...masterKinds, ...unitKinds];

const an = (noun: string) => (/^(?:[aeiou]|HR\b)/i.test(noun) ? `an ${noun}` : `a ${noun}`);
const statusName = (status: string) => (status === "active" ? "Active" : "Inactive");
const display = (value: string | null | undefined): FieldValue | null =>
  value && value.trim() ? { value, display: value } : null;

// ——— Choices HR offers ———

const option = (value: string, label: string): FieldChoice => ({ value, label });
const paymentRoutes = [
  option("payroll", "Payroll"),
  option("stipend", "Stipend"),
  option("accounts_payable", "Accounts payable"),
];
const payCycles = [
  option("monthly", "Monthly"),
  option("fortnightly", "Fortnightly"),
  option("weekly", "Weekly"),
  option("stipend", "Stipend"),
];
const workingPatterns = [
  option("on_site", "On-site"),
  option("hybrid", "Hybrid"),
  option("remote", "Remote"),
  option("client_site", "Client site"),
];
const labelOf = (choices: readonly FieldChoice[], value: string | null | undefined) =>
  choices.find((choice) => choice.value === value)?.label ?? value ?? "";

// ——— Reading HR's records ———

async function mastersOf(action: ActionContext, type: MasterType): Promise<MasterRecord[]> {
  return (
    await hr(action).listMasters(
      action.context,
      hrMasterDirectoryQuerySchema.parse({ company_id: action.company, type, active_only: false, limit: 100 }),
    )
  ).items;
}
/**
 * Every job grade, with HR's level, currency and pay band where it keeps them. Older grades
 * saved without that detail have none: they can still be deactivated, but HR can't change them.
 */
async function gradesOf(action: ActionContext): Promise<GradeRecord[]> {
  const [all, detailed] = await Promise.all([
    mastersOf(action, "job_grade"),
    tolerant(() => hr(action).listJobGrades(action.context, action.company)),
  ]);
  const details = new Map((detailed?.items ?? []).map((grade) => [grade.id, grade]));
  return all.map((grade) => {
    const detail = details.get(grade.id);
    return detail
      ? {
          ...grade,
          grade_level: detail.grade_level,
          currency_code: detail.currency_code,
          band_minimum: detail.band_minimum,
          band_midpoint: detail.band_midpoint,
          band_maximum: detail.band_maximum,
        }
      : grade;
  });
}
const noDetail = (code: string) =>
  `HR keeps no level, currency or pay band for ${code} (an older grade), so it can't be changed from the chat or HR's Job Grades screen. It can still be deactivated, or reactivated.`;
async function unitsOfType(action: ActionContext, type: UnitType, includeInactive: boolean): Promise<Unit[]> {
  return (
    await hr(action).listOrganizationUnits(
      action.context,
      hrOrganizationUnitDirectoryQuerySchema.parse({
        company_id: action.company,
        type,
        include_inactive: includeInactive,
      }),
    )
  ).items as Unit[];
}

/** The one record named by its code or exact name (either case); undefined when none or several. */
function named<T extends { code: string; name: string }>(items: readonly T[], identifier: string): T | undefined {
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const byCode = items.filter((item) => item.code.toLowerCase() === wanted);
  if (byCode.length === 1) return byCode[0];
  const byName = items.filter((item) => item.name.replace(/\s+/g, " ").toLowerCase() === wanted);
  return byName.length === 1 ? byName[0] : undefined;
}

// ——— Fields ———

const nameField = (kind: AnyKind) =>
  textField(
    "name",
    "Name",
    `What is the ${kind.noun} called?`,
    z
      .string()
      .trim()
      .min(1)
      .max(kind.family === "unit" ? 200 : 160),
    {
      required: true,
      hint: `Give a name of up to ${kind.family === "unit" ? 200 : 160} characters.`,
    },
  );
const descriptionField: ActionField = {
  ...textField("description", "Description", "Any description? Skip if none.", z.string().trim().max(1000), {
    hint: "Keep the description to 1000 characters.",
  }),
  skipped: "None",
};

/** Active departments, for the department a job belongs to. */
const departmentField = recordField(
  "department",
  "Department",
  "Which department does the job belong to? Skip if it isn't tied to one.",
  async (action, search) =>
    (await unitsOfType(action, "department", false)).filter(unitMatches(search)).map(unitChoice),
  { required: false, noun: "department", sends: "owning_org_unit_id", skipped: "None" },
);

const nominalField = recordField(
  "nominal",
  "Default nominal",
  "Which nominal should its pay post to by default? Skip to leave it unset.",
  async (action, search): Promise<RecordChoice[]> => {
    const lower = search.toLowerCase();
    return (await hr(action).listCostCentreNominals(action.context, action.company)).items
      .filter((item) => !lower || `${item.code} ${item.name}`.toLowerCase().includes(lower))
      .map((item) => ({ value: item.code, code: item.code, name: item.name, label: `${item.code} · ${item.name}` }));
  },
  { required: false, noun: "nominal", sends: "configuration_value", skipped: "Not set" },
);

const levelField: ActionField = {
  key: "grade_level",
  label: "Level",
  prompt: "What level is it (1 to 999; each grade has its own level)?",
  required: true,
  async parse(text) {
    const level = Number(text.trim());
    return Number.isInteger(level) && level >= 1 && level <= 999
      ? { value: String(level), display: String(level) }
      : { error: "Enter a whole number from 1 to 999." };
  },
  async choices(action) {
    // Older grades without a level still count, so the suggestion follows them ("Grade 5" after four).
    const grades = await gradesOf(action);
    const next = Math.min(999, Math.max(grades.length, ...grades.map((grade) => grade.grade_level ?? 0)) + 1);
    return [{ label: String(next), value: String(next) }];
  },
};
const currencyField = choiceField("currency_code", "Currency", "Which currency is its pay band in?", async (action) =>
  (await hr(action).listJobGradeCurrencies(action.context, action.company)).items.map((item) => ({
    label: item.currency_code,
    value: item.currency_code,
  })),
);
const bandAmount = /^\d{1,16}(?:\.\d{1,4})?$/;
const bandField = (key: string, label: string, prompt: string): ActionField => ({
  key,
  label,
  prompt,
  required: false,
  skipped: "None",
  input: "amount",
  async parse(text) {
    const value = text
      .trim()
      .replace(/,/g, "")
      .replace(/^[A-Z]{3}\s*/i, "");
    return bandAmount.test(value)
      ? { value, display: Number(value).toLocaleString("en-US", { maximumFractionDigits: 4 }) }
      : { error: "Enter an amount such as 50,000 or 125000.50." };
  },
});
const bandFields = [
  bandField("band_minimum", "Band minimum", "What is the pay band's minimum? Skip if the grade has no pay band."),
  bandField("band_midpoint", "Band midpoint", "And its midpoint? Skip if the grade has no pay band."),
  bandField("band_maximum", "Band maximum", "And its maximum? Skip if the grade has no pay band."),
];

/** The parent a unit sits under: the level above it, active. */
const parentField = (kind: UnitKind): ActionField =>
  recordField(
    "parent",
    kind.type === "department" ? "HR project" : "HR location",
    kind.type === "department"
      ? "Which HR project (branch) is the department under?"
      : "Which HR location (division) is the project under?",
    async (action, search) =>
      (await unitsOfType(action, kind.parent as UnitType, false)).filter(unitMatches(search)).map(unitChoice),
    { noun: kind.parentNoun, sends: "parent_id" },
  );

function createFields(kind: AnyKind): ActionField[] {
  if (kind.family === "unit")
    return kind.parent === "company" ? [nameField(kind)] : [nameField(kind), parentField(kind)];
  const specific: Record<MasterType, ActionField[]> = {
    designation: [],
    job: [departmentField],
    job_grade: [levelField, currencyField, ...bandFields],
    cost_center: [
      choiceField("payment_route", "Payment route", "How are its people paid?", async () => paymentRoutes),
      choiceField("pay_cycle", "Pay cycle", "How often are they paid?", async () => payCycles),
      { ...nominalField, alsoSends: ["configuration_key"] },
    ],
    work_location: [
      {
        ...choiceField("working_pattern", "Working pattern", "How do people work there?", async () => workingPatterns),
        sends: "configuration_value",
        alsoSends: ["configuration_key"],
      },
    ],
  };
  return [nameField(kind), ...specific[kind.type], descriptionField];
}

/** A pay band is all three amounts in order, or none (HR's own rule). */
function bandProblem(values: FieldValues, target?: ActionTarget): string | undefined {
  const band = bandFields.map((field) =>
    field.key in values ? valueOf(values, field.key) : target?.values[field.key]?.value,
  );
  if (band.every((value) => !value)) return undefined;
  if (band.some((value) => !value)) return "Give all three pay-band amounts (minimum, midpoint and maximum), or none.";
  const [minimum, midpoint, maximum] = band.map(Number) as [number, number, number];
  return minimum <= midpoint && midpoint <= maximum
    ? undefined
    : "The pay band must run from minimum to midpoint to maximum.";
}

// ——— Read-backs ———

function masterFacts(kind: MasterKind, record: MasterRecord | GradeRecord): { field: string; value: string }[] {
  const rows = [{ field: "Status", value: statusName(record.status) }];
  if (kind.type === "cost_center")
    rows.push(
      { field: "Payment route", value: labelOf(paymentRoutes, record.payment_route) || "Not set" },
      { field: "Pay cycle", value: labelOf(payCycles, record.pay_cycle) || "Not set" },
      { field: "Default nominal", value: record.configuration_value ?? "Not set" },
    );
  if (kind.type === "work_location")
    rows.push({ field: "Working pattern", value: labelOf(workingPatterns, record.configuration_value) || "Not set" });
  if (kind.type === "job") rows.push({ field: "Department", value: record.owning_org_unit ?? "None" });
  const grade = record as GradeRecord;
  if (kind.type === "job_grade" && grade.grade_level == null)
    rows.push({ field: "Level", value: "Not set (an older grade)" });
  else if (kind.type === "job_grade")
    rows.push(
      { field: "Level", value: String(grade.grade_level) },
      {
        field: "Pay band",
        value: grade.band_minimum
          ? `${grade.currency_code} ${grade.band_minimum} – ${grade.band_midpoint} – ${grade.band_maximum}`
          : `${grade.currency_code}, no band`,
      },
    );
  return rows;
}

async function masterRecord(action: ActionContext, kind: MasterKind, id: string) {
  return kind.type === "job_grade"
    ? (await gradesOf(action)).find((grade) => grade.id === id)
    : (await mastersOf(action, kind.type)).find((record) => record.id === id);
}

function readBackOf(kind: AnyKind) {
  return async (action: ActionContext, id: string): Promise<ReadBack | undefined> => {
    if (kind.family === "master") {
      const record = await masterRecord(action, kind, id);
      if (!record) return undefined;
      return {
        name: record.name,
        evidence: {
          source: kind.source,
          record_id: record.id,
          label: record.code,
          detail: [record.name, ...masterFacts(kind, record).map((row) => row.value)].join(" · ").slice(0, 300),
        },
        facts: { state: record.status, status: record.status },
      };
    }
    const all = await unitsOf(action).catch(() => [] as Unit[]);
    const unit =
      all.find((entry) => entry.id === id) ??
      (await unitsOfType(action, kind.type, true)).find((entry) => entry.id === id);
    if (!unit) return undefined;
    const parent = all.find((entry) => entry.id === unit.parent_id);
    return {
      name: unit.name,
      evidence: {
        source: kind.source,
        record_id: unit.id,
        label: unit.code,
        detail: `${unit.name} · ${statusName(unit.status)}${parent ? ` · under ${parent.name}` : ""}`,
      },
      facts: { state: unit.status, status: unit.status, parent: unit.parent_id ?? "" },
    };
  };
}

// ——— Loading the record a change or step is on ———

function loadOf(kind: AnyKind) {
  return async (action: ActionContext, identifier: string): Promise<ActionTarget | undefined> => {
    if (kind.family === "unit") {
      const unit = named(await unitsOfType(action, kind.type, true), identifier);
      if (!unit) return undefined;
      const parent =
        kind.parent === "company" ? undefined : (await unitsOf(action)).find((entry) => entry.id === unit.parent_id);
      return {
        id: unit.id,
        code: unit.code,
        name: unit.name,
        version: 0,
        record: unit,
        state: unit.status,
        values: {
          name: display(unit.name),
          ...(kind.parent === "company"
            ? {}
            : { parent: parent ? { value: parent.id, display: unitChoice(parent).label } : null }),
        },
        facts: [
          { field: kind.noun.replace(/^./, (letter) => letter.toUpperCase()), value: `${unit.code} · ${unit.name}` },
          { field: "Status", value: statusName(unit.status) },
          ...(parent ? [{ field: "Under", value: `${parent.code} · ${parent.name}` }] : []),
        ],
      };
    }
    const record =
      kind.type === "job_grade"
        ? named(await gradesOf(action), identifier)
        : named(await mastersOf(action, kind.type), identifier);
    if (!record) return undefined;
    const values: FieldValues = { name: display(record.name), description: display(record.description) };
    if (kind.type === "cost_center") {
      values.payment_route = record.payment_route
        ? { value: record.payment_route, display: labelOf(paymentRoutes, record.payment_route) }
        : null;
      values.pay_cycle = record.pay_cycle
        ? { value: record.pay_cycle, display: labelOf(payCycles, record.pay_cycle) }
        : null;
      values.nominal = display(record.configuration_value);
    }
    if (kind.type === "work_location")
      values.working_pattern = record.configuration_value
        ? { value: record.configuration_value, display: labelOf(workingPatterns, record.configuration_value) }
        : null;
    if (kind.type === "job")
      values.department = record.owning_org_unit_id
        ? { value: record.owning_org_unit_id, display: record.owning_org_unit ?? record.owning_org_unit_id }
        : null;
    const grade = record as GradeRecord;
    if (kind.type === "job_grade" && grade.grade_level != null) {
      values.grade_level = { value: String(grade.grade_level), display: String(grade.grade_level) };
      values.currency_code = { value: grade.currency_code!, display: grade.currency_code! };
      for (const key of ["band_minimum", "band_midpoint", "band_maximum"] as const) values[key] = display(grade[key]);
    }
    return {
      id: record.id,
      code: record.code,
      name: record.name,
      version: 0,
      record,
      state: record.status,
      values,
      facts: [
        { field: kind.noun.replace(/^./, (letter) => letter.toUpperCase()), value: `${record.code} · ${record.name}` },
        ...masterFacts(kind, record),
      ],
    };
  };
}

const missingOf = (kind: AnyKind) => (identifier: string) =>
  `I couldn't find exactly one ${kind.noun} "${identifier.trim()}". Use its code, such as ${kind.prefix}-001, or its exact name; you can see them in ${kind.page}.`;

// ——— Saving ———

/** The answer when one was given (a skipped optional answer is null), else what the record has now. */
const answer = (values: FieldValues, key: string, current: string | null | undefined) =>
  key in values ? (valueOf(values, key) ?? null) : (current ?? null);

function masterTerms(type: MasterType, values: FieldValues, current?: MasterRecord) {
  if (type === "cost_center") {
    const nominal = answer(values, "nominal", current?.configuration_value);
    return {
      payment_route: answer(values, "payment_route", current?.payment_route),
      pay_cycle: answer(values, "pay_cycle", current?.pay_cycle),
      configuration_key: nominal ? ("default_nominal" as const) : null,
      configuration_value: nominal,
    };
  }
  if (type === "work_location")
    return {
      configuration_key: "working_pattern" as const,
      configuration_value: answer(values, "working_pattern", current?.configuration_value),
    };
  if (type === "job")
    // Left out on a change that doesn't touch it, HR keeps the current department.
    return current && !("department" in values) ? {} : { owning_org_unit_id: answer(values, "department", null) };
  return {};
}

const create = (kind: AnyKind) => async (action: ActionContext, values: FieldValues, key: string) => {
  const people = hr(action);
  if (kind.family === "unit") {
    const input = createHrOrganizationUnitRequestSchema.parse({
      company_id: action.company,
      parent_id: kind.parent === "company" ? action.company : valueOf(values, "parent"),
      type: kind.type,
      code: "AUTO",
      name: valueOf(values, "name"),
    });
    return people.createOrganizationUnit(action.context, input, key, randomUUID());
  }
  if (kind.type === "job_grade") {
    const input = createHrJobGradeRequestSchema.parse({
      company_id: action.company,
      code: "AUTO",
      name: valueOf(values, "name"),
      description: valueOf(values, "description") ?? "",
      grade_level: Number(valueOf(values, "grade_level")),
      currency_code: valueOf(values, "currency_code"),
      band_minimum: valueOf(values, "band_minimum") ?? null,
      band_midpoint: valueOf(values, "band_midpoint") ?? null,
      band_maximum: valueOf(values, "band_maximum") ?? null,
    });
    return people.createJobGrade(action.context, input, key, randomUUID());
  }
  const input = createHrMasterRequestSchema.parse({
    company_id: action.company,
    type: kind.type,
    code: "AUTO",
    name: valueOf(values, "name"),
    description: valueOf(values, "description") ?? "",
    ...masterTerms(kind.type, values),
  });
  return people.createMaster(action.context, input, key, randomUUID());
};

const update =
  (kind: AnyKind) => async (action: ActionContext, values: FieldValues, key: string, target?: ActionTarget) => {
    const people = hr(action);
    if (kind.family === "unit") {
      const unit = target!.record as Unit;
      const input = updateHrOrganizationUnitRequestSchema.parse({
        company_id: action.company,
        parent_id: answer(values, "parent", unit.parent_id),
        code: unit.code,
        name: answer(values, "name", unit.name),
      });
      return people.updateOrganizationUnit(action.context, target!.id, input, key, randomUUID());
    }
    if (kind.type === "job_grade") {
      const grade = target!.record as GradeRecord;
      if (grade.grade_level == null) throw Object.assign(new Error(noDetail(grade.code)), { status: 409 });
      const input = updateHrJobGradeRequestSchema.parse({
        company_id: action.company,
        code: grade.code,
        name: answer(values, "name", grade.name),
        description: answer(values, "description", grade.description) ?? "",
        grade_level: Number(answer(values, "grade_level", String(grade.grade_level))),
        currency_code: answer(values, "currency_code", grade.currency_code),
        band_minimum: answer(values, "band_minimum", grade.band_minimum),
        band_midpoint: answer(values, "band_midpoint", grade.band_midpoint),
        band_maximum: answer(values, "band_maximum", grade.band_maximum),
      });
      return people.updateJobGrade(action.context, target!.id, input, key, randomUUID());
    }
    const record = target!.record as MasterRecord;
    const input = updateHrMasterRequestSchema.parse({
      company_id: action.company,
      code: record.code,
      name: answer(values, "name", record.name),
      description: answer(values, "description", record.description) ?? "",
      ...masterTerms(kind.type, values, record),
    });
    return people.updateMaster(action.context, target!.id, input, key, randomUUID());
  };

// ——— The definitions ———

const permissionsOf = (kind: AnyKind, mode: "create" | "change") =>
  kind.family === "unit"
    ? ["hr.organization.read", "hr.organization.update"]
    : ["hr.master.read", mode === "create" ? "hr.master.create" : "hr.master.update"];

function formOf(kind: AnyKind): NonNullable<ActionDefinition["form"]> {
  const code = `"AUTO": HR reserves the next ${kind.prefix}-### code when it saves, so it is never reused.`;
  if (kind.family === "unit")
    return {
      schema: createHrOrganizationUnitRequestSchema,
      set: {
        company_id: "The company in use.",
        type: `${kind.type} (shown in HR as ${kind.noun.replace(/^HR /, "").replace(/^./, (letter) => letter.toUpperCase())}).`,
        code,
        ...(kind.parent === "company"
          ? { parent_id: "The company in use: a Location sits directly under the company." }
          : {}),
      },
    };
  if (kind.type === "job_grade")
    return { schema: createHrJobGradeRequestSchema, set: { company_id: "The company in use.", code } };
  const unused = `Not used for ${kind.plural}.`;
  const set: Record<string, string> = { company_id: "The company in use.", type: `${kind.type}.`, code };
  if (kind.type !== "cost_center") Object.assign(set, { payment_route: unused, pay_cycle: unused });
  if (kind.type !== "job") set.owning_org_unit_id = "Only jobs belong to a department.";
  if (kind.type !== "cost_center" && kind.type !== "work_location")
    Object.assign(set, { configuration_key: unused, configuration_value: unused });
  return { schema: createHrMasterRequestSchema, set };
}

function definitionsOf(kind: AnyKind): ActionDefinition[] {
  const fields = createFields(kind);
  const common = {
    record: kind.record,
    noun: kind.noun,
    private: true,
    available: (sources: ActionContext["sources"]) => Boolean(sources.people),
    readBack: readBackOf(kind),
  };
  const hint = (verb: string) => (code: string) => `To ${verb} it, ask "${verb} ${kind.noun} ${code}".`;
  const statusStep = (status: "active" | "inactive"): ActionDefinition => ({
    ...common,
    id: `${kind.record}.${status === "inactive" ? "deactivate" : "activate"}`,
    mode: "step",
    label: status === "inactive" ? "Deactivate" : "Reactivate",
    done: status === "inactive" ? "Deactivated" : "Reactivated",
    verbs:
      status === "inactive"
        ? ["deactivate", "remove", "delete", "disable", "archive"]
        : ["reactivate", "activate", "enable", "restore"],
    from: [status === "inactive" ? "active" : "inactive"],
    example: `${kind.prefix}-001`,
    permissions: permissionsOf(kind, "change"),
    fields: [],
    manual: true,
    manualHint: hint(status === "inactive" ? "deactivate" : "reactivate"),
    notice:
      status === "inactive"
        ? `Removing ${an(kind.noun)} deactivates it: it keeps its code and history${
            kind.family === "unit"
              ? ", and HR refuses while active units sit under it, people are placed in it or current shift defaults use it."
              : ", people already placed on it keep it, and it can no longer be chosen for new placements."
          } It can be reactivated later.`
        : `Once reactivated it can be chosen again${kind.family === "unit" ? "; its parent must still be active" : ""}.`,
    load: loadOf(kind),
    missing: missingOf(kind),
    async execute(action, _values, key, target) {
      return kind.family === "unit"
        ? hr(action).changeOrganizationUnitStatus(
            action.context,
            target!.id,
            changeHrOrganizationUnitStatusRequestSchema.parse({ company_id: action.company, status }),
            key,
            randomUUID(),
          )
        : hr(action).changeMasterStatus(
            action.context,
            target!.id,
            changeHrMasterStatusRequestSchema.parse({ company_id: action.company, status }),
            key,
            randomUUID(),
          );
    },
    expect: () => ({ status }),
  });
  return [
    {
      ...common,
      id: `${kind.record}.create`,
      mode: "create",
      label: `New ${kind.noun}`,
      permissions: permissionsOf(kind, "create"),
      fields,
      form: formOf(kind),
      ...(kind.type === "job_grade" ? { problem: (values: FieldValues) => bandProblem(values) } : {}),
      execute: create(kind),
      notice: `There is no approval step: the ${kind.noun} is active once saved, with the next ${kind.prefix} code.`,
      nextStep: `It is active now and can be chosen in HR. To change it later, ask "change ${kind.noun} <code>"; to remove it, "deactivate ${kind.noun} <code>".`,
    },
    {
      ...common,
      id: `${kind.record}.update`,
      mode: "update",
      label: `Change ${kind.noun}`,
      permissions: permissionsOf(kind, "change"),
      fields,
      ...(kind.type === "job_grade"
        ? {
            problem: (values: FieldValues, target?: ActionTarget) =>
              (target?.record as GradeRecord | undefined)?.grade_level == null && target
                ? noDetail(target.code)
                : bandProblem(values, target),
          }
        : {}),
      load: loadOf(kind),
      missing: missingOf(kind),
      execute: update(kind),
      notice: `The ${kind.noun} keeps its code; HR records who changed it.`,
    },
    statusStep("inactive"),
    statusStep("active"),
  ];
}

export const masterActions: readonly ActionDefinition[] = allKinds.flatMap(definitionsOf);

// ——— What people ask ———

/** The words for each kind; "HR project" and "HR location" keep Finance's projects and locations apart (D13). */
const nounWords: readonly (readonly [string, AnyKind])[] = [
  [String.raw`designations?|job titles?`, masterKinds[0]!],
  [String.raw`(?:job |pay )?grades?`, masterKinds[1]!],
  [String.raw`jobs?(?! (?:openings?|requisitions?|offers?|applications?|grades?|titles?))`, masterKinds[2]!],
  [String.raw`cost cent(?:re|er)s?`, masterKinds[3]!],
  [String.raw`work locations?`, masterKinds[4]!],
  [String.raw`hr locations?|divisions?|locations? in hr`, unitKinds[0]!],
  [String.raw`hr projects?|branch(?:es)?|projects? in hr`, unitKinds[1]!],
  [String.raw`departments?`, unitKinds[2]!],
];
const anyNoun = nounWords.map(([words]) => `(?:${words})`).join("|");
const kindOf = (noun: string) => nounWords.find(([words]) => new RegExp(`^(?:${words})$`, "i").test(noun.trim()))?.[1];
/** Codes only HR uses: "deactivate DSG-003" needs no noun. LOC, PRJ and CC are shared with Finance. */
const codeKinds: Record<string, AnyKind> = {
  DSG: masterKinds[0]!,
  GRD: masterKinds[1]!,
  JOB: masterKinds[2]!,
  LCN: unitKinds[0]!,
  DEPT: unitKinds[2]!,
};

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const quoted = String.raw`["“']?(.+?)["”']?`;
const removing = String.raw`deactivate|inactivate|disable|remove|delete|archive|retire`;
const restoring = String.raw`reactivate|activate|enable|restore|unarchive`;
const createPattern = new RegExp(
  String.raw`${lead}(?:create|add|make|set up|register|open|new) (?:a |an |the )?(?:new )?(${anyNoun})(?: (?:called|named) ${quoted}|: ${quoted})?(?: (?:under|in|within|for|reporting to) (?:the )?(.+?))?[.!?]?$`,
  "i",
);
const renamePattern = new RegExp(
  String.raw`${lead}(?:rename (?:the )?(${anyNoun}) (.+?) (?:to|as) ${quoted}|change the name of (?:the )?(${anyNoun}) (.+?) to ${quoted})[.!?]?$`,
  "i",
);
const movePattern = new RegExp(
  String.raw`${lead}move (?:the )?(department|hr project|branch) (.+?) (?:under|to|into) (?:the )?(.+?)[.!?]?$`,
  "i",
);
const changePattern = new RegExp(
  String.raw`${lead}(?:update|change|edit|modify) (?:the )?(${anyNoun}) (?!(?:of|for|to|from|on|in) )${quoted}[.!?]?$`,
  "i",
);
const nounFirst = (verbs: string) =>
  new RegExp(String.raw`${lead}(${verbs}) (?:the )?(${anyNoun}) (?!(?:of|for|to|from|on|in) )${quoted}[.!?]?$`, "i");
const nounLast = (verbs: string) => new RegExp(String.raw`${lead}(${verbs}) (?:the )?(.+?) (${anyNoun})[.!?]?$`, "i");
const codeOnly = (verbs: string) =>
  new RegExp(String.raw`${lead}(${verbs}) (?:the )?(${Object.keys(codeKinds).join("|")})-(\d{3,10})[.!?]?$`, "i");

const started = (kind: AnyKind, mode: string, request: ActionRequest) => {
  const definition = masterActions.find((entry) => entry.id === `${kind.record}.${mode}`);
  return definition ? { definition, request } : undefined;
};

/**
 * "Add a designation called Senior Analyst", "add a department called Audit under Lahore
 * Project", "rename job grade GRD-002 to Grade Two", "move department DEPT-004 under Karachi
 * Project", "deactivate the Audit department", "reactivate DSG-003". Undefined when the text
 * isn't about HR's masters or organisation.
 */
export function matchMasterRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [verbs, mode] of [
    [removing, "deactivate"],
    [restoring, "activate"],
  ] as const) {
    const byCode = codeOnly(verbs).exec(text);
    if (byCode)
      return started(codeKinds[byCode[2]!.toUpperCase()]!, mode, {
        identifier: `${byCode[2]!.toUpperCase()}-${byCode[3]}`,
      });
    const first = nounFirst(verbs).exec(text);
    const firstKind = first && kindOf(first[2]!);
    if (first && firstKind) return started(firstKind, mode, { identifier: first[3]! });
    const last = nounLast(verbs).exec(text);
    const lastKind = last && kindOf(last[3]!);
    if (
      last &&
      lastKind &&
      !/^(?:a|an|this|that|new)$/i.test(last[2]!) &&
      !/\b(?:from|of|to|in|for|with|on)\b|\b(?:EMP|SLA)-\d/i.test(last[2]!)
    )
      return started(lastKind, mode, { identifier: last[2]! });
  }
  const created = createPattern.exec(text);
  const createdKind = created && kindOf(created[1]!);
  if (created && createdKind) {
    const name = created[2] ?? created[3];
    const under = created[4];
    const fields: Record<string, string> = {
      ...(name ? { name } : {}),
      ...(under && createdKind.family === "unit" && createdKind.parent !== "company" ? { parent: under } : {}),
      ...(under && createdKind.type === "job" ? { department: under.replace(/ department$/i, "") } : {}),
    };
    // "Add a department for Sales" names a parent the department can't have: ask instead.
    if (under && !Object.keys(fields).some((key) => key !== "name"))
      return started(createdKind, "create", name ? { fields: { name } } : {});
    return started(createdKind, "create", Object.keys(fields).length ? { fields } : {});
  }
  const renamed = renamePattern.exec(text);
  if (renamed) {
    const kind = kindOf(renamed[1] ?? renamed[4]!);
    if (kind)
      return started(kind, "update", {
        identifier: renamed[2] ?? renamed[5]!,
        fields: { name: renamed[3] ?? renamed[6]! },
      });
  }
  const moved = movePattern.exec(text);
  const movedKind = moved && kindOf(moved[1]!);
  if (moved && movedKind) return started(movedKind, "update", { identifier: moved[2]!, fields: { parent: moved[3]! } });
  const changed = changePattern.exec(text);
  const changedKind = changed && kindOf(changed[1]!);
  if (changed && changedKind) return started(changedKind, "update", { identifier: changed[2]! });
  return undefined;
}
