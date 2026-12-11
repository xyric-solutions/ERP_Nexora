import {
  assetDetailsSchema,
  assetEventActionSchema,
  assetEventInputSchema,
  assetQuerySchema,
  type AssetEvent,
  type AssetEventInput,
} from "@nexora/contracts";
import { z } from "zod";
import { assetApproverNames } from "./asset-steps.js";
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
  type RecordChoice,
} from "./fields.js";

/**
 * Asset lifecycle events (assistant plan, Phase FA, FA3): a transfer (a move to another location,
 * department, branch or project), maintenance (an expense), a physical verification, an impairment
 * and a disposal (a sale or scrapping) are drafted here, then submitted, approved or rejected by a
 * checker other than their maker, and posted, through the Fixed Assets lifecycle. Fixed Assets
 * decides: the type's permission to draft, submit and post (transfer, maintain, impair, dispose),
 * assets.asset.approve for a decision, dates between the asset's last financial effect and today,
 * and a post re-checks the preview against the asset as it is (any change since the draft means a
 * new event). Posting is final: any depreciation up to the event's date is posted first, then the
 * event's own journal. Returns and refunds need Accounting's credit-note evidence and stay on the
 * screen (said plainly).
 */

type Assets = NonNullable<ActionContext["sources"]["assets"]>;
const assets = (action: ActionContext) => action.sources.assets as Assets;
type EventType = AssetEventInput["type"];

const typeNames: Record<EventType, string> = {
  transfer: "transfer",
  maintenance: "maintenance",
  verification: "verification",
  impairment: "impairment",
  disposal: "disposal",
  return: "return",
  refund: "refund",
};
/** The lifecycle permission a type needs to draft, submit and post (as Fixed Assets checks it). */
export const eventPermission: Record<EventType, string> = {
  transfer: "assets.asset.transfer",
  maintenance: "assets.asset.maintain",
  verification: "assets.asset.maintain",
  impairment: "assets.asset.impair",
  disposal: "assets.asset.dispose",
  return: "assets.asset.return",
  refund: "assets.asset.return",
};
export const eventStateNames: Record<string, string> = {
  draft: "Draft",
  submitted: "Waiting for approval",
  approved: "Approved, not yet posted",
  rejected: "Rejected",
  posted: "Posted",
};
const evidenceNote = "None: evidence attachments are uploaded on the Fixed Assets screen.";
const assignmentKeys = ["location", "department", "branch", "project"] as const;
type AssignmentKey = (typeof assignmentKeys)[number];
const optionLists = {
  location: "locations",
  department: "departments",
  branch: "branches",
  project: "projects",
} as const;

// ——— the asset an event is for ———

/** Assets in service (active or fully depreciated), with what an event on one needs to know. */
async function inServiceAssets(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const { items } = await assets(action).repository.list(
    action.context,
    assetQuerySchema.parse({ company_id: action.company, search: search.slice(0, 100), limit: 50 }),
  );
  return items
    .filter((asset) => asset.status === "active" || asset.status === "fully_depreciated")
    .map((asset) => {
      const carrying = (Number(asset.cost) - Number(asset.accumulated_depreciation) - Number(asset.impairment)).toFixed(
        asset.decimal_places,
      );
      const earliest = [asset.in_service_date, asset.assignment_date, asset.last_financial_date].sort().at(-1)!;
      return {
        value: asset.id,
        code: asset.code,
        name: asset.details.name,
        label: `${asset.code} · ${asset.details.name}`,
        meta: {
          version: String(asset.version),
          currency: asset.base_currency,
          carrying,
          earliest,
          condition: asset.details.condition,
          assignment: JSON.stringify(asset.assignment),
          asset_account: asset.category.asset_account_id,
          accumulated_account: asset.category.accumulated_account_id,
        },
      };
    });
}
const assetField = (prompt: string): ActionField =>
  recordField("asset", "Asset", prompt, (action, search) => inServiceAssets(action, search), {
    noun: "asset in service",
    sends: "asset_id",
  });
