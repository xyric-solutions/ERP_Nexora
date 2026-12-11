import { assetCategoryInputSchema, type AssetCategory } from "@nexora/contracts";
import { z } from "zod";
import {
  amountField,
  choiceField,
  money,
  recordField,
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
 * Asset categories (assistant plan, Phase FA, FA5): a new category with its depreciation policy
 * and its six accounts, a category's name and policy changed, and a category deactivated or
 * reactivated. Fixed Assets decides (assets.asset.categories): six distinct, active, postable
 * accounts of the right type (asset, asset, expense, revenue, expense, expense), a positive rate
 * for reducing balance, and a company policy that may require categories to inherit its terms. A
 * category's policy is copied onto each asset when it is registered, so a change applies to
 * assets registered afterwards; existing assets keep theirs.
 */

type Assets = NonNullable<ActionContext["sources"]["assets"]>;
const assets = (action: ActionContext) => action.sources.assets as Assets;

const methods = [
  ["straight_line", "Straight line"],
  ["reducing_balance", "Reducing balance"],
  ["double_declining", "Double declining"],
] as const;
const methodName = (method: string) => methods.find(([value]) => value === method)?.[1] ?? method;

const lifeText = z
  .string()
  .trim()
  .transform((text) => {
    const years = /^(\d{1,3})\s*(?:years?|yrs?)$/i.exec(text);
    return years ? String(Number(years[1]) * 12) : text.replace(/\s*(?:months?|mths?)$/i, "");
  })
  .pipe(z.coerce.number<string>().int().min(1).max(1200));
const percentText = z
  .string()
  .trim()
  .transform((text) => text.replace(/\s*%$/, ""))
  .pipe(z.coerce.number<string>().min(0).max(100));

/** The six accounting roles of a category, each with the account type Fixed Assets requires. */
const roles = [
  ["asset_account_id", "Asset account", "asset", "Which account holds the assets' cost?"],
  [
    "accumulated_account_id",
    "Accumulated depreciation account",
    "asset",
    "Which account holds accumulated depreciation?",
  ],
  ["expense_account_id", "Depreciation expense account", "expense", "Which expense account takes the depreciation?"],
  ["gain_account_id", "Disposal gain account", "revenue", "Which revenue account takes a gain on disposal?"],
  ["loss_account_id", "Disposal loss account", "expense", "Which expense account takes a loss on disposal?"],
  ["impairment_account_id", "Impairment account", "expense", "Which expense account takes impairment losses?"],
] as const;

async function accountsOfType(action: ActionContext, type: string, search: string): Promise<RecordChoice[]> {
  const { accounts } = await assets(action).repository.options(action.context, action.company);
  const wanted = search.toLowerCase();
  return accounts
    .filter((account) => account.type === type)
    .filter((account) => !wanted || `${account.code} ${account.name}`.toLowerCase().includes(wanted))
    .map((account) => ({
      value: account.id,
      code: account.code,
      name: account.name,
      label: `${account.code} · ${account.name}`,
    }));
}
const roleFields: ActionField[] = roles.map(([key, label, type, prompt]) =>
  recordField(
    key,
    label,
    `${prompt} Type its code or name.`,
    (action, search) => accountsOfType(action, type, search),
    {
      noun: `${type} account`,
    },
  ),
);

const lifeField = textField(
  "useful_life_months",
  "Useful life (months)",
  "What is the useful life, in months or years?",
  lifeText,
  {
    required: true,
    hint: "Give the useful life in months (1 to 1200), such as 60 or 5 years.",
  },
);
const methodField = choiceField("method", "Method", "Which depreciation method?", async () =>
  methods.map(([value, label]) => ({ value, label })),
);
const rateQuestion = textField(
  "annual_rate_percent",
  "Annual rate (%)",
  "What is the annual depreciation rate, in percent?",
  percentText,
  {
    required: true,
    hint: "Give a rate from 0 to 100, such as 20%.",
  },
);
const rateField: ActionField = {
  ...rateQuestion,
  applies: (scope) => Boolean(valueOf(scope.values, "method")) && valueOf(scope.values, "method") !== "straight_line",
};
const residualField = textField(
  "residual_percent",
  "Residual value (%)",
  "What share of the cost is left at the end, in percent? Skip for none.",
  percentText,
  { hint: "Give a percentage from 0 to 100, such as 10%.", skipped: "0%" },
);

const distinctAccounts = (values: FieldValues, category?: AssetCategory) => {
  const chosen = roles.map(([key]) => values[key]?.value ?? (category?.[key] as string | undefined)).filter(Boolean);
  return new Set(chosen).size === chosen.length
    ? undefined
    : "Each of the six accounting roles needs its own account: the same account is chosen twice.";
};
const rateProblem = (values: FieldValues, category?: AssetCategory) => {
  const method = valueOf(values, "method") ?? category?.method;
  const rate = Number(valueOf(values, "annual_rate_percent") ?? category?.annual_rate_percent ?? 0);
  return method === "reducing_balance" && rate <= 0 ? "Reducing balance needs an annual rate above 0%." : undefined;
};

/** The company's policy, when it makes categories inherit its depreciation terms. */
async function inheritedPolicy(action: ActionContext) {
  const { company_policy: policy } = await assets(action).repository.options(action.context, action.company);
  return policy && !policy.allow_category_overrides ? policy : undefined;
}

async function categoryReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { categories, base_currency } = await assets(action).repository.options(action.context, action.company);
  const category = categories.find((entry) => entry.id === id);
  if (!category) return undefined;
  const policy = `${methodName(category.method)} over ${category.useful_life_months} months${
    category.method === "straight_line" ? "" : ` at ${category.annual_rate_percent}%`
  }, residual ${category.residual_percent}%`;
  return {
    name: `${category.name} (${category.active ? "active" : "inactive"}, ${policy})`,
    evidence: {
      source: "asset-category",
      record_id: category.id,
      label: category.code,
      detail: `${category.name} · ${policy} · threshold ${base_currency} ${money(category.capitalization_threshold)}`,
    },
    facts: {
      name: category.name,
      state: category.active ? "active" : "inactive",
      useful_life_months: String(category.useful_life_months),
      method: category.method,
      annual_rate_percent: String(category.annual_rate_percent),
      residual_percent: String(category.residual_percent),
      ...Object.fromEntries(roles.map(([key]) => [key, category[key]])),
    },
  };
}

