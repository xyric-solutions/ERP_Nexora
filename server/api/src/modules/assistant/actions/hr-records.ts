import { randomUUID } from "node:crypto";
import {
  createHrEmployeeContactRequestSchema,
  createHrEmployeeDraftRequestSchema,
  createHrEmployeeEmergencyContactRequestSchema,
  hrEmployeeEmploymentHistoryRequestSchema,
  removeHrEmployeeRecordRequestSchema,
  updateHrEmployeeDraftRequestSchema,
  type HrEmployeeDraftDetail,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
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
  type FieldValue,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import {
  decisionReason,
  employeeReadBack,
  employeeStep,
  findPerson,
  hiredStages,
  hiringOf,
  hr,
  knownDates,
  missingEmployee,
  reasonText,
  stagePhrases,
  tolerant,
  unitsOf,
} from "./hr-hire.js";

/**
 * An employee's own record from the chat (assistant plan, Phase H, H5): a draft's details,
 * their contacts and emergency contacts, and their previous employment — each through HR's
 * own repository methods, which check permission, company scope and the record's state.
 * Removing a contact, emergency contact or previous job closes it: HR keeps its history.
 * Everything here is personal data: private, never sent to Gemini.
 */

/** The states HR keeps a person's record in, before and after hiring. */
const recordStages = ["draft", "pending_approval", "approved", "placed", "hire_pending", ...hiredStages];

/** The employee, as a hidden answer, so a question can list their contacts. */
const withEmployee = (target: ActionTarget): FieldValues => ({
  ...knownDates(target),
  _employee: { value: target.id, display: target.code },
});
const employeeOf = (scope: FieldScope) => scope.values._employee?.value ?? "";

/** Reads the employee back and checks the change itself, by the record id the step returned ("employee::record"). */
function checkedReadBack(check: (action: ActionContext, employee: string, record: string) => Promise<string>) {
  return async (action: ActionContext, id: string): Promise<ReadBack> => {
    const [employee, record = ""] = id.split("::") as [string, string?];
    const back = await employeeReadBack(action, employee);
    return { ...back, facts: { ...back.facts, saved: await check(action, employee, record) } };
  };
}
const saved = () => ({ saved: "yes" });
/** A change or removal needs something to choose: said before asking, with how to add one. */
const needsOne =
  (what: string, list: (action: ActionContext, employee: string) => Promise<unknown[]>, add: string) =>
  async (action: ActionContext, target: ActionTarget) =>
    (await list(action, target.id)).length
      ? undefined
      : `${target.code} · ${target.name} has no ${what} on record. To add one, ask "${add} ${target.code}".`;

// ——— A draft's details ———

const draftShape = createHrEmployeeDraftRequestSchema.shape;
const projectChoices = async (action: ActionContext, search: string, scope: FieldScope): Promise<RecordChoice[]> => {
  const all = await unitsOf(action);
  const location = scope.values.location_id?.value;
  const parents = new Map(all.map((unit) => [unit.id, unit.parent_id]));
  return all
    .filter((unit) => unit.type === "branch" && unit.status === "active")
    .filter((unit) => !location || parents.get(unit.id) === location)
    .filter((unit) => !search || `${unit.code} ${unit.name}`.toLowerCase().includes(search.toLowerCase()))
    .map((unit) => ({ value: unit.id, code: unit.code, name: unit.name, label: `${unit.code} · ${unit.name}` }));
};
const draftFields: readonly ActionField[] = [
  textField("first_name", "First name", "What is the first name?", draftShape.first_name, { required: true }),
  textField("middle_name", "Middle name", "Middle name? Skip to clear it.", draftShape.middle_name.unwrap()),
  textField("last_name", "Last name", "What is the last name?", draftShape.last_name, { required: true }),
  textField(
    "preferred_name",
    "Preferred name",
    "Preferred name? Skip to clear it.",
    draftShape.preferred_name.unwrap(),
  ),
  { ...dateField("joined_on", "Joining date", "When do they join?"), required: true },
  textField("work_email", "Work email", "What is their work email address?", draftShape.work_email.unwrap(), {
    hint: "Enter a valid email address, such as ali.raza@company.example.",
  }),
  textField("phone", "Phone", "What is their phone number? Skip to clear it.", draftShape.phone.unwrap()),
  recordField(
    "location_id",
    "Location",
    "Which location (division) do they work at? Skip to clear it.",
    async (action, search) =>
      (await unitsOf(action))
        .filter((unit) => unit.type === "division" && unit.status === "active")
        .filter((unit) => !search || `${unit.code} ${unit.name}`.toLowerCase().includes(search.toLowerCase()))
        .map((unit) => ({ value: unit.id, code: unit.code, name: unit.name, label: `${unit.code} · ${unit.name}` })),
    { noun: "location", required: false, skipped: "None" },
  ),
  recordField("project_id", "Project", "Which project (branch)? Skip to clear it.", projectChoices, {
    noun: "project",
    required: false,
    skipped: "None",
  }),
];

async function loadDraft(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const person = await findPerson(action, identifier);
  if (!person) return undefined;
  const hiring = await hiringOf(action, person);
  const draft =
    hiring.stage === "draft" ? await tolerant(() => hr(action).getEmployeeDraft(action.context, person.id)) : undefined;
  const text = (value: string | null | undefined): FieldValue | null => (value ? { value, display: value } : null);
  const unit = (id: string | null | undefined, name: string | null | undefined): FieldValue | null =>
    id ? { value: id, display: name ?? id } : null;
  return {
    id: person.id,
    code: person.number,
    name: person.name,
    version: 1,
    state: hiring.stage,
    record: { hiring, draft },
    values: draft
      ? {
          first_name: text(draft.first_name),
          middle_name: text(draft.middle_name),
          last_name: text(draft.last_name),
          preferred_name: text(draft.preferred_name),
          joined_on: { value: draft.joined_on, display: readableDate(draft.joined_on) },
          work_email: text(draft.work_email),
          phone: text(draft.phone),
          location_id: unit(draft.location_id, draft.location),
          project_id: unit(draft.project_id, draft.project),
        }
      : {},
  };
}

const draftEdit: ActionDefinition = {
  id: "employee.update",
  mode: "update",
  record: "employee",
  noun: "employee draft",
  label: "Change employee draft",
  permissions: ["hr.employee.read", "hr.employee.update"],
  private: true,
  available: (sources) => Boolean(sources.people),
  fields: draftFields,
  load: loadDraft,
  missing: missingEmployee,
  async ready(_action, target) {
    if (target.state === "draft") return undefined;
    return `Only a draft can be edited from the chat, and ${target.code} · ${target.name} ${stagePhrases[target.state ?? ""] ?? `is ${target.state}`}. HR keeps a submitted profile as it was approved; their contacts, emergency contacts and previous employment can still be changed (ask "add a contact for ${target.code}").`;
  },
  problem: (values) =>
    "work_email" in values && !values.work_email
      ? "HR needs a work email address on a draft: give the new one instead of clearing it."
      : undefined,
  async execute(action, values, key, target) {
    const text = (field: string) => (field in values ? { [field]: valueOf(values, field) ?? "" } : {});
    const unit = (field: string) => (field in values ? { [field]: valueOf(values, field) ?? null } : {});
    const input = updateHrEmployeeDraftRequestSchema.parse({
      ...text("first_name"),
      ...text("middle_name"),
      ...text("last_name"),
      ...text("preferred_name"),
      ...("joined_on" in values ? { joined_on: valueOf(values, "joined_on") } : {}),
      ...("work_email" in values && values.work_email ? { work_email: values.work_email.value } : {}),
      ...text("phone"),
      ...unit("location_id"),
      ...unit("project_id"),
    });
    await hr(action).updateEmployeeDraft(action.context, target!.id, input, key, randomUUID());
    return { id: target!.id };
  },
  async readBack(action, id) {
    const back = await employeeReadBack(action, id);
    const draft = (await tolerant(() => hr(action).getEmployeeDraft(action.context, id))) as
      HrEmployeeDraftDetail | undefined;
    return {
      ...back,
      facts: {
        ...back.facts,
        ...(draft
          ? {
              first_name: draft.first_name,
              middle_name: draft.middle_name,
              last_name: draft.last_name,
              preferred_name: draft.preferred_name,
              joined_on: draft.joined_on,
              work_email: draft.work_email ?? "",
              phone: draft.phone,
              location_id: draft.location_id ?? "",
              project_id: draft.project_id ?? "",
            }
          : {}),
      },
    };
  },
  // Every changed detail must read back as entered.
  expect: (values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value?.value ?? ""])),
  notice: "Only the details shown change; HR records who changed the draft.",
};