const eventDate = (prompt: string): ActionField => dateField("date", "Date", prompt, { notFuture: true });
const reasonText = z.string().trim().max(400);
const noteField = (prompt: string, required = false): ActionField => ({
  ...textField("reason", required ? "Reason" : "Note", prompt, required ? reasonText.min(3) : reasonText, {
    required,
    hint: required ? "Give a reason of 3 to 400 characters." : "Keep the note to 400 characters.",
  }),
  ...(required ? {} : { skipped: "None given" }),
});
const assignmentOf = (values: FieldValues) =>
  JSON.parse(values.asset?.meta?.assignment ?? "{}") as Record<`${AssignmentKey | "custodian"}_id`, string | null>;

/** An assignment chosen from the module's own options (a location, department, branch or project). */
function assignmentField(
  key: AssignmentKey,
  label: string,
  prompt: string,
  sends: string,
  applies?: ActionField["applies"],
) {
  return recordField(
    `${key}_id`,
    label,
    prompt,
    async (action, search) => {
      const options = await assets(action).repository.options(action.context, action.company);
      const wanted = search.toLowerCase();
      return options[optionLists[key]]
        .filter((entry) => !wanted || `${entry.code} ${entry.name}`.toLowerCase().includes(wanted))
        .map((entry) => ({ ...entry, value: entry.id, label: `${entry.code} · ${entry.name}` }));
    },
    { noun: key, required: false, sends, ...(applies ? { applies } : {}) },
  );
}

/** The date is within what Fixed Assets accepts: on or after the asset's last financial effect or move. */
function dateProblem(values: FieldValues) {
  const earliest = values.asset?.meta?.earliest;
  const date = valueOf(values, "date");
  return earliest && date && date < earliest
    ? `The date can't be before ${readableDate(earliest)}: ${values.asset!.display.split(" · ")[0]} already has a financial effect or a move on that day.`
    : undefined;
}

// ——— reading an event back ———

function describeEvent(event: AssetEvent, currency: string) {
  const input = event.input;
  const amount = (value: string) => `${currency} ${money(value)}`;
  switch (input.type) {
    case "transfer":
      return "Transfer to a new assignment";
    case "maintenance":
      return input.treatment === "capital_improvement"
        ? `Capital improvement (added to cost), ${amount(input.cost)}`
        : `${input.maintenance_type} (${input.maintenance_status.replace("_", " ")}), ${amount(input.cost)}`;
    case "verification":
      return `Verification: ${input.result.replace("_", " ")}, condition ${input.condition}`;
    case "impairment":
      return `Impairment to a recoverable amount of ${amount(input.recoverable_amount)} (loss ${amount(event.preview.amount)})`;
    case "disposal": {
      const gain = Number(event.preview.gain);
      return `${input.kind === "sale" ? `Sale for ${amount(input.proceeds)}` : "Scrapped"}, carrying amount ${amount(event.preview.carrying)}, ${gain >= 0 ? "gain" : "loss"} ${amount(String(Math.abs(gain)))}`;
    }
    default:
      return typeNames[input.type];
  }
}

/** An event read back by `<asset id>/<event id>`, with the asset's own facts. */
export async function assetEventReadBack(action: ActionContext, id: string): Promise<ReadBack | undefined> {
  const [assetId, eventId] = id.split("/");
  const { asset, events } = await assets(action).detail(action.context, action.company, assetId!);
  const event = events.find((entry) => entry.id === eventId);
  if (!event) return undefined;
  const state = eventStateNames[event.state] ?? event.state;
  const what = describeEvent(event, asset.base_currency);
  let note: string | undefined;
  if (event.state === "submitted") {
    const names = await assetApproverNames(action, event.maker_id);
    note = `It is waiting for a user with Fixed Assets approval other than its maker to approve it${names ? `: ${names}` : ""}.`;
  } else if (event.state === "approved")
    note = `It is approved; a user with the ${typeNames[event.type]} permission posts it.`;
  else if (event.state === "posted")
    note = event.journal_reference
      ? `It is posted (journal ${event.journal_reference}).`
      : "It is posted; it had nothing to post to the ledger.";
  return {
    name: `for ${asset.code} ${asset.details.name} (${state.toLowerCase()})`,
    evidence: {
      source: "asset",
      record_id: asset.id,
      label: event.code,
      detail: `${typeNames[event.type][0]!.toUpperCase()}${typeNames[event.type].slice(1)} ${state.toLowerCase()} · ${asset.code} ${asset.details.name} · ${what}`,
    },
    facts: {
      state: event.state,
      maker: event.maker_id,
      type: event.type,
      ...("cost" in event.input ? { cost: event.input.cost } : {}),
    },
    ...(note ? { note } : {}),
  };
}