// ——— a new category ———

export const assetCategoryCreate: ActionDefinition = {
  id: "asset-category.create",
  mode: "create",
  record: "asset-category",
  noun: "asset category",
  label: "New asset category",
  permissions: ["assets.asset.read", "assets.asset.categories"],
  available: (sources) => Boolean(sources.assets?.repository),
  async prepare(action) {
    return (await inheritedPolicy(action))
      ? {
          status: "help",
          message:
            "The company's asset policy makes every category inherit its depreciation terms, so a new category is added on the Fixed Assets screen (Asset classes), where the policy is applied.",
          links: [],
        }
      : undefined;
  },
  fields: [
    textField(
      "name",
      "Name",
      "What is the category called, for example Computers?",
      z.string().trim().min(2).max(200),
      {
        required: true,
        hint: "Give it a name of 2 to 200 characters.",
      },
    ),
    lifeField,
    methodField,
    rateField,
    residualField,
    ...roleFields,
  ],
  form: {
    schema: assetCategoryInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "0: a new category.",
      active: "Active.",
      annual_rate_percent:
        "Asked for reducing balance and double declining; 0% for straight line, which uses the useful life.",
      residual_percent: "Asked; 0% when skipped.",
      convention: "Actual days, as the screen's category templates start it.",
      calculation_basis: "Actual/actual, as the screen starts a new category.",
      field_template: "General, as the screen starts it.",
      field_definitions: "None: custom asset fields are added on the Fixed Assets screen.",
      inherit_company_policy:
        "No: the company has no policy requiring it (otherwise the category is added on the screen).",
      company_policy_version: "Not sent: the category doesn't inherit a company policy.",
      start_rule: "Not sent: the company policy's start rule applies only to inheriting categories.",
      allow_start_override: "Not sent, as above.",
      allow_policy_override: "Not sent, as above.",
      capitalization_threshold: "0, as the screen's templates start it (set on the screen if needed).",
      numbering_prefix: "FA: its assets are numbered FA-…, like the others (a separate prefix is set on the screen).",
    },
  },
  problem: (values) => distinctAccounts(values) ?? rateProblem(values),
  async execute(action, values, key) {
    const method = values.method!.value;
    const saved = await assets(action).repository.saveCategory(
      action.context,
      null,
      assetCategoryInputSchema.parse({
        company_id: action.company,
        expected_version: 0,
        name: values.name!.value,
        active: true,
        ...Object.fromEntries(roles.map(([key]) => [key, values[key]!.value])),
        useful_life_months: Number(values.useful_life_months!.value),
        method,
        annual_rate_percent: method === "straight_line" ? 0 : Number(values.annual_rate_percent!.value),
        residual_percent: Number(valueOf(values, "residual_percent") ?? 0),
        convention: "actual_days",
        calculation_basis: "actual_actual",
        field_template: "general",
        field_definitions: [],
        inherit_company_policy: false,
        capitalization_threshold: "0",
        numbering_prefix: "FA",
      }),
      key,
    );
    return { id: saved.id };
  },
  readBack: categoryReadBack,
  expect: (values) => ({ name: values.name!.value, state: "active" }),
  notice:
    "The category's policy is copied onto each asset registered under it. Fixed Assets checks the six accounts: active, postable, distinct and of the right type.",
  nextStep: 'Next step: register assets under it ("add this payment to fixed assets").',
};