// ——— Contacts ———

const channels = [
  { label: "Email", value: "email" },
  { label: "Phone", value: "phone" },
];
const usages = [
  { label: "Work", value: "work" },
  { label: "Personal", value: "personal" },
  { label: "Other", value: "other" },
];
const labelOf = (choices: readonly { label: string; value: string }[], value: string) =>
  choices.find((choice) => choice.value === value)?.label ?? value;

async function contactsOf(action: ActionContext, employee: string) {
  return (await tolerant(() => hr(action).listEmployeeContacts(action.context, employee)))?.items ?? [];
}
const contactField = recordField(
  "contact",
  "Contact",
  "Which contact?",
  async (action, search, scope) =>
    (await contactsOf(action, employeeOf(scope)))
      .filter(
        (item) => !search || `${item.code ?? ""} ${item.contact_value}`.toLowerCase().includes(search.toLowerCase()),
      )
      .map((item) => ({
        value: item.id,
        code: item.code ?? item.contact_value,
        name: item.contact_value,
        label: `${item.contact_value} · ${labelOf(usages, item.contact_usage)} ${item.channel}${item.is_primary ? " (main)" : ""}`,
        meta: { channel: item.channel },
      })),
  { noun: "contact" },
);
/** A phone, or an email address checked as HR checks it. */
const contactValueField = (prompt: string): ActionField => ({
  key: "contact_value",
  label: "Contact",
  prompt,
  required: true,
  async parse(text, _action, scope) {
    const value = text.trim();
    const channel = scope.values.channel?.value ?? scope.values.contact?.meta?.channel;
    if (!value || value.length > 320) return { error: "Enter the email address or phone number." };
    if (channel === "email" && !z.string().email().safeParse(value).success)
      return { error: "Enter a valid email address, such as ali.raza@example.com." };
    if (channel === "phone" && !/^[+\d][\d\s()-]{5,39}$/.test(value))
      return { error: "Enter a phone number such as +92 300 1234567." };
    return { value, display: value };
  },
});