// ——— drafting events ———

interface EventDraft {
  type: Exclude<EventType, "return" | "refund">;
  id: string;
  noun: string;
  label: string;
  fields: ActionField[];
  set: Record<string, string>;
  problem?(values: FieldValues): string | undefined;
  /** The type's own keys, from the answers. */
  input(values: FieldValues): Record<string, unknown>;
  defaultReason: string;
  notice: string;
}

function eventCreate(draft: EventDraft): ActionDefinition {
  return {
    id: draft.id,
    mode: "create",
    record: "asset-event",
    noun: draft.noun,
    label: draft.label,
    permissions: ["assets.asset.read", eventPermission[draft.type]],
    available: (sources) => Boolean(sources.assets?.lifecycle && sources.assets.detail),
    fields: draft.fields,
    form: {
      schema: assetEventInputSchema,
      variant: draft.type,
      set: {
        company_id: "The company in use.",
        expected_version: "The asset's version when it was chosen; the event is refused if the asset changes.",
        type: `A ${draft.type} event.`,
        evidence: evidenceNote,
        ...draft.set,
      },
    },
    problem: (values) => dateProblem(values) ?? draft.problem?.(values),
    async execute(action, values, key) {
      const asset = values.asset!;
      const note = valueOf(values, "reason")?.trim();
      const event = await assets(action).lifecycle.create(
        action.context,
        assetEventInputSchema.parse({
          company_id: action.company,
          asset_id: asset.value,
          expected_version: Number(asset.meta?.version),
          date: values.date!.value,
          reason: (note && note.length >= 3 ? `${draft.defaultReason}: ${note}` : `${draft.defaultReason}.`).slice(
            0,
            500,
          ),
          evidence: [],
          type: draft.type,
          ...draft.input(values),
        }),
        key,
      );
      return { id: `${event.asset_id}/${event.id}` };
    },
    readBack: assetEventReadBack,
    expect: () => ({ state: "draft" }),
    notice: draft.notice,
    nextStep:
      "Next step: submit it for approval. A user with Fixed Assets approval other than you approves it, then it is posted.",
  };
}

const unchangedAssignment = (values: FieldValues) => {
  const current = assignmentOf(values);
  return assignmentKeys.every((key) => !values[`${key}_id`] || values[`${key}_id`]!.value === current[`${key}_id`]);
};

export const assetTransferCreate = eventCreate({
  type: "transfer",
  id: "asset-transfer.create",
  noun: "asset transfer",
  label: "New asset transfer",
  fields: [
    assetField("Which asset is moving? Type its code or name."),
    eventDate("On what date does it move?"),
    assignmentField(
      "location",
      "New location",
      "Where is it moving to? Skip to keep its location.",
      "assignment.location_id",
    ),
    assignmentField(
      "department",
      "New department",
      "Which department will use it? Skip to keep its department.",
      "assignment.department_id",
    ),
    assignmentField("branch", "New branch", "Which branch? Skip to keep its branch.", "assignment.branch_id"),
    assignmentField("project", "New project", "Which project? Skip to keep its project.", "assignment.project_id"),
    noteField("Why is it moving? Skip if you'd rather not say."),
  ],
  set: {
    "assignment.custodian_id":
      "Kept as it is: a custodian is a person (personal data), changed by a transfer on the Fixed Assets screen.",
    reason: 'Recorded as "Transfer recorded through the Nexora assistant" with any note given.',
  },
  problem: (values) =>
    values.asset && unchangedAssignment(values)
      ? `Name at least one new location, department, branch or project: a transfer must change where ${values.asset.display.split(" · ")[0]} is assigned.`
      : undefined,
  input(values) {
    const current = assignmentOf(values);
    return {
      assignment: {
        custodian_id: current.custodian_id ?? null,
        ...Object.fromEntries(
          assignmentKeys.map((key) => [`${key}_id`, values[`${key}_id`]?.value ?? current[`${key}_id`] ?? null]),
        ),
      },
    };
  },
  defaultReason: "Transfer recorded through the Nexora assistant",
  notice:
    "This drafts the transfer. Once approved and posted, the asset's assignment changes from its date; nothing is posted to the ledger.",
});