// ——— finding one, changing one ———

async function findCategory(action: ActionContext, identifier: string): Promise<AssetCategory | undefined> {
  const { categories } = await assets(action).repository.options(action.context, action.company);
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .replace(/\s+(?:asset )?(?:category|class)$/i, "")
    .toLowerCase();
  const byCode = categories.filter((category) => category.code.toLowerCase() === wanted);
  const byName = categories.filter((category) => category.name.toLowerCase() === wanted);
  return byCode.length === 1 ? byCode[0] : byName.length === 1 ? byName[0] : undefined;
}
function categoryTarget(category: AssetCategory): ActionTarget {
  return {
    id: category.id,
    code: category.code,
    name: category.name,
    version: category.version,
    state: category.active ? "active" : "inactive",
    record: category,
    values: {},
    facts: [
      { field: "Category", value: `${category.code} · ${category.name}` },
      {
        field: "Policy",
        value: `${methodName(category.method)} over ${category.useful_life_months} months, residual ${category.residual_percent}%`,
      },
      { field: "Status", value: category.active ? "Active" : "Inactive" },
    ],
  };
}
/** The category as Fixed Assets saves it, with the changes given. */
function inputOf(action: ActionContext, category: AssetCategory, changes: Record<string, unknown>) {
  const { id, code, version, ...rest } = category;
  void id;
  void code;
  return assetCategoryInputSchema.parse({ ...rest, company_id: action.company, expected_version: version, ...changes });
}

function currentValues(category: AssetCategory): FieldValues {
  return {
    name: { value: category.name, display: category.name },
    useful_life_months: { value: String(category.useful_life_months), display: String(category.useful_life_months) },
    method: { value: category.method, display: methodName(category.method) },
    annual_rate_percent: { value: String(category.annual_rate_percent), display: `${category.annual_rate_percent}%` },
    residual_percent: { value: String(category.residual_percent), display: `${category.residual_percent}%` },
    capitalization_threshold: {
      value: category.capitalization_threshold,
      display: money(category.capitalization_threshold),
    },
  };
}

export const assetCategoryUpdate: ActionDefinition = {
  id: "asset-category.update",
  mode: "update",
  record: "asset-category",
  noun: "asset category",
  label: "Change asset category",
  permissions: ["assets.asset.read", "assets.asset.categories"],
  available: (sources) => Boolean(sources.assets?.repository),
  fields: [
    textField("name", "Name", "What is its new name?", z.string().trim().min(2).max(200), {
      hint: "Give it a name of 2 to 200 characters.",
    }),
    { ...lifeField, required: false },
    methodField,
    rateQuestion,
    residualField,
    amountField(
      "capitalization_threshold",
      "Capitalisation threshold",
      "Below what cost is a purchase not capitalised?",
      z.string().regex(/^\d+(?:\.\d+)?$/),
    ),
  ],
  async load(action, identifier) {
    const category = await findCategory(action, identifier);
    return category ? { ...categoryTarget(category), values: currentValues(category) } : undefined;
  },
  missing: (identifier) =>
    `I couldn't find an asset category "${identifier.trim()}". Name it by its code, such as FAC-001, or its exact name; ask "asset categories" to see them.`,
  async ready(action, target) {
    const category = target.record as AssetCategory;
    return category.inherit_company_policy || (await inheritedPolicy(action))
      ? `${category.code} follows the company's asset policy, so its depreciation terms are changed there, on the Fixed Assets screen.`
      : undefined;
  },
  problem: (values, target) => rateProblem(values, target?.record as AssetCategory | undefined),
  async execute(action, values, key, target) {
    const category = (await findCategory(action, target!.code)) ?? (target!.record as AssetCategory);
    const changes: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values)) {
      if (!value) continue;
      changes[name] = ["useful_life_months", "annual_rate_percent", "residual_percent"].includes(name)
        ? Number(value.value)
        : value.value;
    }
    if (changes.method === "straight_line" && !("annual_rate_percent" in changes)) changes.annual_rate_percent = 0;
    await assets(action).repository.saveCategory(action.context, category.id, inputOf(action, category, changes), key);
    return { id: category.id };
  },
  readBack: categoryReadBack,
  expect: (values) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value?.value ?? ""])),
  notice:
    "Assets already registered keep the policy they were registered with; the change applies to assets registered under it from now on.",
};

