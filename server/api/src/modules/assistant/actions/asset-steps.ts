import {
  assetActionSchema,
  assetDetailsSchema,
  assetDraftPolicySchema,
  assetPolicyStart,
  assetQuerySchema,
  assetUpdateSchema,
  type FixedAsset,
} from "@nexora/contracts";
import { z } from "zod";
import { postedLines } from "./assets.js";
import {
  amountField,
  choiceField,
  companyToday,
  dateField,
  money,
  readableDate,
  recordField,
  sameAmount,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * A fixed asset after it is drafted (assistant plan, Phase FA, FA2): submitted for approval,
 * approved or rejected (back to draft) by a checker, then activated, and its details changed
 * (its depreciation policy too while it is a draft). Fixed Assets decides: the maker never
 * approves, rejects or activates their own asset (ASSET_SELF_APPROVAL_DENIED), an asset is not
 * activated before its in-service date, and every write carries the version it was read at.
 * The approvers are named instead of trying.
 */

type Assets = NonNullable<ActionContext["sources"]["assets"]>;
const assets = (action: ActionContext) => action.sources.assets as Assets;

export const assetStateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not yet active",
  active: "Active",
  fully_depreciated: "Fully depreciated",
  returned: "Returned",
  disposed: "Disposed",
};
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const costOf = (asset: FixedAsset) => `${asset.base_currency} ${money(asset.cost)}`;

