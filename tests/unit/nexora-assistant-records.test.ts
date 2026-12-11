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
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H5): an employee's own record from the chat — a draft's details, their contacts
 * and emergency contacts, and their previous employment — through HR's own methods.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4c";
const permissions = [
  "hr.employee.read",
  "hr.employee.update",
  "hr.employee.submit",
  "hr.employee_contact.manage",
  "hr.employee_emergency_contact.manage",
];
const actor = (granted = permissions): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "maker", permissions: granted },
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

type Contact = {
  id: string;
  employee_id: string;
  code: string | null;
  channel: "email" | "phone";
  contact_usage: "work" | "personal" | "other";
  contact_value: string;
  label: string;
  is_primary: boolean;
  effective_from: string;
  created_at: string;
  active: boolean;
};
type Emergency = {
  id: string;
  employee_id: string;
  code: string | null;
  name: string;
  relationship: string;
  phone: string;
  email: string;
  priority: number;
  is_primary: boolean;
  effective_from: string;
  created_at: string;
  active: boolean;
};
type History = {
  id: string;
  employee_id: string;
  code: string | null;
  company_name: string;
  job_title: string;
  start_on: string;
  end_on: string | null;
  skills: string[];
  last_salary: string | null;
  salary_currency: string | null;
  responsibilities: string;
  reason_for_leaving: string;
  created_at: string;
  updated_at: string;
  active: boolean;
};

