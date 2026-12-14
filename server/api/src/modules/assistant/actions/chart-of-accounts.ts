import { randomUUID } from "node:crypto";
import {
  changeFinanceHierarchyRequestSchema,
  changeFinanceNominalStatusRequestSchema,
  createFinanceHierarchyRequestSchema,
  createFinanceNominalRequestSchema,
  financeHierarchyQuerySchema,
  financeNominalDirectoryQuerySchema,
  updateFinanceNominalRequestSchema,
  type FinanceHierarchyItem,
  type FinanceNominalDetail,
  type FinanceNominalOptions,
} from "@nexora/contracts";
import { z } from "zod";
import { isCoaSuperAdministrator } from "../../finance/coa-master-authority.js";
import {
  choiceField,
  recordField,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * The chart of accounts from the chat (assistant plan, Phase A, A4): nominal accounts, and the
 * categories and sections they sit under. Finance lets only a global Super Admin change any of
 * them. A new nominal is active at once (Finance retired its approval: Super Admins activate
 * directly) and gets the next code in its section; removing one deactivates it, and moving one
 * to another section of the same type (reclassifying) is allowed only before anything is posted
 * to it. A new category or section is a draft that is submitted and then approved by someone
 * else, the maker never deciding their own; Finance's existing ones keep their plain active /
 * inactive switch. Bank and cash accounts are added and changed as bank accounts instead.
 */

const nominals = (action: ActionContext) => action.sources.nominals!;
const hierarchy = (action: ActionContext) => action.sources.hierarchy!;

const superAdminOnly =
  "Only a global Super Admin can change the chart of accounts in Nexora (its categories, sections and nominal accounts). Ask a Super Admin to make this change.";
const superAdminCheck = async (action: ActionContext) =>
  isCoaSuperAdministrator(action.context) ? undefined : superAdminOnly;

const typeNames: Record<string, string> = {
  asset: "Asset",
  liability: "Liability",
  equity: "Equity",
  revenue: "Revenue",
  expense: "Expense",
};
const stateNames: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  active: "Active",
  inactive: "Inactive",
  rejected: "Rejected",
  closed: "Closed",
  review_required: "Review required",
};
const stateOf = (state: string) => stateNames[state] ?? state;
const label = (item: { code: string; name: string }) => `${item.code} · ${item.name}`;
const list = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const reasonSchema = z.string().trim().min(3).max(500);
const reasonField = (prompt: string): ActionField =>
  textField("reason", "Reason", prompt, reasonSchema, {
    required: true,
    hint: "Give a reason of 3 to 500 characters.",
  });
const cleaned = (identifier: string) =>
  identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .trim();

// ——— nominal accounts ———

/** The company's categories, sections and currencies as the nominal screen offers them. */
const nominalOptions = (action: ActionContext): Promise<FinanceNominalOptions> =>
  nominals(action).options(action.context, action.company);

/** Sections a new or moved ordinary nominal can go in: active, general and with codes left. */
async function ordinarySections(action: ActionContext) {
  return (await nominalOptions(action)).sections.filter(
    (section) => section.section_role === "general" && section.creation_enabled,
  );
}

const matches = (choices: RecordChoice[], search: string) => {
  const wanted = search.trim().toLowerCase();
  return wanted
    ? choices.filter((choice) =>
        [choice.code, choice.name, choice.label].some((entry) => entry.toLowerCase().includes(wanted)),
      )
    : choices;
};

const categoryField = recordField(
  "category",
  "Category",
  "Which category of the chart is it under?",
  async (action, search) => {
    const sections = await ordinarySections(action);
    const categories = (await nominalOptions(action)).categories.filter((category) =>
      sections.some((section) => section.category_id === category.id),
    );
    return matches(
      categories.map((category) => ({
        value: category.id,
        code: category.code,
        name: category.name,
        label: label(category),
      })),
      search,
    );
  },
  { noun: "category", sends: "category_id", offer: 14 },
);

const sectionChoices = async (action: ActionContext, category?: string) =>
  (await ordinarySections(action))
    .filter((section) => !category || section.category_id === category)
    .map((section) => ({
      value: section.id,
      code: section.code,
      name: section.name,
      label: label(section),
      meta: { type: section.type ?? "", category: section.category_id },
    }));