/** One asset by its code (FA-001) or its exact name, when only one has it. */
export async function findAsset(action: ActionContext, identifier: string): Promise<FixedAsset | undefined> {
  const wanted = identifier.trim().replace(/^["“']|["”']$/g, "");
  const { items } = await assets(action).repository.list(
    action.context,
    assetQuerySchema.parse({ company_id: action.company, search: wanted.slice(0, 100), limit: 20 }),
  );
  const lower = wanted.toLowerCase();
  const byCode = items.filter((item) => item.code.toLowerCase() === lower);
  const byName = items.filter((item) => item.details.name.toLowerCase() === lower);
  const pick = byCode.length === 1 ? byCode[0] : byName.length === 1 ? byName[0] : undefined;
  // Read again by id: the list may be filtered, the detail is the record as it is now.
  return pick ? (await assets(action).detail(action.context, action.company, pick.id)).asset : undefined;
}

/** Who may approve, reject or activate what this maker made (anyone with approval but the maker), in words. */
export async function assetApproverNames(action: ActionContext, maker: string) {
  const reports = assets(action).reports;
  if (!reports?.assistantApprovers) return "";
  const people = await reports.assistantApprovers(action.context, action.company, maker);
  return people.length
    ? list(people.slice(0, 4).map((person) => person.name)) + (people.length > 4 ? " or others" : "")
    : "";
}

function assetTarget(asset: FixedAsset): ActionTarget {
  return {
    id: asset.id,
    code: asset.code,
    name: asset.details.name,
    version: asset.version,
    state: asset.status,
    record: asset,
    values: {},
    facts: [
      { field: "Asset", value: `${asset.code} · ${asset.details.name}` },
      { field: "Category", value: asset.category_name },
      { field: "Cost", value: costOf(asset) },
      { field: "In service from", value: readableDate(asset.in_service_date) },
      { field: "Status", value: assetStateNames[asset.status] ?? asset.status },
    ],
  };
}

type Step = "submit" | "approve" | "reject" | "activate";
const checkerSteps: readonly Step[] = ["approve", "reject", "activate"];
const permissionOf: Record<Step, string> = {
  submit: "assets.asset.create",
  approve: "assets.asset.approve",
  reject: "assets.asset.approve",
  activate: "assets.asset.approve",
};
const outcomes: Record<Step, string> = {
  submit: "submitted",
  approve: "approved",
  reject: "draft",
  activate: "active",
};
const defaultReason: Record<Step, string> = {
  submit: "Submitted for approval through the Nexora assistant.",
  approve: "Approved through the Nexora assistant.",
  reject: "Rejected through the Nexora assistant.",
  activate: "Activated through the Nexora assistant.",
};

/** The steps the user may take on it now: the state, their permission, and never their own asset as checker. */
export function assetSteps(asset: FixedAsset, action: ActionContext): Step[] {
  const can = (permission: string) => action.context.actor.permissions.includes(permission);
  const mine = asset.created_by === action.context.actor.userId;
  const steps: Step[] = [];
  if (asset.status === "draft" && can(permissionOf.submit)) steps.push("submit");
  if (asset.status === "submitted" && !mine && can(permissionOf.approve)) steps.push("approve", "reject");
  if (asset.status === "approved" && !mine && can(permissionOf.activate)) steps.push("activate");
  return steps;
}

export async function assetReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const { asset } = await assets(action).detail(action.context, action.company, id);
  const state = assetStateNames[asset.status] ?? asset.status;
  let note: string | undefined;
  if (asset.status === "submitted" || asset.status === "approved") {
    const names = await assetApproverNames(action, asset.created_by);
    const what = asset.status === "submitted" ? "approve" : "activate";
    note = names
      ? `It is waiting for a user with Fixed Assets approval other than its maker to ${what} it: ${names}.`
      : `It is waiting for a user with Fixed Assets approval other than its maker to ${what} it.`;
    if (asset.status === "approved" && asset.in_service_date > (await companyToday(action)))
      note += ` It can't be activated before ${readableDate(asset.in_service_date)}, its in-service date.`;
  } else if (asset.status === "active")
    note = `It is in service; depreciation runs from ${readableDate(asset.depreciation_start)}.`;
  return {
    name: `${asset.details.name} (${state.toLowerCase()}, ${costOf(asset)})`,
    evidence: {
      source: "asset",
      record_id: asset.id,
      label: asset.code,
      detail: `${state} · ${asset.details.name} · ${costOf(asset)}`,
    },
    facts: {
      name: asset.details.name,
      cost: asset.cost,
      status: asset.status,
      state: asset.status,
      maker: asset.created_by,
    },
    ...(note ? { note } : {}),
  };
}

// ——— steps: submit → approve (or reject back to draft) → activate ———

const reasonText = z.string().trim().max(500);
const reasonField = (label: string, prompt: string, required: boolean): ActionField => ({
  ...textField("reason", label, prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 500 characters." : "Keep the note to 500 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});

function assetStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: readonly ActionField[];
    notice: string;
  },
): ActionDefinition {
  return {
    id: `asset.${step}`,
    mode: "step",
    record: "asset",
    noun: "fixed asset",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "FA-001",
    permissions: ["assets.asset.read", permissionOf[step]],
    available: (sources) => Boolean(sources.assets?.repository && sources.assets.detail),
    fields: options.fields,
    notice: options.notice,
    // A reason belongs to this asset and this step only.
    fresh: true,
    // Offered to a checker only: never the maker's own asset.
    offer: (facts, action) => !checkerSteps.includes(step) || facts.maker !== action.context.actor.userId,
    async load(action, identifier) {
      const asset = await findAsset(action, identifier);
      return asset ? assetTarget(asset) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find a fixed asset "${identifier.trim()}". Name it by its code, such as FA-001; ask "fixed assets waiting for approval" to find one.`,
    stateLabel: (state) =>
      state === "draft" && step !== "submit"
        ? `is a draft: it is submitted for approval first, then approved and activated by another user`
        : `is ${(assetStateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const asset = target.record as FixedAsset;
      if (checkerSteps.includes(step) && asset.created_by === action.context.actor.userId) {
        const names = await assetApproverNames(action, asset.created_by);
        return `You made ${asset.code}, so another user with Fixed Assets approval must ${options.verbs[0]} it${names ? `: ${names}` : ""} (Fixed Assets' maker-checker rule).`;
      }
      if (step === "activate") {
        const today = await companyToday(action);
        if (asset.in_service_date > today)
          return `${asset.code} can't be activated before its in-service date, ${readableDate(asset.in_service_date)}. Ask again on or after that day.`;
      }
      return undefined;
    },
    // The maker, hidden: whoever submits it, only a user other than its maker may approve it.
    given: (target) => {
      const asset = target.record as FixedAsset;
      return {
        _maker: { value: asset.created_by, display: "" },
        // R3: a draft recorded before it was paid for: its posted payment is asked for now.
        ...(step === "submit" && !asset.source_line_id
          ? {
              _unpaid: {
                value: asset.category.asset_account_id,
                display: asset.cost,
                ...(asset.supplier_id ? { meta: { supplier: asset.supplier_id } } : {}),
              },
            }
          : {}),
      };
    },
    async preview(action, values) {
      if (step !== "submit") return {};
      const names = await assetApproverNames(action, valueOf(values, "_maker") ?? action.context.actor.userId);
      return {
        rows: [
          {
            field: "Can approve it",
            value: names || "Nobody but its maker has Fixed Assets approval in this company yet",
          },
        ],
      };
    },
    async execute(action, values, key, target) {
      // Read again so the version sent is the one it has now.
      const { asset } = await assets(action).detail(action.context, action.company, target!.id);
      const reason = valueOf(values, "reason")?.trim();
      await assets(action).repository.action(
        action.context,
        asset.id,
        assetActionSchema.parse({
          company_id: action.company,
          expected_version: asset.version,
          action: step,
          ...(values.source_line_id ? { source_line_id: values.source_line_id.value } : {}),
          ...(values.supplier_id ? { supplier_id: values.supplier_id.value } : {}),
          reason: reason && reason.length >= 3 ? reason : defaultReason[step],
        }),
        key,
      );
      return { id: asset.id };
    },
    readBack: assetReadBack,
    expect: () => ({ state: outcomes[step] }),
  };
}

export const assetStepActions: readonly ActionDefinition[] = [
  assetStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    fields: [
      recordField(
        "source_line_id",
        "Posted payment",
        "It isn't linked to a payment yet. Which posted bank payment or supplier bill paid for it? Type its reference. If it isn't posted yet, cancel this, post the payment to the asset account first, then submit the asset.",
        async (action, search, scope) =>
          (await postedLines(action, search, scope.values._unpaid?.value)).filter(
            (line) => Number(line.meta?.available) >= Number(scope.values._unpaid?.display ?? 0),
          ),
        { noun: "posted amount", applies: (scope) => Boolean(scope.values._unpaid) },
      ),
      recordField(
        "supplier_id",
        "Supplier",
        "Which supplier was it bought from?",
        async (action, search) => {
          const { suppliers } = await assets(action).repository.options(action.context, action.company);
          const wanted = search.toLowerCase();
          return suppliers
            .filter((supplier) => !wanted || `${supplier.code} ${supplier.name}`.toLowerCase().includes(wanted))
            .map((supplier) => ({ ...supplier, value: supplier.id, label: `${supplier.code} · ${supplier.name}` }));
        },
        {
          noun: "supplier",
          applies: (scope) =>
            Boolean(scope.values._unpaid) &&
            !scope.values._unpaid?.meta?.supplier &&
            Boolean(scope.values.source_line_id) &&
            !scope.values.source_line_id?.meta?.supplier,
        },
      ),
    ],
    notice:
      "Submitting sends it for approval; its details can't be changed while it waits. A user with Fixed Assets approval other than you then approves it or returns it to draft.",
  }),
  assetStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    fields: [reasonField("Approval note", "Any approval note? Skip if none.", false)],
    notice:
      "Approving accepts it into the register. It starts depreciating only once it is activated, on or after its in-service date.",
  }),
  assetStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline", "return"],
    from: ["submitted"],
    fields: [reasonField("Reason", "Why is it rejected?", true)],
    notice: "Rejecting returns it to draft with your reason, so its maker can correct it and submit it again.",
  }),
  assetStep("activate", {
    label: "Activate",
    done: "Activated",
    verbs: ["activate", "put in service"],
    from: ["approved"],
    fields: [],
    notice:
      "Activating puts it in service: it joins the register's net book value and month-end depreciation runs from its depreciation start. It can't be undone; a later change is an asset event.",
  }),
];