export const assetMaintenanceCreate = eventCreate({
  type: "maintenance",
  id: "asset-maintenance.create",
  noun: "asset maintenance",
  label: "New asset maintenance",
  fields: [
    assetField("Which asset was maintained? Type its code or name."),
    eventDate("On what date?"),
    textField(
      "maintenance_type",
      "Maintenance",
      "What maintenance was it, for example Oil change or Annual service?",
      z.string().trim().min(2).max(100),
      { required: true, hint: "Describe it in 2 to 100 characters." },
    ),
    choiceField("maintenance_status", "Status", "Is it planned, in progress or completed?", async () => [
      { label: "Completed", value: "completed" },
      { label: "In progress", value: "in_progress" },
      { label: "Planned", value: "planned" },
    ]),
    amountField("cost", "Cost", "What did it cost? Say 0 if nothing.", z.string().regex(/^\d+(?:\.\d+)?$/)),
    textField("description", "Details", "Any details of the work? Skip if none.", assetDetailsSchema.shape.description),
    recordField(
      "supplier_id",
      "Supplier",
      "Which supplier did it? Skip if none.",
      async (action, search) => {
        const { suppliers } = await assets(action).repository.options(action.context, action.company);
        const wanted = search.toLowerCase();
        return suppliers
          .filter((supplier) => !wanted || `${supplier.code} ${supplier.name}`.toLowerCase().includes(wanted))
          .map((supplier) => ({ ...supplier, value: supplier.id, label: `${supplier.code} · ${supplier.name}` }));
      },
      { noun: "supplier", required: false },
    ),
    dateField("next_date", "Next maintenance", "When is it next due for maintenance? Skip if not planned.", {
      required: false,
    }),
  ],
  set: {
    treatment:
      'Expense: the cost is recorded on the asset only. Money added to its cost is a capital improvement ("add a capital improvement").',
    source_line_id: "None: an expensed maintenance reserves no posted amount.",
    reason: 'Recorded as "Maintenance recorded through the Nexora assistant" with any note given.',
  },
  problem(values) {
    const next = valueOf(values, "next_date");
    const date = valueOf(values, "date");
    return next && date && next < date ? "The next maintenance date can't be before this one." : undefined;
  },
  input: (values) => ({
    maintenance_type: values.maintenance_type!.value,
    maintenance_status: values.maintenance_status!.value,
    description: valueOf(values, "description") ?? "",
    cost: values.cost!.value,
    treatment: "expense",
    ...(values.supplier_id ? { supplier_id: values.supplier_id.value } : {}),
    ...(values.next_date ? { next_date: values.next_date.value } : {}),
  }),
  defaultReason: "Maintenance recorded through the Nexora assistant",
  notice:
    "This records the maintenance on the asset's history; it posts nothing. Pay for it as usual, with a bank payment or a supplier bill.",
});

const conditions = [
  ["new", "New"],
  ["used", "Used"],
  ["refurbished", "Refurbished"],
  ["good", "Good"],
  ["fair", "Fair"],
  ["damaged", "Damaged"],
  ["missing", "Missing"],
] as const;
const misplaced = (values: FieldValues) =>
  ["misplaced", "incorrect_assignment"].includes(valueOf(values, "result") ?? "");

export const assetVerificationCreate = eventCreate({
  type: "verification",
  id: "asset-verification.create",
  noun: "asset verification",
  label: "New asset verification",
  fields: [
    assetField("Which asset was verified? Type its code or name."),
    eventDate("On what date was it checked?"),
    choiceField("result", "Result", "What was found?", async () => [
      { label: "Verified where recorded", value: "verified" },
      { label: "Found elsewhere (incorrect assignment)", value: "incorrect_assignment" },
      { label: "Misplaced", value: "misplaced" },
      { label: "Damaged", value: "damaged" },
      { label: "Missing", value: "missing" },
    ]),
    choiceField("condition", "Condition", "What condition is it in?", async () =>
      conditions.map(([value, label]) => ({ value, label })),
    ),
    assignmentField(
      "location",
      "Found at",
      "Where was it found? Skip if not known.",
      "actual_assignment.location_id",
      (scope) => misplaced(scope.values),
    ),
    noteField("Any note from the check? Skip if none."),
  ],
  set: {
    actual_assignment:
      "Its recorded assignment, with the location where it was found when it wasn't where recorded (custodian kept: a person, changed on the screen).",
    reason: 'Recorded as "Verification recorded through the Nexora assistant" with any note given.',
  },
  input(values) {
    const current = assignmentOf(values);
    return {
      result: values.result!.value,
      condition: values.condition!.value,
      actual_assignment: {
        custodian_id: current.custodian_id ?? null,
        department_id: current.department_id ?? null,
        branch_id: current.branch_id ?? null,
        project_id: current.project_id ?? null,
        location_id: values.location_id?.value ?? current.location_id ?? null,
      },
    };
  },
  defaultReason: "Verification recorded through the Nexora assistant",
  notice:
    "This records the physical check. Once posted, the asset's condition is updated and its next verification date cleared; nothing is posted to the ledger.",
});