const sectionField = recordField(
  "section",
  "Section",
  "Which section does it go in?",
  async (action, search, scope) => matches(await sectionChoices(action, valueOf(scope.values, "category")), search),
  { noun: "section", sends: "section_id", offer: 12 },
);

/** A name not used by another nominal of the section (Finance refuses a duplicate). */
const nominalNameField: ActionField = {
  ...textField("name", "Name", "What is the account called?", createFinanceNominalRequestSchema.shape.name, {
    required: true,
  }),
  async parse(text, action, scope) {
    const name = text.trim();
    const checked = createFinanceNominalRequestSchema.shape.name.safeParse(name);
    if (!checked.success) return { error: "Enter a name of up to 160 characters." };
    const section = valueOf(scope.values, "section");
    if (section) {
      const found = await nominals(action).list(
        action.context,
        financeNominalDirectoryQuerySchema.parse({
          company_id: action.company,
          section_id: section,
          search: name,
          limit: 20,
        }),
      );
      const same = found.items.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
      if (same) return { error: `${label(same)} already has that name in this section. Choose another name.` };
    }
    return { value: name, display: name };
  },
};

const currencyField = choiceField("currency", "Currency", "Which currency is it kept in?", async (action) =>
  (await nominalOptions(action)).currencies.map((currency) => ({
    label: currency.is_base ? `${currency.code} (base)` : currency.code,
    value: currency.code,
  })),
);

const descriptionField: ActionField = {
  ...textField(
    "description",
    "Description",
    "Any description? Skip if none.",
    createFinanceNominalRequestSchema.shape.description.unwrap(),
    { hint: "Enter up to 2,000 characters." },
  ),
  skipped: "None",
};

async function nominalReadBack(action: ActionContext, id: string): Promise<ReadBack> {
  const nominal = await nominals(action).get(action.context, id);
  const state = nominal.state ?? nominal.account_status;
  return {
    name: `(${stateOf(state).toLowerCase()}, ${nominal.type}, ${nominal.section?.name ?? "no section"}, ${nominal.currency ?? "no currency"})`,
    evidence: {
      source: "nominal-account",
      record_id: nominal.id,
      label: label(nominal),
      detail: `${stateOf(state)} · ${typeNames[nominal.type]} · ${nominal.section ? label(nominal.section) : "no section"} · ${nominal.currency ?? "—"}`,
    },
    facts: {
      state,
      name: nominal.name,
      code: nominal.code,
      section: nominal.section?.id ?? "",
      currency: nominal.currency ?? "",
      description: nominal.description ?? "",
    },
    ...(state === "active"
      ? { note: "It can be used in journals, payments and receipts now." }
      : state === "inactive"
        ? { note: "It is inactive: nothing new can be posted to it." }
        : {}),
  };
}

const nominalCreate: ActionDefinition = {
  id: "nominal.create",
  mode: "create",
  record: "nominal",
  noun: "nominal account",
  label: "New nominal account",
  permissions: ["finance.nominal.read", "finance.nominal.create"],
  available: (sources) => Boolean(sources.nominals),
  async prepare(action) {
    if (!isCoaSuperAdministrator(action.context)) return { status: "help", message: superAdminOnly, links: [] };
    if (!(await ordinarySections(action)).length)
      return {
        status: "help",
        message:
          "No section of this company's chart can take a new nominal account yet: a section needs an approved code range first. Approve a section (Finance › Chart of Accounts › Sections), then add the account.",
        links: [],
      };
    return undefined;
  },
  fields: [categoryField, sectionField, nominalNameField, currencyField, descriptionField],
  form: {
    schema: createFinanceNominalRequestSchema,
    set: {
      company_id: "The company in use.",
      nominal_kind:
        "Always an ordinary (general) nominal: bank and cash accounts are added as bank accounts, which make their own nominal.",
      chart_template_id: "Only for a bank definition of an adopted chart template, which the chat doesn't bind.",
      chart_node_key: "Only for a bank definition, as above.",
    },
  },
  problem(values) {
    const section = values.section?.meta?.category;
    const category = valueOf(values, "category");
    return section && category && section !== category
      ? "That section is not under the category chosen. Choose a section of that category."
      : undefined;
  },
  notice:
    "Finance activates it straight away (a Super Admin's chart changes need no separate approval) and gives it the next code in the section. Its type follows the section.",
  async execute(action, values, key) {
    const input = createFinanceNominalRequestSchema.parse({
      nominal_kind: "general",
      company_id: action.company,
      category_id: valueOf(values, "category"),
      section_id: valueOf(values, "section"),
      name: valueOf(values, "name"),
      currency: valueOf(values, "currency"),
      ...(valueOf(values, "description") ? { description: valueOf(values, "description") } : {}),
    });
    const saved = await nominals(action).create(action.context, input, key, randomUUID());
    return { id: saved.id };
  },
  readBack: nominalReadBack,
  expect: (values) => ({ name: valueOf(values, "name") ?? "", state: "active" }),
};