// ——— changing an asset: its details; its depreciation policy while it is a draft ———

const conditions = [
  ["new", "New"],
  ["used", "Used"],
  ["refurbished", "Refurbished"],
  ["good", "Good"],
  ["fair", "Fair"],
  ["damaged", "Damaged"],
  ["missing", "Missing"],
] as const;
const operational = [
  ["under_installation", "Under installation"],
  ["in_service", "In service"],
  ["under_maintenance", "Under maintenance"],
] as const;
const textKeys = [
  ["name", "Name", "What is its new name?"],
  ["description", "Description", "What is its new description?"],
  ["brand", "Brand", "What is its brand?"],
  ["model", "Model", "What is its model?"],
  ["serial_number", "Serial number", "What is its serial number?"],
  ["barcode", "Barcode", "What is its barcode or tag number?"],
  ["manufacturer", "Manufacturer", "Who manufactured it?"],
  ["subcategory", "Subcategory", "What is its subcategory?"],
  ["asset_type", "Asset type", "What type of asset is it?"],
  ["uom", "Unit of measure", "What is its unit of measure, such as Each?"],
  ["remarks", "Remarks", "What remarks should it carry?"],
  ["warranty_provider", "Warranty provider", "Who provides its warranty?"],
  ["maintenance_provider", "Maintenance provider", "Who maintains it?"],
] as const;
const dateKeys = [
  ["warranty_start", "Warranty start", "When does its warranty start?"],
  ["warranty_end", "Warranty end", "When does its warranty end?"],
  ["verification_due", "Next verification", "When is it next due for physical verification?"],
] as const;
/** Policy fields: a draft only (Fixed Assets' rule). */
const policyKeys = ["useful_life_months", "residual_value", "in_service_date"] as const;
const isPolicy = (key: string) => (policyKeys as readonly string[]).includes(key);