export const assetImpairmentCreate = eventCreate({
  type: "impairment",
  id: "asset-impairment.create",
  noun: "asset impairment",
  label: "New asset impairment",
  fields: [
    assetField("Which asset is impaired? Type its code or name."),
    eventDate("On what date?"),
    amountField(
      "recoverable_amount",
      "Recoverable amount",
      "What is it worth now (its recoverable amount)? It must be below its carrying amount.",
      z.string().regex(/^\d+(?:\.\d+)?$/),
      {
        async suggest(_action, scope) {
          const meta = scope.values.asset?.meta;
          return meta
            ? [{ label: `Carrying amount: ${meta.currency} ${money(meta.carrying!)}`, value: meta.carrying! }]
            : [];
        },
      },
    ),
    noteField("Why is it impaired?", true),
  ],
  set: { reason: 'Recorded as "Impairment recorded through the Nexora assistant: <reason>".' },
  problem(values) {
    const meta = values.asset?.meta;
    const recoverable = valueOf(values, "recoverable_amount");
    if (!meta || !recoverable) return undefined;
    return Number(recoverable) >= Number(meta.carrying) || sameAmount(recoverable, meta.carrying!)
      ? `The recoverable amount must be below its carrying amount, ${meta.currency} ${money(meta.carrying!)}; otherwise there is nothing to impair.`
      : undefined;
  },
  input: (values) => ({ recoverable_amount: values.recoverable_amount!.value }),
  defaultReason: "Impairment recorded through the Nexora assistant",
  notice:
    "Once approved and posted, the loss (carrying amount less the recoverable amount) is posted to the impairment account, after any depreciation up to the date. It can't be undone from the chat.",
});

/** Asset-type accounts that can hold sale proceeds: not a fixed-asset account (Fixed Assets checks the rest). */
async function proceedsAccounts(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const options = await assets(action).repository.options(action.context, action.company);
  const used = new Set(
    options.categories.flatMap((category) => [
      category.asset_account_id,
      category.accumulated_account_id,
      category.expense_account_id,
      category.impairment_account_id,
      category.gain_account_id,
      category.loss_account_id,
    ]),
  );
  const wanted = search.toLowerCase();
  return options.accounts
    .filter((account) => account.type === "asset" && !account.fixed_asset && !used.has(account.id))
    .filter((account) => !wanted || `${account.code} ${account.name}`.toLowerCase().includes(wanted))
    .map((account) => ({
      value: account.id,
      code: account.code,
      name: account.name,
      label: `${account.code} · ${account.name}`,
    }));
}
const selling = (values: FieldValues) => valueOf(values, "kind") === "sale";