/** A nominal by its code or exact name, else the only one whose code or name contains the words. */
async function findNominal(action: ActionContext, identifier: string): Promise<FinanceNominalDetail | undefined> {
  const wanted = cleaned(identifier)
    .replace(/^(?:the )?(?:nominal|gl|ledger)?\s*(?:account\s+)?/i, "")
    .trim();
  if (!wanted) return undefined;
  // A button's "610101 · Courier Charges" is searched by its code.
  const search = wanted.includes(" · ") ? wanted.split(" · ")[0]!.trim() : wanted;
  const found = await nominals(action).list(
    action.context,
    financeNominalDirectoryQuerySchema.parse({ company_id: action.company, search, limit: 20 }),
  );
  const items = found.items.filter((item) => !item.is_header);
  const lower = wanted.toLowerCase();
  const exact = items.filter(
    (item) =>
      item.code.toLowerCase() === lower || item.name.toLowerCase() === lower || label(item).toLowerCase() === lower,
  );
  const pick = exact.length === 1 ? exact[0] : items.length === 1 ? items[0] : undefined;
  return pick && nominals(action).get(action.context, pick.id);
}

function nominalTarget(nominal: FinanceNominalDetail, values: FieldValues = {}): ActionTarget {
  const state = nominal.state ?? nominal.account_status;
  return {
    id: nominal.id,
    code: nominal.code,
    name: nominal.name,
    version: nominal.version ?? 1,
    state,
    record: nominal,
    values,
    facts: [
      { field: "Account", value: label(nominal) },
      { field: "Type", value: typeNames[nominal.type] ?? nominal.type },
      { field: "Section", value: nominal.section ? label(nominal.section) : "—" },
      { field: "Currency", value: shown(nominal.currency) },
      { field: "Status", value: stateOf(state) },
    ],
  };
}

/** Why a nominal can't be changed from the chat, if it can't. */
async function nominalReady(action: ActionContext, target: ActionTarget) {
  const denied = await superAdminCheck(action);
  if (denied) return denied;
  const nominal = target.record as FinanceNominalDetail;
  if (nominal.bank_account_id)
    return `${label(nominal)} is a bank or cash account's nominal: change it as a bank account (for example "deactivate bank account …").`;
  if (nominal.version === null)
    return `${label(nominal)} is a legacy account that Finance keeps read-only; it can't be changed from the chat or its screen.`;
  if (nominal.posting_classification && nominal.posting_classification !== "ordinary")
    return `${label(nominal)} is controlled by another module's postings, so Finance doesn't let it be changed by hand.`;
  return undefined;
}

const missingNominal = (identifier: string) =>
  `I couldn't find exactly one nominal account "${cleaned(identifier)}". Use its code (for example 610101) or exact name; ask "list nominal accounts" to see them.`;

