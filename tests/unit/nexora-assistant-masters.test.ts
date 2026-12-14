import { describe, expect, it } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinitions, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchMasterRequest } from "../../server/api/src/modules/assistant/actions/hr-masters.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { disambiguate } from "../../server/api/src/modules/assistant/disambiguation.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H4): HR's Organisation & Masters from the chat — designations, job grades, jobs,
 * cost centres and work locations, and Locations (divisions), Projects (branches) and
 * departments — created with HR's next code, changed, deactivated ("removed") and reactivated.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4b";
const permissions = [
  "hr.master.read",
  "hr.master.create",
  "hr.master.update",
  "hr.organization.read",
  "hr.organization.update",
];
const actor = (granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "maker", permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

type Master = {
  id: string;
  company_id: string;
  type: string;
  code: string;
  name: string;
  description: string;
  status: "active" | "inactive";
  configuration_key: string | null;
  configuration_value: string | null;
  payment_route: string | null;
  pay_cycle: string | null;
  owning_org_unit_id: string | null;
  owning_org_unit: string | null;
  grade_level?: number;
  currency_code?: string;
  band_minimum?: string | null;
  band_midpoint?: string | null;
  band_maximum?: string | null;
};
type OrgUnit = {
  id: string;
  parent_id: string | null;
  type: string;
  code: string;
  name: string;
  status: string;
  employees: number;
};

/** HR in memory: its masters and organisation, with HR's code allocation, hierarchy and usage rules. */
function fakeHr() {
  const master = (type: string, id: string, code: string, name: string, extra: Partial<Master> = {}): Master => ({
    id,
    company_id: company,
    type,
    code,
    name,
    description: "",
    status: "active",
    configuration_key: null,
    configuration_value: null,
    payment_route: null,
    pay_cycle: null,
    owning_org_unit_id: null,
    owning_org_unit: null,
    ...extra,
  });
  const masters: Master[] = [
    master("designation", "dsg-1", "DSG-001", "Officer"),
    master("designation", "dsg-2", "DSG-002", "Old Title", { status: "inactive" }),
    master("job_grade", "grd-1", "GRD-001", "Grade 1", {
      grade_level: 1,
      currency_code: "PKR",
      band_minimum: null,
      band_midpoint: null,
      band_maximum: null,
    }),
    // An older grade saved without HR's level, currency or band.
    master("job_grade", "grd-old", "GRD-002", "Old Grade"),
    master("job", "job-1", "JOB-001", "Accountant", { owning_org_unit_id: "fin", owning_org_unit: "Finance" }),
    master("cost_center", "cc-1", "CC-001", "Head Office", { payment_route: "payroll", pay_cycle: "monthly" }),
    master("work_location", "wl-1", "LOC-001", "Lahore Office", {
      configuration_key: "working_pattern",
      configuration_value: "on_site",
    }),
  ];
  const units: OrgUnit[] = [
    { id: company, parent_id: null, type: "company", code: "CO", name: "Company", status: "active", employees: 0 },
    {
      id: "north",
      parent_id: company,
      type: "division",
      code: "LCN-001",
      name: "North",
      status: "active",
      employees: 0,
    },
    {
      id: "lhr",
      parent_id: "north",
      type: "branch",
      code: "PRJ-001",
      name: "Lahore Project",
      status: "active",
      employees: 3,
    },
    {
      id: "khi",
      parent_id: "north",
      type: "branch",
      code: "PRJ-002",
      name: "Karachi Project",
      status: "active",
      employees: 0,
    },
    {
      id: "fin",
      parent_id: "lhr",
      type: "department",
      code: "DEPT-001",
      name: "Finance",
      status: "active",
      employees: 3,
    },
    {
      id: "aud",
      parent_id: "lhr",
      type: "department",
      code: "DEPT-002",
      name: "Audit",
      status: "active",
      employees: 0,
    },
  ];
  const calls: string[] = [];
  const prefixes: Record<string, string> = {
    designation: "DSG",
    job_grade: "GRD",
    job: "JOB",
    cost_center: "CC",
    work_location: "LOC",
    division: "LCN",
    branch: "PRJ",
    department: "DEPT",
  };
  const next = (type: string, codes: string[]) => {
    const highest = Math.max(0, ...codes.map((code) => Number(/-(\d+)$/.exec(code)?.[1] ?? 0)));
    return `${prefixes[type]}-${String(highest + 1).padStart(3, "0")}`;
  };
  const allowedParents: Record<string, string[]> = {
    division: ["company"],
    branch: ["division"],
    department: ["branch"],
  };
  const needs = (context: BankingActorContext, permission: string) => {
    if (!context.actor.permissions.includes(permission))
      throw fail(403, "You are not permitted to maintain HR master data.");
  };
  const result = (id: string) => ({ id, company_id: company, audit_event_id: `audit-${id}`, replayed: false });
  const keys = new Map<string, string>();
  const once = (key: string, run: () => string) => {
    if (!keys.has(key)) keys.set(key, run());
    return result(keys.get(key)!);
  };
  const plain = (unit: OrgUnit) => {
    const { employees, ...rest } = unit;
    void employees;
    return rest;
  };
  /** HR's master directory doesn't carry a grade's level, currency or band. */
  const directory = (entry: Master) => {
    const { grade_level, currency_code, band_minimum, band_midpoint, band_maximum, ...rest } = entry;
    void [grade_level, currency_code, band_minimum, band_midpoint, band_maximum];
    return rest;
  };
  const hr = {
    async listMasters(_context: BankingActorContext, query: { type?: string; active_only: boolean }) {
      return {
        items: masters
          .filter(
            (entry) => (!query.type || entry.type === query.type) && (!query.active_only || entry.status === "active"),
          )
          .map(directory),
      };
    },
    async listJobGrades() {
      return { items: masters.filter((entry) => entry.type === "job_grade" && entry.grade_level !== undefined) };
    },
    async listJobGradeCurrencies() {
      return {
        items: [
          { currency_code: "PKR", currency_name: "Pakistani rupee", is_base: true },
          { currency_code: "USD", currency_name: "US dollar", is_base: false },
        ],
      };
    },
    async listCostCentreNominals() {
      return { items: [{ id: "n-1", code: "6100", name: "Salaries", section: "Expenses" }] };
    },
    async listOrganizationUnits(_context: BankingActorContext, query: { type?: string; include_inactive: boolean }) {
      return {
        items: units
          .filter((unit) => unit.type !== "company")
          .filter(
            (unit) => (!query.type || unit.type === query.type) && (query.include_inactive || unit.status === "active"),
          )
          .map(plain),
      };
    },
    async createMaster(context: BankingActorContext, input: Record<string, unknown>, key: string) {
      needs(context, "hr.master.create");
      calls.push(`create ${JSON.stringify(input)}`);
      return once(key, () => {
        const type = String(input.type);
        const code =
          input.code === "AUTO"
            ? next(
                type,
                masters.filter((entry) => entry.type === type).map((entry) => entry.code),
              )
            : String(input.code);
        const id = `${type}-${masters.length + 1}`;
        const owner = units.find((unit) => unit.id === input.owning_org_unit_id);
        masters.push(
          master(type, id, code, String(input.name), {
            description: String(input.description ?? ""),
            configuration_key: (input.configuration_key as string | null) ?? null,
            configuration_value: (input.configuration_value as string | null) ?? null,
            payment_route: (input.payment_route as string | null) ?? null,
            pay_cycle: (input.pay_cycle as string | null) ?? null,
            owning_org_unit_id: owner?.id ?? null,
            owning_org_unit: owner?.name ?? null,
          }),
        );
        return id;
      });
    },
    async updateMaster(context: BankingActorContext, id: string, input: Record<string, unknown>, key: string) {
      needs(context, "hr.master.update");
      calls.push(`update ${id} ${JSON.stringify(input)}`);
      return once(key, () => {
        const entry = masters.find((record) => record.id === id)!;
        Object.assign(entry, {
          code: input.code,
          name: input.name,
          description: input.description,
          configuration_key: input.configuration_key ?? null,
          configuration_value: input.configuration_value ?? null,
          payment_route: input.payment_route ?? null,
          pay_cycle: input.pay_cycle ?? null,
        });
        if (input.owning_org_unit_id !== undefined) {
          const owner = units.find((unit) => unit.id === input.owning_org_unit_id);
          Object.assign(entry, { owning_org_unit_id: owner?.id ?? null, owning_org_unit: owner?.name ?? null });
        }
        return id;
      });
    },
    async changeMasterStatus(
      context: BankingActorContext,
      id: string,
      input: { status: "active" | "inactive" },
      key: string,
    ) {
      needs(context, "hr.master.update");
      calls.push(`status ${id} ${input.status}`);
      return once(key, () => {
        masters.find((record) => record.id === id)!.status = input.status;
        return id;
      });
    },
    async createJobGrade(context: BankingActorContext, input: Record<string, unknown>, key: string) {
      needs(context, "hr.master.create");
      calls.push(`grade ${JSON.stringify(input)}`);
      if (masters.some((entry) => entry.type === "job_grade" && entry.grade_level === input.grade_level))
        throw fail(409, "The job-grade code, name, or level is already in use for this company.");
      return once(key, () => {
        const id = `grd-${masters.length + 1}`;
        masters.push(
          master(
            "job_grade",
            id,
            next(
              "job_grade",
              masters.filter((entry) => entry.type === "job_grade").map((entry) => entry.code),
            ),
            String(input.name),
            {
              description: String(input.description),
              grade_level: Number(input.grade_level),
              currency_code: String(input.currency_code),
              band_minimum: input.band_minimum as string | null,
              band_midpoint: input.band_midpoint as string | null,
              band_maximum: input.band_maximum as string | null,
            },
          ),
        );
        return id;
      });
    },
    async updateJobGrade(context: BankingActorContext, id: string, input: Record<string, unknown>, key: string) {
      needs(context, "hr.master.update");
      calls.push(`grade ${id} ${JSON.stringify(input)}`);
      return once(key, () => {
        Object.assign(
          masters.find((record) => record.id === id)!,
          input,
        );
        return id;
      });
    },
    async createOrganizationUnit(context: BankingActorContext, input: Record<string, string>, key: string) {
      needs(context, "hr.organization.update");
      calls.push(`unit ${JSON.stringify(input)}`);
      const parent = units.find((unit) => unit.id === input.parent_id && unit.status === "active");
      if (!parent) throw fail(409, "The parent must be an active unit inside the selected company.");
      if (!allowedParents[input.type!]!.includes(parent.type))
        throw fail(409, `A ${input.type} cannot report to a ${parent.type}.`);
      return once(key, () => {
        const id = `${input.type}-${units.length + 1}`;
        const code = next(
          input.type!,
          units.filter((unit) => unit.type === input.type).map((unit) => unit.code),
        );
        units.push({
          id,
          parent_id: parent.id,
          type: input.type!,
          code,
          name: input.name!,
          status: "active",
          employees: 0,
        });
        return id;
      });
    },
    async updateOrganizationUnit(context: BankingActorContext, id: string, input: Record<string, string>, key: string) {
      needs(context, "hr.organization.update");
      calls.push(`unit ${id} ${JSON.stringify(input)}`);
      return once(key, () => {
        Object.assign(
          units.find((unit) => unit.id === id)!,
          { parent_id: input.parent_id, code: input.code, name: input.name },
        );
        return id;
      });
    },
    async changeOrganizationUnitStatus(
      context: BankingActorContext,
      id: string,
      input: { status: "active" | "inactive" },
      key: string,
    ) {
      needs(context, "hr.organization.update");
      calls.push(`unit-status ${id} ${input.status}`);
      const unit = units.find((entry) => entry.id === id)!;
      if (
        input.status === "inactive" &&
        (unit.employees || units.some((child) => child.parent_id === id && child.status === "active"))
      )
        throw fail(409, "Move active children and employee assignments before deactivating this unit.");
      return once(key, () => {
        unit.status = input.status;
        return id;
      });
    },
  };
  return { hr, masters, units, calls };
}

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(people: object, context = actor()): ActionRuntime {
  if (!stores.has(people)) stores.set(people, new MemoryActions());
  return {
    action: { sources: { people } as unknown as ActionSources, context, company, today: async () => "2026-12-04" },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(people)!,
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
/** As the service routes it: a step first, then a create or change. */
const matched = (text: string) => {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  return matchActionRequest(text);
};
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = matched(text);
  if (!found) throw new Error(`Not recognised: ${text}`);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, found.definition, found.request ?? {});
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
  expect(pending.state).toBe("awaiting_confirmation");
  return { ...started, pending, done: await confirmAction(runtime, started.definition, pending.id, pending.version) };
}

describe("organisation and masters phrasing (H4)", () => {
  it.each([
    ["Add a designation", "hr-designation.create", undefined, undefined],
    ["add a new designation called Senior Analyst", "hr-designation.create", undefined, { name: "Senior Analyst" }],
    ["Create a job grade", "hr-job-grade.create", undefined, undefined],
    [
      "add a job called Payroll Officer in Finance",
      "hr-job.create",
      undefined,
      { name: "Payroll Officer", department: "Finance" },
    ],
    ["create a cost centre named Field Teams", "hr-cost-centre.create", undefined, { name: "Field Teams" }],
    ["Add a work location called Islamabad Office", "hr-work-location.create", undefined, { name: "Islamabad Office" }],
    [
      "add a department called Tax under Lahore Project",
      "hr-department.create",
      undefined,
      { name: "Tax", parent: "Lahore Project" },
    ],
    [
      "create an HR project called Multan Project under North",
      "hr-project.create",
      undefined,
      { name: "Multan Project", parent: "North" },
    ],
    ["add a branch called Quetta", "hr-project.create", undefined, { name: "Quetta" }],
    ["add a division called South", "hr-location.create", undefined, { name: "South" }],
    ["create an HR location called Central", "hr-location.create", undefined, { name: "Central" }],
    ["rename designation DSG-001 to Lead Officer", "hr-designation.update", "DSG-001", { name: "Lead Officer" }],
    [
      "change the name of the department Audit to Internal Audit",
      "hr-department.update",
      "Audit",
      { name: "Internal Audit" },
    ],
    [
      "move department DEPT-002 under Karachi Project",
      "hr-department.update",
      "DEPT-002",
      { parent: "Karachi Project" },
    ],
    ["Change cost centre CC-001", "hr-cost-centre.update", "CC-001", undefined],
    ["edit the job grade GRD-001", "hr-job-grade.update", "GRD-001", undefined],
    ["Deactivate designation DSG-001", "hr-designation.deactivate", "DSG-001", undefined],
    ["remove the Audit department", "hr-department.deactivate", "Audit", undefined],
    ["delete job grade GRD-001", "hr-job-grade.deactivate", "GRD-001", undefined],
    ["deactivate DSG-001", "hr-designation.deactivate", "DSG-001", undefined],
    ["archive the work location Lahore Office", "hr-work-location.deactivate", "Lahore Office", undefined],
    ["Reactivate designation DSG-002", "hr-designation.activate", "DSG-002", undefined],
    ["activate DEPT-002", "hr-department.activate", "DEPT-002", undefined],
    ["restore the HR project Karachi Project", "hr-project.activate", "Karachi Project", undefined],
  ])("%s → %s", (text, id, identifier, fields) => {
    const found = matched(text);
    expect(found?.definition.id).toBe(id);
    expect(found?.request?.identifier).toBe(identifier);
    expect(found?.request?.fields).toEqual(fields);
  });

  it("leaves people's movements, recruitment, banking and Finance's own records alone", () => {
    for (const text of [
      "change the grade of EMP-012",
      "change the department of Ali Raza",
      "remove EMP-012 from the Finance department",
      "add a job opening",
      "create a job requisition",
      "add a project",
      "add a location",
      "add a reporting project",
      "deactivate PRJ-001",
      "remove the bank account Meezan Current",
      "create a transfer",
    ])
      expect(matchMasterRequest(text)?.definition.id, text).toBeUndefined();
    const employee = matchStepRequest("create an employee transfer");
    expect(employee && "definition" in employee ? [employee.definition.id, employee.request] : employee).toEqual([
      "employee.transfer",
      {},
    ]);
    expect(matchStepRequest("create a transfer")).toBeUndefined();
  });

  it("asks which project or location is meant, and an HR one starts HR's (D13)", () => {
    const projects = disambiguate("create a project").answer;
    expect(projects?.choices?.map((choice) => choice.value)).toEqual([
      "create a reporting project",
      "create an HR project",
    ]);
    expect(disambiguate("create an HR project")).toEqual({ question: "create an HR project" });
    expect(matched("create an HR project")?.definition.id).toBe("hr-project.create");
    const locations = disambiguate("add a location").answer;
    expect(locations?.choices?.map((choice) => choice.value)).toEqual([
      "add a reporting location",
      "add a work location",
      "add an HR location",
    ]);
    expect(disambiguate("add a location for the division").question).toBe("add an HR location for the division");
    expect(matched("add an HR location")?.definition.id).toBe("hr-location.create");
    expect(disambiguate("create an employee transfer")).toEqual({ question: "create an employee transfer" });
  });

  it("keeps every master and unit action private and in HR's permissions", () => {
    const ours = actionDefinitions.filter((definition) =>
      /^hr-(?:designation|job-grade|job|cost-centre|work-location|location|project|department)\./.test(definition.id),
    );
    expect(ours).toHaveLength(32);
    for (const definition of ours) {
      expect(definition.private, definition.id).toBe(true);
      expect(definition.permissions.every((permission) => /^hr\.(?:master|organization)\./.test(permission))).toBe(
        true,
      );
    }
  });
});

describe("creating masters and units with HR's next code (H4)", () => {
  it("adds a designation, letting HR reserve its code", async () => {
    const { hr, masters, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const made = await run(maker, "add a designation called Senior Analyst", ["skip"]);
    expect(made.pending.summary).toEqual([
      expect.objectContaining({ field: "Name", value: "Senior Analyst" }),
      expect.objectContaining({ field: "Description", value: "None" }),
    ]);
    expect(made.pending.prompt).toMatch(
      /There is no approval step: the designation is active once saved, with the next DSG code/,
    );
    expect(made.done.state).toBe("completed");
    expect(made.done.message).toBe(
      'Created designation DSG-003 Senior Analyst. It is active now and can be chosen in HR. To change it later, ask "change designation <code>"; to remove it, "deactivate designation <code>".',
    );
    expect(made.done.result).toMatchObject({ source: "hr-designation", label: "DSG-003" });
    expect(JSON.parse(calls[0]!.replace(/^create /, ""))).toEqual({
      company_id: company,
      type: "designation",
      code: "AUTO",
      name: "Senior Analyst",
      description: "",
    });
    // The inactive DSG-002 still counts: its code is never reused.
    expect(masters.at(-1)).toMatchObject({ code: "DSG-003", status: "active" });
  });

  it("adds a cost centre with its payment route and pay cycle, and a work location with its pattern", async () => {
    const { hr, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const centre = await run(maker, "create a cost centre named Field Teams", ["Payroll", "weekly", "6100", "skip"]);
    expect(centre.done.message).toMatch(/^Created cost centre CC-002 Field Teams\./);
    expect(JSON.parse(calls[0]!.replace(/^create /, ""))).toMatchObject({
      type: "cost_center",
      payment_route: "payroll",
      pay_cycle: "weekly",
      configuration_key: "default_nominal",
      configuration_value: "6100",
    });
    const place = await run(maker, "Add a work location called Islamabad Office", ["Hybrid", "skip"]);
    expect(place.done.message).toMatch(/^Created work location LOC-002 Islamabad Office\./);
    expect(JSON.parse(calls[1]!.replace(/^create /, ""))).toMatchObject({
      type: "work_location",
      configuration_key: "working_pattern",
      configuration_value: "hybrid",
    });
    expect(place.done.result?.detail).toBe("Islamabad Office · Active · Hybrid");
  });

  it("adds a job under a department named in the request", async () => {
    const { hr, calls } = fakeHr();
    const made = await run(runtimeFor(hr), "add a job called Payroll Officer in Finance", ["skip"]);
    expect(made.done.message).toMatch(/^Created job JOB-002 Payroll Officer\./);
    expect(JSON.parse(calls[0]!.replace(/^create /, ""))).toMatchObject({ type: "job", owning_org_unit_id: "fin" });
    expect(made.done.result?.detail).toBe("Payroll Officer · Active · Finance");
  });

  it("adds a job grade, suggesting the next level and keeping the pay band whole", async () => {
    const { hr, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const level = action((await say(maker, "Create a job grade", ["Grade 2"])).answer);
    expect(level.prompt).toBe("What level is it (1 to 999; each grade has its own level)?");
    // The older grade without a level still counts.
    expect(level.choices).toEqual([{ label: "3", value: "3" }]);

    const half = await say(maker, "Create a job grade", ["Grade 2", "2", "PKR", "50,000", "skip", "skip", "skip"]);
    const shown = action(half.answer);
    expect(shown.state).toBe("awaiting_confirmation");
    expect(JSON.stringify(shown)).toContain(
      "Give all three pay-band amounts (minimum, midpoint and maximum), or none.",
    );

    const made = await run(maker, "Create a job grade", ["Grade 2", "2", "PKR", "50,000", "75,000", "100,000", "skip"]);
    expect(made.done.message).toMatch(/^Created job grade GRD-003 Grade 2\./);
    expect(JSON.parse(calls.at(-1)!.replace(/^grade /, ""))).toEqual({
      company_id: company,
      code: "AUTO",
      name: "Grade 2",
      description: "",
      grade_level: 2,
      currency_code: "PKR",
      band_minimum: "50000",
      band_midpoint: "75000",
      band_maximum: "100000",
    });
    expect(made.done.result?.detail).toBe("Grade 2 · Active · 2 · PKR 50000 – 75000 – 100000");
  });

  it("adds a department under an HR project, a project under a location and a location under the company", async () => {
    const { hr, units, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const department = await run(maker, "add a department called Tax under Lahore Project");
    expect(department.pending.summary).toEqual([
      expect.objectContaining({ field: "Name", value: "Tax" }),
      expect.objectContaining({ field: "HR project", value: "PRJ-001 · Lahore Project" }),
    ]);
    expect(department.done.message).toMatch(/^Created department DEPT-003 Tax\./);
    expect(department.done.result).toMatchObject({
      source: "hr-organization-unit",
      detail: "Tax · Active · under Lahore Project",
    });

    const project = await run(maker, "create an HR project called Multan Project", ["North"]);
    expect(project.done.message).toMatch(/^Created HR project PRJ-003 Multan Project\./);
    const location = await run(maker, "add a division called South");
    expect(location.done.message).toMatch(/^Created HR location LCN-002 South\./);
    expect(units.at(-1)).toMatchObject({ parent_id: company, type: "division" });
    expect(calls.map((call) => JSON.parse(call.replace(/^unit /, "")).parent_id)).toEqual(["lhr", "north", company]);
  });
});

describe("changing, removing and restoring (H4)", () => {
  it("renames a designation and keeps its code", async () => {
    const { hr, calls } = fakeHr();
    const made = await run(runtimeFor(hr), "rename designation DSG-001 to Lead Officer");
    expect(made.pending.summary).toEqual([expect.objectContaining({ field: "Name", value: "Lead Officer" })]);
    expect(made.done.message).toBe("Updated designation DSG-001 Lead Officer.");
    expect(JSON.parse(calls[0]!.replace(/^update dsg-1 /, ""))).toEqual({
      company_id: company,
      code: "DSG-001",
      name: "Lead Officer",
      description: "",
    });
  });

  it("changes a cost centre's pay cycle and keeps the rest; changes a job's name and keeps its department", async () => {
    const { hr, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const choosing = action((await say(maker, "Change cost centre CC-001")).answer);
    expect(choosing.state).toBe("collecting");
    const made = await run(maker, "Change cost centre CC-001", ["Pay cycle", "Fortnightly"]);
    expect(made.done.message).toBe("Updated cost centre CC-001 Head Office.");
    expect(JSON.parse(calls[0]!.replace(/^update cc-1 /, ""))).toEqual({
      company_id: company,
      code: "CC-001",
      name: "Head Office",
      description: "",
      payment_route: "payroll",
      pay_cycle: "fortnightly",
      configuration_key: null,
      configuration_value: null,
    });
    await run(maker, "rename job JOB-001 to Senior Accountant");
    expect(JSON.parse(calls[1]!.replace(/^update job-1 /, ""))).not.toHaveProperty("owning_org_unit_id");
  });

  it("moves a department to another HR project", async () => {
    const { hr, units } = fakeHr();
    const made = await run(runtimeFor(hr), "move department DEPT-002 under Karachi Project");
    expect(made.pending.summary).toEqual([
      expect.objectContaining({ field: "HR project", value: "PRJ-002 · Karachi Project" }),
    ]);
    expect(made.done.state).toBe("completed");
    expect(units.find((unit) => unit.code === "DEPT-002")?.parent_id).toBe("khi");
  });

  it("removes a designation by deactivating it, says so first, and can reactivate it", async () => {
    const { hr, masters } = fakeHr();
    const maker = runtimeFor(hr);
    const removed = await run(maker, "delete designation DSG-001");
    expect(removed.pending.prompt).toMatch(
      /Removing a designation deactivates it: it keeps its code and history, people already placed on it keep it, and it can no longer be chosen for new placements\. It can be reactivated later\./,
    );
    expect(removed.done.message).toBe("Deactivated designation DSG-001 Officer.");
    expect(masters[0]!.status).toBe("inactive");

    expect(help((await say(maker, "deactivate DSG-001")).answer).message).toBe(
      "DSG-001 is an inactive designation, so I can't deactivate it. From here it can be: reactivate.",
    );
    const restored = await run(maker, "Reactivate designation DSG-001");
    expect(restored.done.message).toBe("Reactivated designation DSG-001 Officer.");
    expect(masters[0]!.status).toBe("active");
  });

  it("says HR's reason when a unit still has people or units under it", async () => {
    const { hr, units } = fakeHr();
    const maker = runtimeFor(hr);
    const refused = await run(maker, "deactivate the Finance department");
    expect(refused.pending.prompt).toMatch(/HR refuses while active units sit under it, people are placed in it/);
    expect(refused.done.state).toBe("failed");
    expect(refused.done.message).toBe(
      "Nexora did not deactivate DEPT-001: Move active children and employee assignments before deactivating this unit.",
    );
    const removed = await run(maker, "remove the Audit department");
    expect(removed.done.message).toBe("Deactivated department DEPT-002 Audit.");
    expect(units.find((unit) => unit.code === "DEPT-002")?.status).toBe("inactive");
  });

  it("deactivates an older grade without a level, and says plainly HR can't change it", async () => {
    const { hr, masters, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const change = await say(maker, "edit the job grade GRD-002", ["Name", "Older Grade"]);
    const shown = action(change.answer);
    expect(JSON.stringify(shown)).toContain(
      "HR keeps no level, currency or pay band for GRD-002 (an older grade), so it can't be changed from the chat or HR's Job Grades screen.",
    );
    const removed = await run(maker, "delete job grade GRD-002");
    expect(removed.pending.summary).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "Level", value: "Not set (an older grade)" })]),
    );
    expect(removed.done.message).toBe("Deactivated job grade GRD-002 Old Grade.");
    expect(masters.find((entry) => entry.code === "GRD-002")?.status).toBe("inactive");
    expect(calls).toEqual(["status grd-old inactive"]);
  });

  it("names records it can't find and refuses without HR's permission", async () => {
    const { hr } = fakeHr();
    expect(help((await say(runtimeFor(hr), "deactivate designation Nobody")).answer).message).toBe(
      'I couldn\'t find exactly one designation "Nobody". Use its code, such as DSG-001, or its exact name; you can see them in HR › Organisation & Masters › Designations.',
    );
    const reader = runtimeFor(hr, actor(["hr.master.read", "hr.organization.read"]));
    expect(help((await say(reader, "add a designation")).answer).message).toBe(
      "You don't have permission to create designations in this company, so I can't do this for you. Ask an administrator for access.",
    );
    expect(help((await say(reader, "remove the Audit department")).answer).message).toMatch(
      /^You don't have permission to deactivate departments/,
    );
  });
});