export const assetDisposalCreate = eventCreate({
  type: "disposal",
  id: "asset-disposal.create",
  noun: "asset disposal",
  label: "New asset disposal",
  fields: [
    assetField("Which asset is disposed of? Type its code or name."),
    eventDate("On what date?"),
    choiceField("kind", "Disposal", "Is it sold or scrapped?", async () => [
      { label: "Sold", value: "sale" },
      { label: "Scrapped", value: "scrap" },
    ]),
    amountField("proceeds", "Proceeds", "What was it sold for?", z.string().regex(/^\d+(?:\.\d+)?$/), {
      applies: (scope) => selling(scope.values),
    }),
    recordField(
      "proceeds_account_id",
      "Proceeds receivable account",
      "Which account holds the money due from the buyer? Type its code or name.",
      (action, search) => proceedsAccounts(action, search),
      {
        noun: "receivable account",
        applies: (scope) => selling(scope.values) && Number(valueOf(scope.values, "proceeds") ?? "0") > 0,
      },
    ),
    {
      ...textField("counterparty", "Buyer", "Who bought it? Skip if you'd rather not say.", z.string().trim().max(200)),
      applies: (scope) => selling(scope.values),
    },
    noteField("Any note on the disposal? Skip if none."),
  ],
  set: { reason: 'Recorded as "Disposal recorded through the Nexora assistant" with any note given.' },
  problem(values) {
    if (selling(values) && valueOf(values, "proceeds") && Number(valueOf(values, "proceeds")) <= 0)
      return 'A sale needs proceeds above zero; an asset given away for nothing is scrapped ("Scrapped").';
    return undefined;
  },
  input: (values) => ({
    kind: values.kind!.value,
    proceeds: selling(values) ? values.proceeds!.value : "0",
    ...(selling(values) && values.proceeds_account_id ? { proceeds_account_id: values.proceeds_account_id.value } : {}),
    counterparty: selling(values) ? (valueOf(values, "counterparty") ?? "") : "",
  }),
  defaultReason: "Disposal recorded through the Nexora assistant",
  notice:
    "Once approved and posted, the asset leaves the register: depreciation up to the date is posted first, then its cost, accumulated depreciation and any gain or loss. It can't be undone from the chat.",
});

export const assetEventCreates: readonly ActionDefinition[] = [
  assetTransferCreate,
  assetMaintenanceCreate,
  assetVerificationCreate,
  assetImpairmentCreate,
  assetDisposalCreate,
];

// ——— event steps: submit → approve (or reject, final) → post ———

type Step = "submit" | "approve" | "reject" | "post";
const outcomes: Record<Step, string> = { submit: "submitted", approve: "approved", reject: "rejected", post: "posted" };
const defaultReason: Record<Step, string> = {
  submit: "Submitted for approval through the Nexora assistant.",
  approve: "Approved through the Nexora assistant.",
  reject: "Rejected through the Nexora assistant.",
  post: "Posted through the Nexora assistant.",
};

async function findEvent(action: ActionContext, code: string) {
  return assets(action).reports?.assistantEvent?.(action.context, action.company, code);
}

function eventTarget(event: AssetEvent): ActionTarget {
  return {
    id: event.id,
    code: event.code,
    name: "",
    version: event.version,
    state: event.state,
    record: event,
    values: {},
    facts: [
      { field: "Event", value: `${event.code} · ${typeNames[event.type]} of ${event.asset_code}` },
      { field: "Date", value: readableDate(event.date) },
      { field: "Status", value: eventStateNames[event.state] ?? event.state },
    ],
  };
}