const nominalUpdate: ActionDefinition = {
  id: "nominal.update",
  mode: "update",
  record: "nominal",
  noun: "nominal account",
  label: "Change nominal account",
  permissions: ["finance.nominal.read", "finance.nominal.update"],
  available: (sources) => Boolean(sources.nominals),
  fields: [
    { ...nominalNameField, prompt: "What should it be called?" },
    descriptionField,
    currencyField,
    {
      ...recordField(
        "section",
        "Section",
        "Which section should it move to? (Reclassifying keeps its code.)",
        async (action, search) => matches(await sectionChoices(action), search),
        { noun: "section", sends: "section_id", offer: 12 },
      ),
    },
  ],
  async load(action, identifier) {
    const nominal = await findNominal(action, identifier);
    return (
      nominal &&
      nominalTarget(nominal, {
        name: { value: nominal.name, display: nominal.name },
        description: { value: nominal.description ?? "", display: shown(nominal.description) },
        currency: { value: nominal.currency ?? "", display: shown(nominal.currency) },
        section: nominal.section
          ? { value: nominal.section.id, display: label(nominal.section) }
          : { value: "", display: "—" },
      })
    );
  },
  ready: nominalReady,
  missing: missingNominal,
  problem(values, target) {
    const nominal = target?.record as FinanceNominalDetail | undefined;
    const type = values.section?.meta?.type;
    if (nominal && type && type !== nominal.type)
      return `${label(nominal)} is ${/^[aeiou]/.test(nominal.type) ? "an" : "a"} ${nominal.type} account, and that section is for ${type} accounts. Choose another ${nominal.type} section.`;
    return undefined;
  },
  notice:
    "Finance refuses a new currency or section once anything has been posted to the account, and keeps its code when it moves.",
  async execute(action, values, key, target) {
    const changed = {
      ...(values.name ? { name: valueOf(values, "name") } : {}),
      ...("description" in values ? { description: valueOf(values, "description") || null } : {}),
      ...(values.currency ? { currency: valueOf(values, "currency") } : {}),
      ...(values.section ? { section_id: valueOf(values, "section") } : {}),
    };
    const input = updateFinanceNominalRequestSchema.parse({ expected_version: target!.version, ...changed });
    const saved = await nominals(action).update(action.context, target!.id, input, key, randomUUID());
    return { id: saved.id };
  },
  readBack: nominalReadBack,
  expect: (values) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(([key]) => ["name", "description", "currency", "section"].includes(key))
        .map(([key, value]) => [key, value?.value ?? ""]),
    ),
};

function nominalStatus(id: "activate" | "deactivate"): ActionDefinition {
  const activate = id === "activate";
  return {
    id: `nominal.${id}`,
    mode: "step",
    record: "nominal",
    noun: "nominal account",
    label: activate ? "Activate" : "Deactivate",
    done: activate ? "Activated" : "Deactivated",
    verbs: activate
      ? ["activate", "reactivate", "enable"]
      : ["deactivate", "inactivate", "remove", "delete", "disable"],
    from: activate ? ["inactive"] : ["active"],
    example: "610101",
    permissions: ["finance.nominal.read", "finance.nominal.status"],
    fields: [reasonField(activate ? "Why is it being activated again?" : "Why is it being deactivated?")],
    fresh: true,
    offer: () => false,
    notice: activate
      ? "Once active it can be used in new journals, payments and receipts again."
      : "Deactivating keeps the account, its code and its history, but nothing new can be posted to it. Finance never deletes an account.",
    available: (sources) => Boolean(sources.nominals),
    load: async (action, identifier) => {
      const nominal = await findNominal(action, identifier);
      return nominal && nominalTarget(nominal);
    },
    ready: nominalReady,
    missing: missingNominal,
    async execute(action, values, key, target) {
      const saved = await nominals(action).changeStatus(
        action.context,
        target!.id,
        changeFinanceNominalStatusRequestSchema.parse({
          expected_version: target!.version,
          action: id,
          reason: valueOf(values, "reason"),
        }),
        key,
        randomUUID(),
      );
      return { id: saved.id };
    },
    readBack: nominalReadBack,
    expect: () => ({ state: activate ? "active" : "inactive" }),
  };
}

// ——— categories and sections ———

type Level = "category" | "section";
const levelNoun: Record<Level, string> = { category: "account category", section: "account section" };
const levelRecord: Record<Level, string> = { category: "account-category", section: "account-section" };

/** Every category and section of the company (about a hundred: Finance pages them by id). */
async function headers(action: ActionContext): Promise<FinanceHierarchyItem[]> {
  const all: FinanceHierarchyItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const found = await hierarchy(action).list(
      action.context,
      financeHierarchyQuerySchema.parse({ company_id: action.company, limit: 100, ...(cursor ? { cursor } : {}) }),
    );
    all.push(...found.items);
    if (!found.next_cursor) break;
    cursor = found.next_cursor;
  }
  return all;
}

const levelOf = (item: FinanceHierarchyItem): Level => (item.parent_id ? "section" : "category");
const headerState = (item: FinanceHierarchyItem) => item.state ?? item.status;