/** HR in memory: one draft and one hired employee, with their contacts, emergency contacts and history. */
function fakeHr() {
  const draft = {
    id: "d-30",
    employee_number: "EMP-030",
    display_name: "Hina Ali",
    status: "draft",
    joined_on: "2027-01-04",
    company_id: company,
    first_name: "Hina",
    middle_name: "",
    last_name: "Ali",
    preferred_name: "",
    work_email: "hina.ali@example.com",
    phone: "",
    location_id: "north",
    location: "North",
    project_id: "lhr",
    project: "Lahore Project",
  };
  const hired = {
    id: "e-12",
    employee_number: "EMP-012",
    display_name: "Ali Raza",
    status: "active",
    joined_on: "2025-12-01",
    company_id: company,
  };
  const units = [
    { id: "north", parent_id: company, type: "division", code: "LCN-001", name: "North", status: "active" },
    { id: "south", parent_id: company, type: "division", code: "LCN-002", name: "South", status: "active" },
    { id: "lhr", parent_id: "north", type: "branch", code: "PRJ-001", name: "Lahore Project", status: "active" },
    { id: "khi", parent_id: "south", type: "branch", code: "PRJ-002", name: "Karachi Project", status: "active" },
  ];
  const contacts: Contact[] = [
    {
      id: "c-1",
      employee_id: "e-12",
      code: "CON-001",
      channel: "email",
      contact_usage: "work",
      contact_value: "ali.raza@example.com",
      label: "",
      is_primary: true,
      effective_from: "2025-12-01",
      created_at: "2025-12-01T00:00:00.000Z",
      active: true,
    },
  ];
  const emergency: Emergency[] = [
    {
      id: "x-1",
      employee_id: "e-12",
      code: "EMC-001",
      name: "Sana Raza",
      relationship: "Spouse",
      phone: "+92 300 1111111",
      email: "",
      priority: 1,
      is_primary: true,
      effective_from: "2025-12-01",
      created_at: "2025-12-01T00:00:00.000Z",
      active: true,
    },
  ];
  const history: History[] = [];
  const calls: string[] = [];
  let next = 1;
  const needs = (context: BankingActorContext, permission: string) => {
    if (!context.actor.permissions.includes(permission)) throw fail(403, "You are not permitted to do this.");
  };
  const result = (id: string, employee: string) => ({
    id,
    employee_id: employee,
    audit_event_id: `a-${id}`,
    replayed: false,
  });
  const visible = <T extends { active: boolean }>(rows: T[], employee: string) =>
    rows
      .filter((row) => row.active && (row as unknown as { employee_id: string }).employee_id === employee)
      .map((row) => {
        const { active, ...rest } = row;
        void active;
        return rest;
      });
  const hr = {
    async listEmployeeDrafts(_context: BankingActorContext, query: { search?: string }) {
      const match =
        !query.search ||
        `${draft.employee_number} ${draft.display_name}`.toLowerCase().includes(query.search.toLowerCase());
      return { items: draft.status === "draft" && match ? [draft] : [] };
    },
    async listEmployees(_context: BankingActorContext, query: { search?: string }) {
      const match =
        !query.search ||
        `${hired.employee_number} ${hired.display_name}`.toLowerCase().includes(query.search.toLowerCase());
      return { items: match ? [hired] : [] };
    },
    async getEmployeeDraft(_context: BankingActorContext, id: string) {
      if (id !== draft.id) throw fail(404, "Not a draft.");
      return { ...draft };
    },
    async getEmployee(_context: BankingActorContext, id: string) {
      if (id !== hired.id) throw fail(404, "Employee was not found.");
      return {
        ...hired,
        designation: "Officer",
        department: "Finance",
        branch: "Lahore Project",
        reporting_manager: null,
      };
    },
    async listOrganizationUnits() {
      return { items: units };
    },
    async updateEmployeeDraft(context: BankingActorContext, id: string, input: Record<string, unknown>) {
      needs(context, "hr.employee.update");
      calls.push(`draft ${JSON.stringify(input)}`);
      if (id !== draft.id) throw fail(409, "Only a draft can be changed.");
      // HR's rule: the project must sit under the draft's location, as changed.
      const location = input.location_id === undefined ? draft.location_id : (input.location_id as string | null);
      const project = input.project_id === undefined ? draft.project_id : (input.project_id as string | null);
      if (project && units.find((unit) => unit.id === project)?.parent_id !== location)
        throw fail(409, "Choose a project under the draft's location.");
      Object.assign(draft, input);
      draft.display_name = `${draft.first_name} ${draft.last_name}`;
      return { id, employee_number: draft.employee_number, status: "draft", replayed: false };
    },
    async listEmployeeContacts(_context: BankingActorContext, employee: string) {
      return { items: visible(contacts, employee) };
    },
    async createEmployeeContact(context: BankingActorContext, employee: string, input: Record<string, unknown>) {
      needs(context, "hr.employee_contact.manage");
      calls.push(`contact ${JSON.stringify(input)}`);
      const id = `c-${++next}`;
      contacts.push({
        id,
        employee_id: employee,
        code: `CON-00${next}`,
        channel: input.channel as Contact["channel"],
        contact_usage: input.contact_usage as Contact["contact_usage"],
        contact_value: String(input.contact_value),
        label: String(input.label ?? ""),
        is_primary: Boolean(input.is_primary),
        effective_from: "2026-12-04",
        created_at: "2026-12-04T00:00:00.000Z",
        active: true,
      });
      return result(id, employee);
    },
    async updateEmployeeContact(
      context: BankingActorContext,
      employee: string,
      id: string,
      input: Record<string, unknown>,
    ) {
      needs(context, "hr.employee_contact.manage");
      calls.push(`contact ${id} ${JSON.stringify(input)}`);
      const row = contacts.find((entry) => entry.id === id && entry.active)!;
      row.active = false;
      const replaced = { ...row, id: `c-${++next}`, contact_value: String(input.contact_value), active: true };
      contacts.push(replaced);
      return result(replaced.id, employee);
    },
    async removeEmployeeContact(context: BankingActorContext, employee: string, id: string, input: { reason: string }) {
      needs(context, "hr.employee_contact.manage");
      calls.push(`remove-contact ${id} ${input.reason}`);
      contacts.find((entry) => entry.id === id)!.active = false;
      return result(id, employee);
    },
    async listEmployeeEmergencyContacts(_context: BankingActorContext, employee: string) {
      return { items: visible(emergency, employee) };
    },
    async updateEmployeeEmergencyContact(
      context: BankingActorContext,
      employee: string,
      id: string,
      input: Record<string, unknown>,
    ) {
      needs(context, "hr.employee_emergency_contact.manage");
      calls.push(`emergency ${id} ${JSON.stringify(input)}`);
      const row = emergency.find((entry) => entry.id === id && entry.active)!;
      row.active = false;
      const replaced = {
        ...row,
        id: `x-${++next}`,
        name: String(input.name),
        relationship: String(input.relationship),
        phone: String(input.phone),
        email: String(input.email ?? ""),
        active: true,
      };
      emergency.push(replaced);
      return result(replaced.id, employee);
    },
    async removeEmployeeEmergencyContact(context: BankingActorContext, employee: string, id: string) {
      needs(context, "hr.employee_emergency_contact.manage");
      calls.push(`remove-emergency ${id}`);
      emergency.find((entry) => entry.id === id)!.active = false;
      return result(id, employee);
    },
    async listEmployeeEmploymentHistory(_context: BankingActorContext, employee: string) {
      return { items: visible(history, employee) };
    },
    async saveEmployeeEmploymentHistory(
      context: BankingActorContext,
      employee: string,
      _id: string | undefined,
      input: Record<string, unknown>,
    ) {
      needs(context, "hr.employee.update");
      calls.push(`history ${JSON.stringify(input)}`);
      const id = `h-${++next}`;
      history.push({
        id,
        employee_id: employee,
        code: null,
        company_name: String(input.company_name),
        job_title: String(input.job_title),
        start_on: String(input.start_on),
        end_on: (input.end_on as string | undefined) ?? null,
        skills: [],
        last_salary: (input.last_salary as string | undefined) ?? null,
        salary_currency: (input.salary_currency as string | undefined) ?? null,
        responsibilities: String(input.responsibilities),
        reason_for_leaving: String(input.reason_for_leaving),
        created_at: "2026-12-04T00:00:00.000Z",
        updated_at: "2026-12-04T00:00:00.000Z",
        active: true,
      });
      return result(id, employee);
    },
    async removeEmployeeEmploymentHistory(context: BankingActorContext, employee: string, id: string) {
      needs(context, "hr.employee.update");
      calls.push(`remove-history ${id}`);
      history.find((entry) => entry.id === id)!.active = false;
      return result(id, employee);
    },
  };
  return { hr, draft, contacts, emergency, history, calls };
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
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = matchStepRequest(text);
  if (!found || !("definition" in found)) throw new Error(`Not recognised: ${text}`);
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
  expect(pending.state).toBe("awaiting_confirmation");
  return { ...started, pending, done: await confirmAction(runtime, started.definition, pending.id, pending.version) };
}