function eventStep(
  step: Step,
  options: {
    label: string;
    done: string;
    verbs: readonly string[];
    from: readonly string[];
    fields: ActionField[];
    notice: string;
  },
): ActionDefinition {
  const checker = step === "approve" || step === "reject";
  return {
    id: `asset-event.${step}`,
    mode: "step",
    record: "asset-event",
    noun: "asset event",
    label: options.label,
    done: options.done,
    verbs: options.verbs,
    from: options.from,
    example: "FAE-001",
    // Submit and post also need the event type's own permission, checked once the event is read.
    permissions: ["assets.asset.read", ...(checker ? ["assets.asset.approve"] : [])],
    available: (sources) => Boolean(sources.assets?.lifecycle && sources.assets.reports?.assistantEvent),
    fields: options.fields,
    notice: options.notice,
    fresh: true,
    offer: (facts, action) =>
      checker
        ? facts.maker !== action.context.actor.userId
        : action.context.actor.permissions.includes(eventPermission[(facts.type ?? "maintenance") as EventType]),
    async load(action, identifier) {
      const event = await findEvent(action, identifier);
      return event ? eventTarget(event) : undefined;
    },
    missing: (identifier) =>
      `I couldn't find an asset event "${identifier.trim()}". Name it by its code, such as FAE-001; ask "asset events waiting for approval" to find one.`,
    stateLabel: (state) => `is ${(eventStateNames[state] ?? state).toLowerCase()}`,
    async ready(action, target) {
      const event = target.record as AssetEvent;
      if (event.type === "return" || event.type === "refund")
        return `${event.code} is an asset ${event.type}: it needs Accounting's credit-note or receipt evidence, so it is taken through on the Fixed Assets screen.`;
      if (checker && event.maker_id === action.context.actor.userId) {
        const names = await assetApproverNames(action, event.maker_id);
        return `You made ${event.code}, so another user with Fixed Assets approval must ${options.verbs[0]} it${names ? `: ${names}` : ""} (Fixed Assets' maker-checker rule).`;
      }
      if (!checker && !action.context.actor.permissions.includes(eventPermission[event.type]))
        return `You can't ${options.verbs[0]} ${event.code}: it is an asset ${typeNames[event.type]}, which needs the Fixed Assets ${typeNames[event.type]} permission.`;
      if (step === "post" && event.date > (await companyToday(action)))
        return `${event.code} is dated ${readableDate(event.date)}, so it can't be posted before then.`;
      return undefined;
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
    given: (target) => ({ _maker: { value: (target.record as AssetEvent).maker_id, display: "" } }),
    async execute(action, values, key, target) {
      // Read again so the version sent is the one it has now.
      const event = (await findEvent(action, target!.code)) ?? (target!.record as AssetEvent);
      const reason = valueOf(values, "reason")?.trim();
      await assets(action).lifecycle.action(
        action.context,
        event.id,
        assetEventActionSchema.parse({
          company_id: action.company,
          expected_version: event.version,
          action: step,
          reason: reason && reason.length >= 3 ? reason : defaultReason[step],
        }),
        key,
      );
      return { id: `${event.asset_id}/${event.id}` };
    },
    readBack: assetEventReadBack,
    expect: () => ({ state: outcomes[step] }),
    refused: () =>
      step === "post"
        ? "If the asset changed since the event was drafted, Fixed Assets refuses it: reject it and draft a new one."
        : undefined,
  };
}

const reasonField = (label: string, prompt: string, required: boolean): ActionField => ({
  ...noteField(prompt, required),
  label,
});

export const assetEventStepActions: readonly ActionDefinition[] = [
  eventStep("submit", {
    label: "Submit for approval",
    done: "Submitted",
    verbs: ["submit", "send"],
    from: ["draft"],
    fields: [],
    notice:
      "Submitting sends it for approval; it can't be changed while it waits. A user with Fixed Assets approval other than its maker approves or rejects it.",
  }),
  eventStep("approve", {
    label: "Approve",
    done: "Approved",
    verbs: ["approve"],
    from: ["submitted"],
    fields: [reasonField("Approval note", "Any approval note? Skip if none.", false)],
    notice: "Approving lets it be posted. Nothing reaches the ledger until it is posted.",
  }),
  eventStep("reject", {
    label: "Reject",
    done: "Rejected",
    verbs: ["reject", "decline"],
    from: ["submitted"],
    fields: [reasonField("Reason", "Why is it rejected?", true)],
    notice: "Rejecting is final for this event: it can't be submitted again. A corrected one is drafted anew.",
  }),
  eventStep("post", {
    label: "Post",
    done: "Posted",
    verbs: ["post"],
    from: ["approved"],
    fields: [],
    notice:
      "Posting is final. Any depreciation the asset still needs up to the event's date is posted first, then the event's own journal (none for a transfer, verification or expensed maintenance), in the period of its date.",
  }),
];

// ——— what people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const code = String.raw`(FA-\d{1,10})`;
const assetWord = String.raw`(?:the )?(?:(?:fixed )?asset )?(?:no\.? |number |#)?`;
const article = String.raw`(?:an? |the )?(?:new )?`;
const patterns: readonly (readonly [
  RegExp,
  (match: RegExpExecArray) => { id: string; fields: Record<string, string> },
])[] = [
  // "Transfer FA-001 to Karachi Site 1", "move asset FA-001 to LOC-002".
  [
    new RegExp(
      String.raw`${lead}(?:transfer|move|relocate|shift) ${assetWord}${code}(?: to (?:the )?(.+?))?[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-transfer.create",
      fields: { asset: match[1]!, ...(match[2] ? { location_id: match[2] } : {}) },
    }),
  ],
  // "Change the location of FA-001 to Karachi Site 1": a move, so a transfer (FA2 said it in words).
  [
    new RegExp(
      String.raw`${lead}(?:change|update|set|move) (?:the )?location (?:of|for) ${assetWord}${code}(?: to (?:the )?(.+?))?[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-transfer.create",
      fields: { asset: match[1]!, ...(match[2] ? { location_id: match[2] } : {}) },
    }),
  ],
  // "Record an asset transfer", "create a transfer for FA-001".
  [
    new RegExp(
      String.raw`${lead}(?:record|create|add|draft|make|start) ${article}(?:fixed )?asset transfer(?: (?:for|of) ${assetWord}${code})?[.!?]?$`,
      "i",
    ),
    (match) => ({ id: "asset-transfer.create", fields: match[1] ? { asset: match[1] } : {} }),
  ],
  // "Record maintenance for FA-001", "service FA-001", "log an asset service".
  [
    new RegExp(
      String.raw`${lead}(?:(?:record|log|add|create|enter) ${article}(?:asset )?(?:maintenance|service|repair)(?: (?:for|on|of) ${assetWord}${code})?|(?:service|maintain|repair) ${assetWord}${code})[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-maintenance.create",
      fields: (match[1] ?? match[2]) ? { asset: (match[1] ?? match[2])! } : {},
    }),
  ],
  // "Verify FA-001", "record a physical verification of FA-001", "FA-001 was found damaged".
  [
    new RegExp(
      String.raw`${lead}(?:verify ${assetWord}${code}|(?:record|log|add|create) ${article}(?:physical |asset )*(?:verification|count|check)(?: (?:for|of) ${assetWord}${code})?)[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-verification.create",
      fields: (match[1] ?? match[2]) ? { asset: (match[1] ?? match[2])! } : {},
    }),
  ],
  // "Impair FA-001", "write down FA-001 to 100,000", "record an impairment of FA-001".
  [
    new RegExp(
      String.raw`${lead}(?:(?:impair|write down) ${assetWord}${code}(?: to (?:pkr |rs\.? )?([\d,]+(?:\.\d+)?))?|(?:record|create|add) ${article}(?:asset )?(?:impairment|write-?down)(?: (?:for|of|on) ${assetWord}${code})?)[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-impairment.create",
      fields: {
        ...((match[1] ?? match[3]) ? { asset: (match[1] ?? match[3])! } : {}),
        ...(match[2] ? { recoverable_amount: match[2] } : {}),
      },
    }),
  ],
  // "Scrap FA-001", "write off FA-001".
  [
    new RegExp(String.raw`${lead}(?:scrap|write off|retire|discard) ${assetWord}${code}[.!?]?$`, "i"),
    (match) => ({ id: "asset-disposal.create", fields: { asset: match[1]!, kind: "Scrapped" } }),
  ],
  // "Sell FA-001 for 50,000", "dispose of FA-001", "record a disposal of FA-001".
  [
    new RegExp(
      String.raw`${lead}(?:sell ${assetWord}${code}(?: for (?:pkr |rs\.? )?([\d,]+(?:\.\d+)?))?|dispose (?:of )?${assetWord}${code}|(?:record|create|add) ${article}(?:asset )?(?:disposal|sale)(?: (?:for|of) ${assetWord}${code})?)[.!?]?$`,
      "i",
    ),
    (match) => ({
      id: "asset-disposal.create",
      fields: {
        ...(match[1] ? { asset: match[1], kind: "Sold" } : {}),
        ...(match[2] ? { proceeds: match[2] } : {}),
        ...(match[3] ? { asset: match[3] } : {}),
        ...(match[4] ? { asset: match[4] } : {}),
      },
    }),
  ],
];
/** "Return FA-001 to the supplier", "refund for FA-001": Accounting's evidence first, so on the screen. */
const returnRequest = new RegExp(
  String.raw`${lead}(?:return ${assetWord}${code}|(?:record|create|add) ${article}(?:asset )?(?:return|refund)\b)`,
  "i",
);
export const assetReturnMessage =
  "Returning an asset to its supplier, and the refund that follows, need Accounting's evidence first: a posted supplier credit note (with the tax reversed) or a posted bank receipt. They are recorded on the asset in Fixed Assets, not from the chat.";

export function matchAssetEventRequest(
  question: string,
  definition: (id: string) => ActionDefinition | undefined,
): { definition: ActionDefinition; request: { fields?: Record<string, string> } } | { message: string } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  if (returnRequest.test(text)) return { message: assetReturnMessage };
  for (const [pattern, read] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const { id, fields } = read(match);
    const found = definition(id);
    if (!found) return undefined;
    return { definition: found, request: Object.keys(fields).length ? { fields } : {} };
  }
  return undefined;
}