// ——— deactivating and reactivating ———

function statusStep(step: "deactivate" | "reactivate"): ActionDefinition {
  const active = step === "reactivate";
  return {
    id: `asset-category.${step}`,
    mode: "step",
    record: "asset-category",
    noun: "asset category",
    label: active ? "Reactivate" : "Deactivate",
    done: active ? "Reactivated" : "Deactivated",
    verbs: [step],
    from: [active ? "inactive" : "active"],
    example: "FAC-001",
    permissions: ["assets.asset.read", "assets.asset.categories"],
    available: (sources) => Boolean(sources.assets?.repository),
    fields: [],
    fresh: true,
    async load(action, identifier) {
      const category = await findCategory(action, identifier);
      return category ? categoryTarget(category) : undefined;
    },
    missing: assetCategoryUpdate.missing!,
    stateLabel: (state) => `is ${state}`,
    async execute(action, _values, key, target) {
      const category = (await findCategory(action, target!.code)) ?? (target!.record as AssetCategory);
      await assets(action).repository.saveCategory(
        action.context,
        category.id,
        inputOf(action, category, { active }),
        key,
      );
      return { id: category.id };
    },
    readBack: categoryReadBack,
    expect: () => ({ state: active ? "active" : "inactive" }),
    notice: active
      ? "Reactivating lets new assets be registered under it again."
      : "Deactivating stops new assets being registered under it. Assets already in it, their depreciation and their history are unchanged.",
    manual: true,
  };
}
export const assetCategorySteps: readonly ActionDefinition[] = [statusStep("deactivate"), statusStep("reactivate")];

// ——— what people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const noun = String.raw`(?:fixed )?asset (?:category|class)`;
const quoted = String.raw`["“']?(.+?)["”']?`;
const createCategory = new RegExp(
  String.raw`${lead}(?:add|create|make|set up|register) (?:a |an )?(?:new )?${noun}(?: (?:called|named) ${quoted})?[.!?]?$`,
  "i",
);
/** A category named by its code (FAC-001), or "asset category <name>". */
const named = String.raw`(?:(?:the )?(?:${noun} )?(FAC-\d{1,10})|(?:the )?${noun} ${quoted}|(?:the )?${quoted} ${noun})`;
const editCategory = new RegExp(String.raw`${lead}(?:edit|change|update|modify|amend) ${named}[.!?]?$`, "i");
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct) (?:the )?([a-z' ()%-]+?) (?:of|on|for) ${named}(?: to (.+?))?[.!?]?$`,
  "i",
);
const statusCategory = new RegExp(
  String.raw`${lead}(deactivate|disable|archive|retire|reactivate|re-activate|activate|enable) ${named}[.!?]?$`,
  "i",
);
const detailKeys: readonly (readonly [RegExp, string])[] = [
  [/^name$/, "name"],
  [/^(?:useful )?life$/, "useful_life_months"],
  [/^(?:depreciation )?method$/, "method"],
  [/^(?:annual |depreciation )?rate(?: \(%\))?$/, "annual_rate_percent"],
  [/^residual(?: value)?(?: (?:%|percent(?:age)?))?$/, "residual_percent"],
  [/^capitali[sz]ation threshold$|^threshold$/, "capitalization_threshold"],
];
const identifierOf = (match: RegExpExecArray, from: number) =>
  (match[from] ?? match[from + 1] ?? match[from + 2])!.trim();

export function matchAssetCategoryRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier?: string; fields?: Record<string, string> } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const created = createCategory.exec(text);
  if (created) return { definition: assetCategoryCreate, request: created[1] ? { fields: { name: created[1] } } : {} };
  const status = statusCategory.exec(text);
  if (status) {
    const step = /^(?:re-?activate|activate|enable)$/i.test(status[1]!) ? 1 : 0;
    return { definition: assetCategorySteps[step]!, request: { identifier: identifierOf(status, 2) } };
  }
  const whole = editCategory.exec(text);
  if (whole) return { definition: assetCategoryUpdate, request: { identifier: identifierOf(whole, 1) } };
  const detail = editDetail.exec(text);
  if (detail) {
    const key = detailKeys.find(([pattern]) => pattern.test(detail[1]!.trim().toLowerCase()))?.[1];
    if (!key) return undefined;
    return {
      definition: assetCategoryUpdate,
      request: { identifier: identifierOf(detail, 2), ...(detail[5] ? { fields: { [key]: detail[5] } } : {}) },
    };
  }
  return undefined;
}