describe("employee record phrasing (H5)", () => {
  it.each([
    ["Edit the draft EMP-030", "employee.update", "EMP-030", undefined],
    ["update employee EMP-030", "employee.update", "EMP-030", undefined],
    ["change the phone of EMP-030 to +92 321 5550000", "employee.update", "EMP-030", { phone: "+92 321 5550000" }],
    ["change the joining date of Hina Ali to 11 Jan 2027", "employee.update", "Hina Ali", { joined_on: "11 Jan 2027" }],
    ["fix the last name of EMP-030", "employee.update", "EMP-030", undefined],
    ["Add a contact for EMP-012", "employee.add-contact", "EMP-012", undefined],
    [
      "add a personal phone number for EMP-012",
      "employee.add-contact",
      "EMP-012",
      { channel: "phone", contact_usage: "personal" },
    ],
    ["add a phone number for EMP-012", "employee.add-contact", "EMP-012", { channel: "phone" }],
    ["add a work email for Ali Raza", "employee.add-contact", "Ali Raza", { channel: "email", contact_usage: "work" }],
    ["change the contact of EMP-012", "employee.change-contact", "EMP-012", undefined],
    ["remove a contact of EMP-012 because it is old", "employee.remove-contact", "EMP-012", { reason: "it is old" }],
    ["update the emergency contact of EMP-012", "employee.change-emergency-contact", "EMP-012", undefined],
    ["delete the emergency contact for Ali Raza", "employee.remove-emergency-contact", "Ali Raza", undefined],
    ["Add previous employment for EMP-012", "employee.add-history", "EMP-012", undefined],
    ["add work experience to Ali Raza", "employee.add-history", "Ali Raza", undefined],
    ["remove a previous job of EMP-012", "employee.remove-history", "EMP-012", undefined],
    ["add emergency contact for EMP-012", "employee.emergency-contact", "EMP-012", undefined],
  ])("%s → %s", (text, id, identifier, fields) => {
    const matched = matchStepRequest(text);
    expect(matched && "definition" in matched ? matched.definition.id : matched).toBe(id);
    expect(matched && "request" in matched ? matched.request.identifier : undefined).toBe(identifier);
    expect(matched && "request" in matched ? matched.request.fields : undefined).toEqual(fields);
  });

  it("keeps the record private, and leaves customers' and suppliers' contacts alone", () => {
    for (const text of [
      "change the phone of EMP-030",
      "add a contact for Ali Raza",
      "add previous employment for Ali Raza",
      "what is the email of Ali Raza",
      "edit the draft of Hina Ali",
    ])
      expect(aboutPeople(text), text).toBe(true);
    for (const text of ["what is the email of customer CUS-001", "phone number of the supplier SUP-004"])
      expect(aboutPeople(text), text).toBe(false);
    for (const definition of actionDefinitions.filter((entry) =>
      /^employee\.(?:update|add-contact|change-contact|remove-contact|change-emergency-contact|remove-emergency-contact|add-history|remove-history)$/.test(
        entry.id,
      ),
    ))
      expect(definition.private, definition.id).toBe(true);
    expect(matchStepRequest("update customer CUS-001")).toBeUndefined();
  });
});