const contactSteps: ActionDefinition[] = [
  employeeStep("add-contact", {
    label: "Add a contact",
    done: "Contact added for",
    verbs: ["add a contact for"],
    from: recordStages,
    permissions: ["hr.employee_contact.manage"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    fields: [
      choiceField("channel", "Channel", "Is it an email address or a phone number?", async () => channels),
      choiceField("contact_usage", "Use", "Is it for work, personal or other use?", async () => usages),
      contactValueField("What is it?"),
      {
        ...textField(
          "label",
          "Label",
          "Any label for it (such as Office or Home)? Skip if none.",
          z.string().trim().max(100),
        ),
        skipped: "None",
      },
    ],
    run: async (action, target, values, key) => {
      const existing = await contactsOf(action, target.id);
      const channel = valueOf(values, "channel")!;
      const usage = valueOf(values, "contact_usage")!;
      const result = await hr(action).createEmployeeContact(
        action.context,
        target.id,
        createHrEmployeeContactRequestSchema.parse({
          channel,
          contact_usage: usage,
          contact_value: valueOf(values, "contact_value"),
          ...(values.label ? { label: values.label.value } : {}),
          // The first of its kind is their main one, as on HR's screen.
          is_primary: !existing.some((item) => item.channel === channel && item.contact_usage === usage),
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${result.id}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await contactsOf(action, employee)).some((item) => item.id === record) ? "yes" : "no",
    ),
  }),
  employeeStep("change-contact", {
    label: "Change a contact",
    done: "Contact changed for",
    verbs: ["change a contact of"],
    from: recordStages,
    permissions: ["hr.employee_contact.manage"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    ready: (action, target) => needsOne("contacts", contactsOf, "add a contact for")(action, target),
    fields: [contactField, contactValueField("What should it be now?")],
    problem: (values) =>
      values.contact && values.contact_value && values.contact.display.startsWith(`${values.contact_value.value} · `)
        ? "That is what it is now: give the new value."
        : undefined,
    run: async (action, target, values, key) => {
      const current = (await contactsOf(action, target.id)).find((item) => item.id === valueOf(values, "contact"));
      if (!current) throw Object.assign(new Error("That contact was removed meanwhile."), { status: 409 });
      const result = await hr(action).updateEmployeeContact(
        action.context,
        target.id,
        current.id,
        createHrEmployeeContactRequestSchema.parse({
          channel: current.channel,
          contact_usage: current.contact_usage,
          contact_value: valueOf(values, "contact_value"),
          ...(current.label ? { label: current.label } : {}),
          is_primary: current.is_primary,
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${result.id}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await contactsOf(action, employee)).some((item) => item.id === record) ? "yes" : "no",
    ),
  }),
  employeeStep("remove-contact", {
    label: "Remove a contact",
    done: "Contact removed for",
    verbs: ["remove a contact of"],
    from: recordStages,
    permissions: ["hr.employee_contact.manage"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    ready: (action, target) => needsOne("contacts", contactsOf, "add a contact for")(action, target),
    fields: [contactField, decisionReason("Why is it removed? Skip if you'd rather not say.", false)],
    notice: "HR closes the contact and keeps its history.",
    run: async (action, target, values, key) => {
      await hr(action).removeEmployeeContact(
        action.context,
        target.id,
        valueOf(values, "contact")!,
        removeHrEmployeeRecordRequestSchema.parse({ reason: valueOf(values, "reason") ?? "" }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${valueOf(values, "contact")}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await contactsOf(action, employee)).some((item) => item.id === record) ? "no" : "yes",
    ),
  }),
];

// ——— Emergency contacts (adding one is HR's hire-chain step in hr-hire.ts) ———

async function emergencyOf(action: ActionContext, employee: string) {
  return (await tolerant(() => hr(action).listEmployeeEmergencyContacts(action.context, employee)))?.items ?? [];
}
const emergencyField = recordField(
  "emergency",
  "Emergency contact",
  "Which emergency contact?",
  async (action, search, scope) =>
    (await emergencyOf(action, employeeOf(scope)))
      .filter((item) => !search || `${item.code ?? ""} ${item.name}`.toLowerCase().includes(search.toLowerCase()))
      .map((item) => ({
        value: item.id,
        code: item.code ?? item.name,
        name: item.name,
        label: `${item.name} · ${item.relationship} · ${item.phone}`,
      })),
  { noun: "emergency contact" },
);
const keep = (field: ActionField): ActionField => ({ ...field, required: false, skipped: "Unchanged" });

const emergencySteps: ActionDefinition[] = [
  employeeStep("change-emergency-contact", {
    label: "Change an emergency contact",
    done: "Emergency contact changed for",
    verbs: ["change an emergency contact of"],
    from: recordStages,
    permissions: ["hr.employee_emergency_contact.manage"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    ready: (action, target) => needsOne("emergency contacts", emergencyOf, "add emergency contact for")(action, target),
    fields: [
      emergencyField,
      keep(textField("contact_name", "Name", "Their new name? Skip to keep it.", z.string().trim().min(1).max(160))),
      keep(
        textField(
          "relationship",
          "Relationship",
          "Their relationship? Skip to keep it.",
          z.string().trim().min(1).max(80),
        ),
      ),
      keep(
        textField(
          "contact_phone",
          "Phone",
          "Their new phone number? Skip to keep it.",
          z.string().trim().min(1).max(40),
        ),
      ),
      keep(
        textField(
          "contact_email",
          "Email",
          "Their new email? Skip to keep it.",
          createHrEmployeeEmergencyContactRequestSchema.shape.email.unwrap(),
          { hint: "Enter a valid email address, or skip." },
        ),
      ),
    ],
    problem: (values) =>
      values.emergency && !["contact_name", "relationship", "contact_phone", "contact_email"].some((key) => values[key])
        ? "Nothing would change: give at least one new detail."
        : undefined,
    run: async (action, target, values, key) => {
      const current = (await emergencyOf(action, target.id)).find((item) => item.id === valueOf(values, "emergency"));
      if (!current) throw Object.assign(new Error("That emergency contact was removed meanwhile."), { status: 409 });
      const email = valueOf(values, "contact_email") ?? current.email;
      const result = await hr(action).updateEmployeeEmergencyContact(
        action.context,
        target.id,
        current.id,
        createHrEmployeeEmergencyContactRequestSchema.parse({
          name: valueOf(values, "contact_name") ?? current.name,
          relationship: valueOf(values, "relationship") ?? current.relationship,
          phone: valueOf(values, "contact_phone") ?? current.phone,
          ...(email ? { email } : {}),
          priority: current.priority,
          is_primary: current.is_primary,
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${result.id}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await emergencyOf(action, employee)).some((item) => item.id === record) ? "yes" : "no",
    ),
  }),
  employeeStep("remove-emergency-contact", {
    label: "Remove an emergency contact",
    done: "Emergency contact removed for",
    verbs: ["remove an emergency contact of"],
    from: recordStages,
    permissions: ["hr.employee_emergency_contact.manage"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    ready: (action, target) => needsOne("emergency contacts", emergencyOf, "add emergency contact for")(action, target),
    fields: [emergencyField, decisionReason("Why is it removed? Skip if you'd rather not say.", false)],
    notice: "HR closes the emergency contact and keeps its history.",
    run: async (action, target, values, key) => {
      await hr(action).removeEmployeeEmergencyContact(
        action.context,
        target.id,
        valueOf(values, "emergency")!,
        removeHrEmployeeRecordRequestSchema.parse({ reason: valueOf(values, "reason") ?? "" }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${valueOf(values, "emergency")}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await emergencyOf(action, employee)).some((item) => item.id === record) ? "no" : "yes",
    ),
  }),
];

// ——— Previous employment ———

async function historyOf(action: ActionContext, employee: string) {
  return (await tolerant(() => hr(action).listEmployeeEmploymentHistory(action.context, employee)))?.items ?? [];
}
const amount = /^\d{1,14}(?:\.\d{1,4})?$/;
const historySteps: ActionDefinition[] = [
  employeeStep("add-history", {
    label: "Add previous employment",
    done: "Previous employment added for",
    verbs: ["add previous employment for"],
    from: recordStages,
    permissions: ["hr.employee.update"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    fields: [
      textField("company_name", "Company", "Which company did they work for?", z.string().trim().min(1).max(200), {
        required: true,
      }),
      textField("job_title", "Job title", "What was their job title there?", z.string().trim().min(1).max(160), {
        required: true,
      }),
      { ...dateField("start_on", "From", "When did they start there?", { notFuture: true }), required: true },
      dateField("end_on", "To", "When did they leave? Skip if they still work there.", {
        notFuture: true,
        required: false,
        skipped: "Still there",
      }),
      {
        key: "last_salary",
        label: "Last salary",
        prompt: "What was their last salary there (amount only)? Skip if you'd rather not record it.",
        required: false,
        skipped: "Not recorded",
        input: "amount",
        async parse(text) {
          const value = text.trim().replace(/,/g, "");
          return amount.test(value) ? { value, display: text.trim() } : { error: "Enter an amount such as 85,000." };
        },
      },
      {
        ...textField(
          "salary_currency",
          "Salary currency",
          "In which currency (such as PKR)?",
          z
            .string()
            .trim()
            .regex(/^[A-Za-z]{3}$/),
          {
            required: true,
            hint: "Enter a three-letter currency code, such as PKR.",
            applies: (scope) => Boolean(scope.values.last_salary),
          },
        ),
      },
      {
        ...textField(
          "responsibilities",
          "Responsibilities",
          "What were their main responsibilities? Skip if none.",
          z.string().trim().max(2000),
        ),
        skipped: "None",
      },
      {
        ...textField(
          "reason_for_leaving",
          "Reason for leaving",
          "Why did they leave? Skip if you'd rather not say.",
          reasonText.max(500),
        ),
        skipped: "Not given",
      },
    ],
    problem: (values) => {
      const start = valueOf(values, "start_on");
      const end = valueOf(values, "end_on");
      return start && end && end < start ? "The date they left can't be before the date they started." : undefined;
    },
    run: async (action, target, values, key) => {
      const result = await hr(action).saveEmployeeEmploymentHistory(
        action.context,
        target.id,
        undefined,
        hrEmployeeEmploymentHistoryRequestSchema.parse({
          company_name: valueOf(values, "company_name"),
          job_title: valueOf(values, "job_title"),
          start_on: valueOf(values, "start_on"),
          ...(values.end_on ? { end_on: values.end_on.value } : {}),
          ...(values.last_salary
            ? {
                last_salary: values.last_salary.value,
                salary_currency: valueOf(values, "salary_currency")!.toUpperCase(),
              }
            : {}),
          responsibilities: valueOf(values, "responsibilities") ?? "",
          reason_for_leaving: valueOf(values, "reason_for_leaving") ?? "",
        }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${result.id}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await historyOf(action, employee)).some((item) => item.id === record) ? "yes" : "no",
    ),
  }),
  employeeStep("remove-history", {
    label: "Remove previous employment",
    done: "Previous employment removed for",
    verbs: ["remove previous employment of"],
    from: recordStages,
    permissions: ["hr.employee.update"],
    manual: true,
    manualHint: () => "",
    given: withEmployee,
    ready: (action, target) =>
      needsOne("previous employment", historyOf, "add previous employment for")(action, target),
    fields: [
      recordField(
        "history",
        "Previous job",
        "Which previous job?",
        async (action, search, scope) =>
          (await historyOf(action, employeeOf(scope)))
            .filter(
              (item) =>
                !search ||
                `${item.code ?? ""} ${item.company_name} ${item.job_title}`
                  .toLowerCase()
                  .includes(search.toLowerCase()),
            )
            .map((item) => ({
              value: item.id,
              code: item.code ?? item.company_name,
              name: item.company_name,
              label: `${item.company_name} · ${item.job_title} · ${readableDate(item.start_on)}–${item.end_on ? readableDate(item.end_on) : "now"}`,
            })),
        { noun: "previous job" },
      ),
      decisionReason("Why is it removed? Skip if you'd rather not say.", false),
    ],
    notice: "HR marks the entry inactive and keeps its history.",
    run: async (action, target, values, key) => {
      await hr(action).removeEmployeeEmploymentHistory(
        action.context,
        target.id,
        valueOf(values, "history")!,
        removeHrEmployeeRecordRequestSchema.parse({ reason: valueOf(values, "reason") ?? "" }),
        key,
        randomUUID(),
      );
      return { id: `${target.id}::${valueOf(values, "history")}` };
    },
    readBack: checkedReadBack(async (action, employee, record) =>
      (await historyOf(action, employee)).some((item) => item.id === record) ? "no" : "yes",
    ),
  }),
];

/** Each step's read-back must confirm the change itself. */
for (const step of [...contactSteps, ...emergencySteps, ...historySteps]) step.expect = saved;

export const recordActions: readonly ActionDefinition[] = [
  draftEdit,
  ...contactSteps,
  ...emergencySteps,
  ...historySteps,
];