const lifeText = z
  .string()
  .trim()
  .transform((text) => {
    const years = /^(\d{1,3})\s*(?:years?|yrs?)$/i.exec(text);
    return years ? String(Number(years[1]) * 12) : text.replace(/\s*(?:months?|mths?)$/i, "");
  })
  .pipe(z.coerce.number<string>().int().min(1).max(1200));

const assetUpdateFields: readonly ActionField[] = [
  ...textKeys.map(([key, label, prompt]) =>
    textField(key, label, prompt, assetDetailsSchema.shape[key], {
      ...(key === "name" ? { hint: "Give it a name of 2 to 200 characters." } : {}),
    }),
  ),
  choiceField("condition", "Condition", "What condition is it in?", async () =>
    conditions.map(([value, label]) => ({ value, label })),
  ),
  choiceField("operational_status", "Operational status", "What is its operational status?", async () =>
    operational.map(([value, label]) => ({ value, label })),
  ),
  ...dateKeys.map(([key, label, prompt]) => dateField(key, label, prompt)),
  {
    ...textField("useful_life_months", "Useful life (months)", "What is its useful life, in months?", lifeText, {
      hint: "Give the useful life in months (1 to 1200), such as 60 or 5 years.",
    }),
  },
  amountField(
    "residual_value",
    "Residual value",
    "What is its residual value?",
    assetDraftPolicySchema.shape.residual_value,
  ),
  dateField("in_service_date", "In service from", "When was it put into use?"),
];

function currentValues(asset: FixedAsset): FieldValues {
  const details = asset.details as Record<string, unknown>;
  const values: FieldValues = {};
  for (const [key] of textKeys) {
    const value = String(details[key] ?? "");
    values[key] = value ? { value, display: value } : null;
  }
  const condition = conditions.find(([value]) => value === asset.details.condition);
  values.condition = condition ? { value: condition[0], display: condition[1] } : null;
  const status = operational.find(([value]) => value === asset.details.operational_status);
  values.operational_status = status ? { value: status[0], display: status[1] } : null;
  for (const [key] of dateKeys) {
    const value = details[key] as string | null | undefined;
    values[key] = value ? { value, display: readableDate(value) } : null;
  }
  values.useful_life_months = {
    value: String(asset.useful_life_months),
    display: String(asset.useful_life_months),
  };
  values.residual_value = { value: asset.residual_value, display: money(asset.residual_value) };
  values.in_service_date = { value: asset.in_service_date, display: readableDate(asset.in_service_date) };
  return values;
}