/** A category or section by its code or exact name, else the only one whose name contains the words. */
async function findHeader(action: ActionContext, level: Level, identifier: string) {
  const wanted = cleaned(identifier).toLowerCase();
  const all = (await headers(action)).filter((item) => levelOf(item) === level);
  const exact = all.filter(
    (item) =>
      item.code.toLowerCase() === wanted || item.name.toLowerCase() === wanted || label(item).toLowerCase() === wanted,
  );
  if (exact.length === 1) return exact[0];
  const partial = all.filter((item) => item.name.toLowerCase().includes(wanted));
  return partial.length === 1 ? partial[0] : undefined;
}

async function headerApprovers(action: ActionContext) {
  const lookup = hierarchy(action).assistantApprovers;
  if (!lookup) return "";
  const people = (
    await lookup.call(hierarchy(action), action.context, action.company, action.context.actor.userId)
  ).filter((person) => person.id !== action.context.actor.userId);
  return people.length
    ? list(people.slice(0, 4).map((person) => person.name)) + (people.length > 4 ? " or others" : "")
    : "";
}

async function headerReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const item = (await headers(action)).find((entry) => entry.id === id);
  if (!item) return undefined;
  const level = levelOf(item);
  const state = headerState(item);
  let note: string | undefined;
  if (state === "pending_approval") {
    const names = item.self_decision_requires_override ? await headerApprovers(action) : "";
    note = item.self_decision_requires_override
      ? `It is waiting for someone else with chart approval to approve it${names ? `: ${names}` : ""}.`
      : "It is waiting for approval.";
  } else if (state === "draft") note = "It is a draft: submit it, then someone else approves it before it can be used.";
  else if (state === "rejected") note = "It was rejected; it stays in the chart's history but can't be used.";
  return {
    name: `(${stateOf(state).toLowerCase()}, ${item.type} ${level})`,
    evidence: {
      source: levelRecord[level] as "account-category" | "account-section",
      record_id: item.id,
      label: label(item),
      detail: `${stateOf(state)} · ${typeNames[item.type]} ${level} · ${level === "category" ? `${item.section_count} sections, ` : ""}${item.nominal_count} nominal accounts`,
    },
    facts: {
      state,
      name: item.name,
      type: item.type,
      may_decide: String(!item.self_decision_requires_override),
    },
    ...(note ? { note } : {}),
  };
}

function headerTarget(item: FinanceHierarchyItem, values: FieldValues = {}): ActionTarget {
  const level = levelOf(item);
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    version: item.version,
    state: headerState(item),
    record: item,
    values,
    facts: [
      { field: level === "category" ? "Category" : "Section", value: label(item) },
      { field: "Type", value: typeNames[item.type] ?? item.type },
      ...(level === "category" ? [{ field: "Sections", value: String(item.section_count) }] : []),
      { field: "Nominal accounts", value: String(item.nominal_count) },
      { field: "Status", value: stateOf(headerState(item)) },
    ],
  };
}

const missingHeader = (level: Level) => (identifier: string) =>
  `I couldn't find exactly one ${levelNoun[level]} "${cleaned(identifier)}". Use its code or exact name; ask "list nominal accounts" to see the chart, or open Finance › Chart of Accounts.`;

const typeField = choiceField("type", "Type", "What type of accounts does it hold?", async () =>
  Object.entries(typeNames).map(([value, name]) => ({ label: name, value })),
);