describe("a draft's details (H5)", () => {
  it("changes a stated detail and offers the next hiring step", async () => {
    const { hr, draft, calls } = fakeHr();
    const made = await run(runtimeFor(hr), "change the phone of EMP-030 to +92 321 5550000");
    expect(made.pending.summary).toEqual([
      expect.objectContaining({ field: "Phone", before: "—", value: "+92 321 5550000" }),
    ]);
    expect(made.done.state).toBe("completed");
    expect(made.done.message).toBe("Updated employee draft EMP-030 Hina Ali.");
    expect(made.done.offers?.map((offer) => offer.value)).toContain("submit employee EMP-030");
    expect(JSON.parse(calls[0]!.replace(/^draft /, ""))).toEqual({ phone: "+92 321 5550000" });
    expect(draft.phone).toBe("+92 321 5550000");
  });

  it("asks which detail when none is stated, and moves the project within the location", async () => {
    const { hr, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const choosing = action((await say(maker, "Edit the draft EMP-030")).answer);
    expect(choosing.state).toBe("collecting");
    const made = await run(maker, "Edit the draft EMP-030", ["Location", "South"]);
    expect(made.done.state).toBe("failed");
    expect(made.done.message).toMatch(/Choose a project under the draft's location/);
    const both = await say(maker, "Edit the draft EMP-030", ["Location", "South", "Project", "Karachi Project"]);
    const pending = action(both.answer);
    const done = await confirmAction(maker, both.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(JSON.parse(calls.at(-1)!.replace(/^draft /, ""))).toEqual({ location_id: "south", project_id: "khi" });
  });

  it("explains that a hired employee's profile isn't edited here", async () => {
    const { hr } = fakeHr();
    expect(help((await say(runtimeFor(hr), "update employee EMP-012")).answer).message).toBe(
      'Only a draft can be edited from the chat, and EMP-012 · Ali Raza is hired and active. HR keeps a submitted profile as it was approved; their contacts, emergency contacts and previous employment can still be changed (ask "add a contact for EMP-012").',
    );
  });

  it("won't clear the work email", async () => {
    const { hr } = fakeHr();
    const started = await say(runtimeFor(hr), "Edit the draft EMP-030", ["Work email", "skip"]);
    expect(JSON.stringify(action(started.answer))).toContain("HR needs a work email address on a draft");
  });
});

describe("contacts, emergency contacts and previous employment (H5)", () => {
  it("adds a contact, the first of its kind being the main one, and checks HR saved it", async () => {
    const { hr, contacts, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const asked = action((await say(maker, "add a phone number for EMP-012")).answer);
    expect(asked.prompt).toBe("Is it for work, personal or other use?");
    const bad = action((await say(maker, "add a personal phone number for EMP-012", ["not a number"])).answer);
    expect(bad.note ?? bad.prompt).toMatch(/Enter a phone number such as \+92 300 1234567/);
    const made = await run(maker, "add a personal phone number for EMP-012", ["+92 300 2223333", "Home"]);
    expect(made.done.state).toBe("completed");
    expect(made.done.message).toBe("Contact added for employee EMP-012 Ali Raza.");
    expect(JSON.parse(calls[0]!.replace(/^contact /, ""))).toEqual({
      channel: "phone",
      contact_usage: "personal",
      contact_value: "+92 300 2223333",
      label: "Home",
      is_primary: true,
    });
    expect(contacts.filter((entry) => entry.active)).toHaveLength(2);
  });

  it("changes and removes a contact chosen from the employee's own list", async () => {
    const { hr, contacts, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const asked = action((await say(maker, "change the contact of EMP-012")).answer);
    expect(asked.choices?.map((choice) => choice.label)).toEqual(["ali.raza@example.com · Work email (main)"]);
    const changed = await run(maker, "change the contact of EMP-012", ["1", "ali.r@example.com"]);
    expect(changed.done.message).toBe("Contact changed for employee EMP-012 Ali Raza.");
    expect(JSON.parse(calls[0]!.replace(/^contact c-1 /, ""))).toMatchObject({
      channel: "email",
      contact_usage: "work",
      contact_value: "ali.r@example.com",
      is_primary: true,
    });
    const removed = await run(maker, "remove a contact of EMP-012 because it is old", ["1"]);
    expect(removed.pending.prompt).toMatch(/HR closes the contact and keeps its history/);
    expect(removed.done.message).toBe("Contact removed for employee EMP-012 Ali Raza.");
    expect(contacts.filter((entry) => entry.active)).toEqual([]);
    expect(calls.at(-1)).toMatch(/^remove-contact c-\d+ it is old$/);
  });

  it("changes an emergency contact's phone, keeping the rest, and removes it", async () => {
    const { hr, emergency, calls } = fakeHr();
    const maker = runtimeFor(hr);
    const nothing = await say(maker, "update the emergency contact of EMP-012", ["1", "skip", "skip", "skip", "skip"]);
    expect(JSON.stringify(action(nothing.answer))).toContain("Nothing would change: give at least one new detail.");
    const made = await run(maker, "update the emergency contact of EMP-012", [
      "1",
      "skip",
      "skip",
      "+92 333 4445555",
      "skip",
    ]);
    expect(made.done.message).toBe("Emergency contact changed for employee EMP-012 Ali Raza.");
    expect(JSON.parse(calls[0]!.replace(/^emergency x-1 /, ""))).toEqual({
      name: "Sana Raza",
      relationship: "Spouse",
      phone: "+92 333 4445555",
      priority: 1,
      is_primary: true,
    });
    const removed = await run(maker, "delete the emergency contact for Ali Raza", ["1", "skip"]);
    expect(removed.done.message).toBe("Emergency contact removed for employee EMP-012 Ali Raza.");
    expect(emergency.filter((entry) => entry.active)).toEqual([]);
  });

  it("adds previous employment with its salary and currency, checks the dates, and removes it", async () => {
    const { hr, history, calls } = fakeHr();
    const maker = runtimeFor(hr);
    // Nothing to remove yet: said before anything is asked.
    expect(help((await say(maker, "remove a previous job of EMP-012")).answer).message).toBe(
      'EMP-012 · Ali Raza has no previous employment on record. To add one, ask "add previous employment for EMP-012".',
    );
    expect(help((await say(maker, "change the contact of EMP-030")).answer).message).toBe(
      'EMP-030 · Hina Ali has no contacts on record. To add one, ask "add a contact for EMP-030".',
    );
    const backwards = await say(maker, "Add previous employment for EMP-012", [
      "Lahore Traders",
      "Accountant",
      "1 Mar 2023",
      "1 Jan 2022",
      "skip",
      "skip",
      "skip",
    ]);
    expect(JSON.stringify(action(backwards.answer))).toContain(
      "The date they left can't be before the date they started.",
    );
    const made = await run(maker, "Add previous employment for EMP-012", [
      "Lahore Traders",
      "Accountant",
      "1 Mar 2023",
      "30 Nov 2025",
      "85,000",
      "pkr",
      "Ledgers and payables",
      "Better role",
    ]);
    expect(made.done.message).toBe("Previous employment added for employee EMP-012 Ali Raza.");
    expect(JSON.parse(calls[0]!.replace(/^history /, ""))).toEqual({
      company_name: "Lahore Traders",
      job_title: "Accountant",
      start_on: "2023-03-01",
      end_on: "2025-11-30",
      skills: [],
      last_salary: "85000",
      salary_currency: "PKR",
      responsibilities: "Ledgers and payables",
      reason_for_leaving: "Better role",
    });
    const asked = action((await say(maker, "remove a previous job of EMP-012")).answer);
    expect(asked.choices?.map((choice) => choice.label)).toEqual([
      "Lahore Traders · Accountant · 1 Mar 2023–30 Nov 2025",
    ]);
    const removed = await run(maker, "remove a previous job of EMP-012", ["1", "skip"]);
    expect(removed.done.message).toBe("Previous employment removed for employee EMP-012 Ali Raza.");
    expect(history.filter((entry) => entry.active)).toEqual([]);
  });

  it("refuses without HR's permission for contacts", async () => {
    const { hr } = fakeHr();
    const reader = runtimeFor(hr, actor(["hr.employee.read"]));
    expect(help((await say(reader, "Add a contact for EMP-012")).answer).message).toMatch(/^You don't have permission/);
  });
});