export const assetUpdate: ActionDefinition = {
  id: "asset.update",
  mode: "update",
  record: "asset",
  noun: "fixed asset",
  label: "Change fixed asset",
  permissions: ["assets.asset.read", "assets.asset.edit"],
  available: (sources) => Boolean(sources.assets?.repository && sources.assets.detail),
  fields: assetUpdateFields,
  async load(action, identifier) {
    const asset = await findAsset(action, identifier);
    return asset ? { ...assetTarget(asset), values: currentValues(asset) } : undefined;
  },
  missing: (identifier) => `I couldn't find a fixed asset "${identifier.trim()}". Name it by its code, such as FA-001.`,
  async ready(_action, target) {
    const asset = target.record as FixedAsset;
    if (!["draft", "active", "fully_depreciated"].includes(asset.status))
      return `${asset.code} is ${(assetStateNames[asset.status] ?? asset.status).toLowerCase()}, so its details can't be changed: Fixed Assets allows it only for a draft or an asset in service.${
        asset.status === "submitted" ? " If it needs changing, ask its approver to reject it, then edit it." : ""
      }`;
    return undefined;
  },
  problem(values, target) {
    const asset = target?.record as FixedAsset | undefined;
    if (!asset) return undefined;
    const policy = Object.keys(values).filter(isPolicy);
    if (policy.length && asset.status !== "draft")
      return `${asset.code} is already ${(assetStateNames[asset.status] ?? asset.status).toLowerCase()}, so its useful life, residual value and in-service date can't be changed: Fixed Assets allows that only before it is submitted. A later change is an asset event, such as an impairment.`;
    const life = valueOf(values, "useful_life_months");
    const category = asset.category;
    if (
      life &&
      Number(life) !== asset.useful_life_months &&
      category.inherit_company_policy &&
      category.allow_policy_override === false
    )
      return `The ${category.name} category follows the company's depreciation policy and doesn't allow its useful life to be overridden.`;
    const residual = valueOf(values, "residual_value");
    if (residual && Number(residual) > Number(asset.cost) && !sameAmount(residual, asset.cost))
      return `The residual value can't be more than its cost, ${costOf(asset)}.`;
    const inService = valueOf(values, "in_service_date");
    if (inService && inService < asset.acquisition_date)
      return `It can't be in service before it was acquired, on ${readableDate(asset.acquisition_date)}.`;
    const start = valueOf(values, "warranty_start") ?? asset.details.warranty_start;
    const end = valueOf(values, "warranty_end") ?? asset.details.warranty_end;
    if (start && end && start > end) return "The warranty can't end before it starts.";
    return undefined;
  },
  async execute(action, values, key, target) {
    const { asset } = await assets(action).detail(action.context, action.company, target!.id);
    const details: Record<string, unknown> = { ...asset.details };
    for (const [name, value] of Object.entries(values))
      if (!isPolicy(name)) details[name] = value?.value ?? (dateKeys.some(([d]) => d === name) ? null : "");
    if (details.operational_status === "") delete details.operational_status;
    const policyChanged = Object.keys(values).some(isPolicy);
    const inService = valueOf(values, "in_service_date") ?? asset.in_service_date;
    const changed = Object.keys(values)
      .map((name) => assetUpdateFields.find((field) => field.key === name)?.label.toLowerCase() ?? name)
      .join(", ");
    await assets(action).repository.update(
      action.context,
      asset.id,
      assetUpdateSchema.parse({
        company_id: action.company,
        expected_version: asset.version,
        details: assetDetailsSchema.parse(details),
        ...(policyChanged
          ? {
              depreciation: {
                residual_value: valueOf(values, "residual_value") ?? asset.residual_value,
                useful_life_months: Number(valueOf(values, "useful_life_months") ?? asset.useful_life_months),
                method: asset.method,
                annual_rate_percent: asset.annual_rate_percent,
                in_service_date: inService,
                depreciation_start:
                  inService === asset.in_service_date
                    ? asset.depreciation_start
                    : assetPolicyStart(asset.category, inService),
              },
            }
          : {}),
        reason: `Changed through the Nexora assistant: ${changed}.`.slice(0, 500),
      }),
      key,
    );
    return { id: asset.id };
  },
  async readBack(action, id) {
    const back = await assetReadBack(action, id);
    if (!back) return undefined;
    const { asset } = await assets(action).detail(action.context, action.company, id);
    const now = currentValues(asset);
    return {
      ...back,
      facts: {
        ...back.facts,
        ...Object.fromEntries(Object.entries(now).map(([name, value]) => [name, value?.value ?? ""])),
      },
    };
  },
  expect: (values) => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value?.value ?? ""])),
  notice:
    "Only the details shown change. A change of location, department or custodian is a transfer, and a change to an asset in service's value is an impairment: both are asset events.",
};