/** A name not used by another category (or another section of the same category). */
function headerNameField(level: Level, prompt: string): ActionField {
  const schema = createFinanceHierarchyRequestSchema.shape.name;
  return {
    ...textField("name", "Name", prompt, schema, { required: true }),
    async parse(text, action, scope) {
      const name = text.trim();
      if (!schema.safeParse(name).success) return { error: "Enter a name of up to 160 characters." };
      const parent = level === "section" ? valueOf(scope.values, "category") : null;
      const same = (await headers(action)).find(
        (item) =>
          (item.parent_id ?? null) === (parent ?? null) &&
          (level === "category" ? !item.parent_id : Boolean(parent)) &&
          item.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (same) return { error: `${label(same)} already has that name. Choose another name.` };
      return { value: name, display: name };
    },
  };
}

const parentCategoryField = recordField(
  "category",
  "Category",
  "Which category is the section under?",
  async (action, search) =>
    matches(
      (await headers(action))
        .filter((item) => !item.parent_id && headerState(item) === "active")
        .map((item) => ({
          value: item.id,
          code: item.code,
          name: item.name,
          label: label(item),
          meta: { type: item.type },
        })),
      search,
    ),
  { noun: "active category", sends: "parent_id", offer: 14 },
);

function headerCreate(level: Level): ActionDefinition {
  const category = level === "category";
  return {
    id: `${levelRecord[level]}.create`,
    mode: "create",
    record: levelRecord[level],
    noun: levelNoun[level],
    label: category ? "New account category" : "New account section",
    permissions: ["finance.nominal.read", "finance.nominal.create"],
    available: (sources) => Boolean(sources.hierarchy),
    prepare: async (action) =>
      isCoaSuperAdministrator(action.context) ? undefined : { status: "help", message: superAdminOnly, links: [] },
    fields: category
      ? [headerNameField("category", "What is the category called?"), typeField]
      : [parentCategoryField, headerNameField("section", "What is the section called?")],
    form: {
      schema: createFinanceHierarchyRequestSchema,
      set: {
        company_id: "The company in use.",
        code: "Allocated by Finance (a category's next code; a section's next code in its type's band).",
        ...(category
          ? { parent_id: "None: a category is the top of the chart." }
          : { type: "The category's own type: a section holds accounts of its category's type." }),
      },
    },
    notice:
      "It is saved as a draft: submit it, then someone else with chart approval approves it before it can be used.",
    ...(category
      ? {}
      : { nextStep: "Once approved, Finance gives the section a code range for its nominal accounts." }),
    async execute(action, values, key) {
      const input = createFinanceHierarchyRequestSchema.parse({
        company_id: action.company,
        name: valueOf(values, "name"),
        type: category ? valueOf(values, "type") : values.category?.meta?.type,
        ...(category ? {} : { parent_id: valueOf(values, "category") }),
      });
      const saved = await hierarchy(action).change(action.context, action.company, undefined, input, key, randomUUID());
      return { id: saved.id };
    },
    readBack: headerReadBack,
    expect: (values) => ({ name: valueOf(values, "name") ?? "", state: "draft" }),
  };
}

function headerRename(level: Level): ActionDefinition {
  return {
    id: `${levelRecord[level]}.update`,
    mode: "update",
    record: levelRecord[level],
    noun: levelNoun[level],
    label: level === "category" ? "Rename account category" : "Rename account section",
    permissions: ["finance.nominal.read", "finance.nominal.update"],
    available: (sources) => Boolean(sources.hierarchy),
    fields: [
      textField("name", "Name", "What should it be called?", changeFinanceHierarchyRequestSchema.shape.name.unwrap(), {
        required: true,
        hint: "Enter a name of up to 160 characters.",
      }),
    ],
    async load(action, identifier) {
      const item = await findHeader(action, level, identifier);
      return item && headerTarget(item, { name: { value: item.name, display: item.name } });
    },
    ready: async (action, target) =>
      (await superAdminCheck(action)) ??
      (target.state === "pending_approval"
        ? `${target.code} · ${target.name} is waiting for approval: it can be renamed once it is decided.`
        : undefined),
    missing: missingHeader(level),
    async execute(action, values, key, target) {
      const saved = await hierarchy(action).change(
        action.context,
        action.company,
        target!.id,
        changeFinanceHierarchyRequestSchema.parse({ expected_version: target!.version, name: valueOf(values, "name") }),
        key,
        randomUUID(),
      );
      return { id: saved.id };
    },
    readBack: headerReadBack,
    expect: (values) => ({ name: valueOf(values, "name") ?? "" }),
  };
}

type HeaderStep = "submit" | "approve" | "reject" | "activate" | "deactivate";
const headerSteps: Record<
  HeaderStep,
  { label: string; done: string; verbs: string[]; from: string[]; permission: string; notice?: string; reason?: string }
> = {
  submit: {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    permission: "finance.nominal.submit",
    notice: "Once submitted someone else with chart approval approves or rejects it.",
  },
  approve: {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["pending_approval"],
    permission: "finance.nominal.approve",
    notice: "Once approved it is active and can hold accounts.",
  },
  reject: {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["pending_approval"],
    permission: "finance.nominal.approve",
    reason: "Why is it rejected?",
  },
  activate: {
    label: "Activate",
    done: "Activated",
    verbs: ["activate", "reactivate", "enable"],
    from: ["inactive"],
    permission: "finance.nominal.status",
    notice: "Once active, accounts can be added under it again.",
  },
  deactivate: {
    label: "Deactivate",
    done: "Deactivated",
    verbs: ["deactivate", "inactivate", "remove", "delete", "disable"],
    from: ["active"],
    permission: "finance.nominal.status",
    notice:
      "Deactivating keeps it in the chart's history. Finance refuses while anything sits under it: deactivate or move its sections or accounts first.",
  },
};

function headerStep(level: Level, step: HeaderStep): ActionDefinition {
  const shape = headerSteps[step];
  const decides = step === "approve" || step === "reject";
  return {
    id: `${levelRecord[level]}.${step}`,
    mode: "step",
    record: levelRecord[level],
    noun: levelNoun[level],
    label: shape.label,
    done: shape.done,
    verbs: shape.verbs,
    from: shape.from,
    example: level === "category" ? "Operating Expenses" : "Office Expenses",
    permissions: ["finance.nominal.read", shape.permission],
    fields: shape.reason ? [reasonField(shape.reason)] : [],
    fresh: true,
    ...(shape.notice ? { notice: shape.notice } : {}),
    ...(decides ? { offer: (facts: Record<string, string>) => facts.may_decide === "true" } : {}),
    ...(step === "activate" || step === "deactivate" ? { offer: () => false } : {}),
    available: (sources) => Boolean(sources.hierarchy),
    load: async (action, identifier) => {
      const item = await findHeader(action, level, identifier);
      return item && headerTarget(item);
    },
    async ready(action, target) {
      const denied = await superAdminCheck(action);
      if (denied) return denied;
      const item = target.record as FinanceHierarchyItem;
      if (decides && item.self_decision_requires_override) {
        const names = await headerApprovers(action);
        return `You created or submitted ${label(item)}, so you can't ${step} it yourself: Finance needs an independent approver${names ? ` (${names})` : ""}.`;
      }
      return undefined;
    },
    missing: missingHeader(level),
    async execute(action, values, key, target) {
      const saved = await hierarchy(action).change(
        action.context,
        action.company,
        target!.id,
        changeFinanceHierarchyRequestSchema.parse({
          expected_version: target!.version,
          action: step,
          ...(step === "reject" ? { reason: valueOf(values, "reason") } : {}),
        }),
        key,
        randomUUID(),
      );
      return { id: saved.id };
    },
    readBack: headerReadBack,
    expect: () => ({}),
  };
}

const levels: readonly Level[] = ["category", "section"];
const stepNames: readonly HeaderStep[] = ["submit", "approve", "reject", "activate", "deactivate"];

export const chartOfAccountsActions: readonly ActionDefinition[] = [
  nominalCreate,
  nominalUpdate,
  nominalStatus("activate"),
  nominalStatus("deactivate"),
  ...levels.flatMap((level) => [
    headerCreate(level),
    headerRename(level),
    ...stepNames.map((step) => headerStep(level, step)),
  ]),
];
const byId = (id: string) => chartOfAccountsActions.find((definition) => definition.id === id)!;

// ——— what people ask for ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const because = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?`;
const nominalNoun = String.raw`(?:nominal account|nominal|gl account|general ledger account|ledger account)`;
const categoryNoun = String.raw`(?:account category|nominal category|coa category|chart of accounts category|chart category)`;
const sectionNoun = String.raw`(?:account section|nominal section|coa section|chart of accounts section|chart section|ledger section)`;
const target = String.raw`["“']?(.+?)["”']?`;

/** "Account 610101": a bare "account" only with a nominal code, so bank accounts are never caught. */
const nominalNamed = String.raw`(?:the )?(?:${nominalNoun} ${target}|account (\d{3,12}))`;
const nominalStatusWords = new RegExp(
  String.raw`${lead}(activate|reactivate|re-activate|enable|deactivate|inactivate|disable|remove|delete) ${nominalNamed}${because}[.!?]?$`,
  "i",
);
const nominalMove = new RegExp(
  String.raw`${lead}(?:move|reclassify|transfer|re-classify|put) ${nominalNamed} (?:in)?to (?:the )?(?:section )?${target}(?: section)?[.!?]?$`,
  "i",
);
const nominalRename = new RegExp(String.raw`${lead}rename ${nominalNamed} (?:to|as) ${target}[.!?]?$`, "i");
const nominalDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend) (?:the )?(name|description|currency|section) (?:of|on|for) ${nominalNamed} to ${target}[.!?]?$`,
  "i",
);
const nominalEdit = new RegExp(String.raw`${lead}(?:edit|change|update|modify|amend) ${nominalNamed}[.!?]?$`, "i");

const headerNamed = String.raw`(?:the )?(${categoryNoun}|${sectionNoun}) ${target}`;
const headerStatusWords = new RegExp(
  String.raw`${lead}(submit|send|approve|reject|decline|activate|reactivate|re-activate|enable|deactivate|inactivate|disable|remove|delete) ${headerNamed}${because}[.!?]?$`,
  "i",
);
const headerRenameWords = new RegExp(
  String.raw`${lead}(?:rename ${headerNamed} (?:to|as) ${target}|(?:change|update|set) (?:the )?name of ${headerNamed} to ${target})[.!?]?$`,
  "i",
);
const headerEdit = new RegExp(String.raw`${lead}(?:edit|change|update|modify) ${headerNamed}[.!?]?$`, "i");

const levelOfNoun = (noun: string): Level => (/section/i.test(noun) ? "section" : "category");
const headerVerb = (verb: string): HeaderStep =>
  /^(?:submit|send)$/i.test(verb)
    ? "submit"
    : /^approve$/i.test(verb)
      ? "approve"
      : /^(?:reject|decline)$/i.test(verb)
        ? "reject"
        : /^(?:activate|reactivate|re-activate|enable)$/i.test(verb)
          ? "activate"
          : "deactivate";

type Matched = { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } };

/**
 * "Deactivate nominal 610101", "remove account 610101" (deactivating it), "move nominal 610101 to section
 * Office Expenses" (reclassifying), "rename nominal Courier Charges to Courier and Postage", "submit account
 * section Marketing", "approve account category Projects", "rename account section X to Y".
 */
export function matchChartOfAccountsRequest(question: string): Matched | undefined {
  const message = question.trim().replace(/\s+/g, " ");
  const status = nominalStatusWords.exec(message);
  if (status) {
    const activate = /^(?:activate|reactivate|re-activate|enable)$/i.test(status[1]!);
    return {
      definition: byId(activate ? "nominal.activate" : "nominal.deactivate"),
      request: { identifier: (status[2] ?? status[3])!, ...(status[4] ? { fields: { reason: status[4] } } : {}) },
    };
  }
  const move = nominalMove.exec(message);
  if (move)
    return {
      definition: byId("nominal.update"),
      request: { identifier: (move[1] ?? move[2])!, fields: { section: move[3]! } },
    };
  const rename = nominalRename.exec(message);
  if (rename)
    return {
      definition: byId("nominal.update"),
      request: { identifier: (rename[1] ?? rename[2])!, fields: { name: rename[3]! } },
    };
  const detail = nominalDetail.exec(message);
  if (detail)
    return {
      definition: byId("nominal.update"),
      request: { identifier: (detail[2] ?? detail[3])!, fields: { [detail[1]!.toLowerCase()]: detail[4]! } },
    };
  const edit = nominalEdit.exec(message);
  if (edit) return { definition: byId("nominal.update"), request: { identifier: (edit[1] ?? edit[2])! } };
  const header = headerStatusWords.exec(message);
  if (header) {
    const level = levelOfNoun(header[2]!);
    const step = headerVerb(header[1]!);
    return {
      definition: byId(`${levelRecord[level]}.${step}`),
      request: { identifier: header[3]!, ...(header[4] && step === "reject" ? { fields: { reason: header[4] } } : {}) },
    };
  }
  const renamed = headerRenameWords.exec(message);
  if (renamed) {
    const [noun, identifier, name] = renamed[1]
      ? [renamed[1], renamed[2]!, renamed[3]!]
      : [renamed[4]!, renamed[5]!, renamed[6]!];
    return { definition: byId(`${levelRecord[levelOfNoun(noun)]}.update`), request: { identifier, fields: { name } } };
  }
  const edited = headerEdit.exec(message);
  if (edited)
    return { definition: byId(`${levelRecord[levelOfNoun(edited[1]!)]}.update`), request: { identifier: edited[2]! } };
  return undefined;
}