/** "Edit FA-121", "change the barcode of FA-001 to TAG-77", "set the useful life of asset FA-121 to 48 months". */
const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const assetCode = String.raw`(FA-\d{1,10})`;
const editWhole = new RegExp(
  String.raw`${lead}(?:edit|change|update|modify|amend|correct|fix) (?:the )?(?:(?:fixed )?asset )?(?:no\.? |number |#)?${assetCode}(?: details)?[.!?]?$`,
  "i",
);
const editDetail = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend|add) (?:the |a |an )?([a-z' -]+?) (?:of|on|for|to) (?:the )?(?:(?:fixed )?asset )?(?:no\.? |number |#)?${assetCode}(?: (?:to|as|=) (.+?))?[.!?]?$`,
  "i",
);
const editKeys: readonly (readonly [RegExp, string])[] = [
  [/^(?:asset )?name$/, "name"],
  [/^description$/, "description"],
  [/^brand$/, "brand"],
  [/^model$/, "model"],
  [/^serial(?: (?:number|no\.?))?$/, "serial_number"],
  [/^(?:barcode|bar code|tag(?: number)?|asset tag)$/, "barcode"],
  [/^manufacturer$/, "manufacturer"],
  [/^sub-?category$/, "subcategory"],
  [/^(?:asset )?type$/, "asset_type"],
  [/^(?:unit of measure|uom|unit)$/, "uom"],
  [/^(?:remarks?|notes?)$/, "remarks"],
  [/^warranty provider$/, "warranty_provider"],
  [/^maintenance provider$/, "maintenance_provider"],
  [/^condition$/, "condition"],
  [/^(?:operational )?status$/, "operational_status"],
  [/^warranty start(?: date)?$/, "warranty_start"],
  [/^warranty (?:end|expiry)(?: date)?$/, "warranty_end"],
  [/^(?:next )?verification(?: due)?(?: date)?$/, "verification_due"],
  [/^useful life$/, "useful_life_months"],
  [/^residual(?: value)?$|^salvage value$/, "residual_value"],
  [/^in-?service date$/, "in_service_date"],
];
/** Moving an asset is a transfer (FA3), never an edit. */
const moveKeys = /^(?:location|department|branch|project|custodian|responsible person|owner|site)$/;
export const assetMoveMessage = (code: string) =>
  `A change of location, department, branch, project or custodian is an asset transfer: it is recorded as an asset event, approved and posted, so the asset's history keeps where it was. Ask "transfer ${code}" to start one.`;

export function matchAssetEditRequest(
  question: string,
):
  | { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } }
  | { message: string }
  | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const whole = editWhole.exec(text);
  if (whole) return { definition: assetUpdate, request: { identifier: whole[1]!.toUpperCase() } };
  const detail = editDetail.exec(text);
  if (!detail) return undefined;
  const what = detail[1]!.trim().toLowerCase();
  const code = detail[2]!.toUpperCase();
  if (moveKeys.test(what)) return { message: assetMoveMessage(code) };
  const key = editKeys.find(([pattern]) => pattern.test(what))?.[1];
  if (!key) return undefined;
  return {
    definition: assetUpdate,
    request: { identifier: code, ...(detail[3] ? { fields: { [key]: detail[3] } } : {}) },
  };
}

/** "Activate FA-121", "put asset FA-121 in service": activating said in words the generic grammar doesn't read. */
const putInService = new RegExp(
  String.raw`${lead}(?:put|place|bring) (?:the )?(?:(?:fixed )?asset )?${assetCode} (?:in|into) (?:service|use)[.!?]?$`,
  "i",
);
export function matchAssetStepRequest(
  question: string,
): { definition: ActionDefinition; request: { identifier: string } } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  const match = putInService.exec(text);
  return match ? { definition: assetStepActions[3]!, request: { identifier: match[1]!.toUpperCase() } } : undefined;
}
