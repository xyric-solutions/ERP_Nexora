import {
  assetCreateSchema,
  assetDetailsSchema,
  assetEventInputSchema,
  assetPolicyStart,
  assetQuerySchema,
} from "@nexora/contracts";
import {
  amountField,
  choiceField,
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
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Fixed assets (assistant plan, Phase 7, wave C). An asset is registered only from
 * a posted ledger line on a fixed-asset account (a posted bank payment or supplier
 * bill), and money added to an existing asset is a capital improvement event; both
 * are saved as drafts through the fixed-assets module.
 */
const methods: Record<string, string> = {
  straight_line: "straight line",
  reducing_balance: "reducing balance",
  double_declining: "double declining",
};

/** Posted lines with money still to register, optionally only on one asset account. */
export async function postedLines(action: ActionContext, search: string, account?: string): Promise<RecordChoice[]> {
  const { items } = await action.sources.assets!.repository.sources(
    action.context,
    assetQuerySchema.parse({ company_id: action.company, limit: 100 }),
  );
  const wanted = search.toLowerCase();
  return items
    .filter((line) => Number(line.available) > 0 && (!account || line.account_id === account))
    .filter(
      (line) =>
        !wanted ||
        [line.reference, line.entry_number, line.account_name, line.supplier_name ?? ""].some((text) =>
          text.toLowerCase().includes(wanted),
        ),
    )
    .map((line) => ({
      value: line.line_id,
      code: line.reference,
      name: line.entry_number,
      label: `${line.reference} · ${line.account_name} · ${line.base_currency} ${money(line.available)} available · ${readableDate(line.date)}`,
      meta: {
        account: line.account_id,
        available: line.available,
        date: line.date,
        supplier: line.supplier_id ?? "",
        reference: line.reference,
        currency: line.base_currency,
      },
    }));
}

/** Why nothing can be asked yet: the money has to be paid and posted to the asset account first. */
const nothingPosted = (what: string) => ({
  status: "help" as const,
  message: `There is no posted amount left to use for ${what} yet. It has to come from a posted bank payment or supplier bill to the fixed-asset account. Record the payment to the asset account (say "Record a bank payment"), have it approved and posted, then ask me again.`,
  links: [] as never[],
});

/** The amount is within what the posted line still has, and not before it was posted. */
function sourceProblem(values: FieldValues, dateKey: string) {
  const meta = values.source_line_id?.meta;
  const cost = valueOf(values, "cost");
  if (meta?.available && cost && Number(cost) > Number(meta.available) && !sameAmount(cost, meta.available))
    return `The cost is more than the ${money(meta.available)} still available on ${meta.reference}.`;
  const date = valueOf(values, dateKey);
  if (meta?.date && date && date < meta.date)
    return `The date can't be before ${readableDate(meta.date)}, when ${meta.reference} was posted.`;
  return undefined;
}

/** An optional assignment of a new asset (department, branch or project), chosen from the module's own options. */
function assignmentField(key: "department" | "branch" | "project", label: string, prompt: string): ActionField {
  const list = ({ department: "departments", branch: "branches", project: "projects" } as const)[key];
  return recordField(
    `${key}_id`,
    label,
    prompt,
    async (action, search) => {
      const options = await action.sources.assets!.repository.options(action.context, action.company);
      const wanted = search.toLowerCase();
      return options[list]
        .filter((entry) => !wanted || `${entry.code} ${entry.name}`.toLowerCase().includes(wanted))
        .map((entry) => ({ ...entry, value: entry.id, label: `${entry.code} · ${entry.name}` }));
    },
    { noun: key, required: false, sends: `units.assignment.${key}_id` },
  );
}

/** Optional descriptive details of a new asset, each checked by the module's schema for it. */
const detailFields: ActionField[] = (
  [
    ["description", "Description", "Any description of it? Skip if none."],
    ["brand", "Brand", "What brand is it? Skip if not known."],
    ["model", "Model", "What model is it? Skip if not known."],
    ["serial_number", "Serial number", "What is its serial number? Skip if none."],
    ["manufacturer", "Manufacturer", "Who manufactured it? Skip if not known."],
  ] as const
).map(([key, label, prompt]) => ({
  ...textField(key, label, prompt, assetDetailsSchema.shape[key]),
  sends: `units.details.${key}`,
}));

export const assetCreate: ActionDefinition = {
  id: "asset.create",
  mode: "create",
  // FA2: its submit step is offered once it is saved.
  record: "asset",
  noun: "fixed asset",
  label: "New fixed asset",
  permissions: ["assets.asset.create", "assets.asset.read"],
  available: (sources) => Boolean(sources.assets),
  fields: [
    recordField(
      "source_line_id",
      "Posted payment",
      // Remaining issues, R3: a draft needs no payment; it is linked when the draft is submitted.
      "Which posted bank payment or supplier bill paid for it? Type its reference, or skip if it isn't paid yet: it is then saved as a draft, and the payment is linked when it is submitted.",
      (action, search) => postedLines(action, search),
      { noun: "posted amount", required: false, skipped: "Not paid yet (linked when it is submitted)" },
    ),
    choiceField("category_id", "Category", "Which asset category?", async (action, scope) => {
      const { categories } = await action.sources.assets!.repository.options(action.context, action.company);
      return (
        categories
          // The category must post to the account the amount was posted to; required custom fields cannot be asked here.
          .filter(
            (category) =>
              category.active &&
              (!scope.values.source_line_id ||
                category.asset_account_id === scope.values.source_line_id.meta?.account) &&
              !category.field_definitions?.some((field) => field.required),
          )
          .map((category) => ({
            label: `${category.name} (${methods[category.method]}, ${category.useful_life_months} months)`,
            value: category.id,
          }))
      );
    }),
    recordField(
      "supplier_id",
      "Supplier",
      "Which supplier was it bought from?",
      async (action, search) => {
        const { suppliers } = await action.sources.assets!.repository.options(action.context, action.company);
        const wanted = search.toLowerCase();
        return suppliers
          .filter((supplier) => !wanted || `${supplier.code} ${supplier.name}`.toLowerCase().includes(wanted))
          .map((supplier) => ({ ...supplier, value: supplier.id, label: `${supplier.code} · ${supplier.name}` }));
      },
      {
        noun: "supplier",
        applies: (scope) => Boolean(scope.values.source_line_id) && !scope.values.source_line_id?.meta?.supplier,
      },
    ),
    {
      ...textField(
        "name",
        "Name",
        "What is the asset called, for example Delivery van or Office laptop?",
        assetDetailsSchema.shape.name,
        {
          required: true,
          hint: "Give it a name of 2 to 200 characters.",
        },
      ),
      sends: "units.details.name",
    },
    {
      ...amountField("cost", "Cost", "What is its cost?", assetCreateSchema.shape.units.element.shape.cost, {
        // The whole amount still available is the usual answer.
        async suggest(_action, scope) {
          const available = scope.values.source_line_id?.meta?.available;
          return available ? [{ label: money(available), value: available }] : [];
        },
      }),
      sends: "units.cost",
    },
    {
      ...choiceField("condition", "Condition", "What condition is it in?", async () => [
        { label: "New", value: "new" },
        { label: "Used", value: "used" },
        { label: "Refurbished", value: "refurbished" },
      ]),
      sends: "units.details.condition",
      usual: async () => "New",
    },
    {
      ...dateField("in_service_date", "In service from", "When was it put into use?"),
      sends: "units.in_service_date",
      usual: async () => "today",
    },
    recordField(
      "location_id",
      "Location",
      "Where is it kept? Skip if you'd rather set it later.",
      async (action, search) => {
        const { locations } = await action.sources.assets!.repository.options(action.context, action.company);
        const wanted = search.toLowerCase();
        return locations
          .filter((location) => !wanted || `${location.code} ${location.name}`.toLowerCase().includes(wanted))
          .map((location) => ({ ...location, value: location.id, label: `${location.code} · ${location.name}` }));
      },
      { noun: "location", required: false, sends: "units.assignment.location_id" },
    ),
    // FA2: the rest of its assignment; a custodian is a person, set by a transfer on the screen.
    assignmentField("department", "Department", "Which department uses it? Skip if none."),
    assignmentField("branch", "Branch", "Which branch is it at? Skip if none."),
    assignmentField("project", "Project", "Is it for a project? Skip if not."),
    ...detailFields,
  ],
  form: {
    schema: assetCreateSchema,
    set: {
      company_id: "The company in use.",
      reason: 'Recorded as "Registered from <reference> through the Nexora assistant." for the audit trail.',
      "units.unit_id": "Given by the module to the new asset.",
      "units.residual_value": "The chosen category's residual share of the cost, as the screen fills it.",
      "units.useful_life_months": "The chosen category's policy, as the screen fills it.",
      "units.method": "The chosen category's policy, as above.",
      "units.annual_rate_percent": "The chosen category's policy, as above.",
      "units.depreciation_start": "From the in-service date and the category's policy, as above.",
      // FA2: added afterwards by editing the draft ("change the barcode of FA-121 to …"), so a new asset asks only what registers it.
      ...Object.fromEntries(
        [
          "subcategory",
          "asset_type",
          "uom",
          "barcode",
          "operational_status",
          "warranty_provider",
          "warranty_start",
          "warranty_end",
          "maintenance_provider",
          "verification_due",
          "remarks",
        ].map((key) => [
          `units.details.${key}`,
          'Left blank; set afterwards by asking to edit the asset ("change the barcode of FA-121 to …").',
        ]),
      ),
      "units.details.responsible_person":
        "Not asked: a person (personal data, never read from the chat by Gemini); set on the Fixed Assets screen.",
      "units.assignment.custodian_id": "Not asked: a person, as above; set on the screen or by an asset transfer.",
      "units.details.custom_fields":
        "Not asked: categories with required custom fields aren't offered; optional ones are filled on the screen.",
      "units.details.evidence": "None: evidence attachments are uploaded on the Fixed Assets screen.",
    },
  },
  problem: (values) => sourceProblem(values, "in_service_date"),
  async execute(action, values, key) {
    const options = await action.sources.assets!.repository.options(action.context, action.company);
    const category = options.categories.find((entry) => entry.id === values.category_id!.value);
    if (!category) throw Object.assign(new Error("The asset category is no longer available."), { status: 409 });
    const cost = values.cost!.value;
    const scale = 10 ** (options.decimal_places ?? 2);
    // The category's residual share of the cost, rounded down to the currency's decimals.
    const residual = (Math.floor(((Number(cost) * category.residual_percent) / 100) * scale) / scale).toFixed(
      options.decimal_places ?? 2,
    );
    const inService = values.in_service_date!.value;
    const input = assetCreateSchema.parse({
      company_id: action.company,
      category_id: category.id,
      ...(values.source_line_id ? { source_line_id: values.source_line_id.value } : {}),
      ...(values.supplier_id ? { supplier_id: values.supplier_id.value } : {}),
      ...(values.source_line_id?.meta?.supplier ? { supplier_id: values.source_line_id.meta.supplier } : {}),
      reason: values.source_line_id
        ? `Registered from ${values.source_line_id.meta?.reference ?? "a posted amount"} through the Nexora assistant.`
        : "Draft recorded before payment through the Nexora assistant.",
      units: [
        {
          details: assetDetailsSchema.parse({
            name: values.name!.value,
            condition: values.condition!.value,
            ...Object.fromEntries(
              detailFields.flatMap((field) => (values[field.key] ? [[field.key, values[field.key]!.value]] : [])),
            ),
            evidence: [],
          }),
          cost,
          residual_value: residual,
          useful_life_months: category.useful_life_months,
          method: category.method,
          annual_rate_percent: category.annual_rate_percent,
          in_service_date: inService,
          depreciation_start: assetPolicyStart(category, inService),
          assignment: {
            location_id: values.location_id?.value ?? null,
            department_id: values.department_id?.value ?? null,
            branch_id: values.branch_id?.value ?? null,
            project_id: values.project_id?.value ?? null,
          },
        },
      ],
    });
    const created = await action.sources.assets!.repository.create(action.context, input, key);
    return { id: created.items[0]!.id };
  },
  async readBack(action, id): Promise<ReadBack> {
    const { asset } = await action.sources.assets!.detail(action.context, action.company, id);
    const amount = `${asset.base_currency} ${money(asset.cost)}`;
    return {
      name: `${asset.details.name} (${asset.status}, ${amount})`,
      evidence: {
        source: "asset",
        record_id: asset.id,
        label: asset.code,
        detail: `${asset.status === "draft" ? "Draft" : asset.status} · ${asset.details.name} · ${amount}`,
      },
      facts: {
        name: asset.details.name,
        cost: asset.cost,
        status: asset.status,
        state: asset.status,
        maker: asset.created_by,
      },
    };
  },
  expect: (values) => ({ name: values.name!.value, cost: values.cost!.value, status: "draft" }),
  nextStep:
    "Next step: submit it for approval. An approver other than you approves and activates it, and depreciation starts once it is active. Barcode, warranty, verification and other details can be added by asking to edit it.",
};

// ——— Capital improvements: money added to an existing asset ———

async function improvableAssets(action: ActionContext, search: string): Promise<RecordChoice[]> {
  const { items } = await action.sources.assets!.repository.list(
    action.context,
    assetQuerySchema.parse({ company_id: action.company, search, limit: 50 }),
  );
  return items
    .filter((asset) => asset.status === "active" || asset.status === "fully_depreciated")
    .map((asset) => ({
      value: asset.id,
      code: asset.code,
      name: asset.details.name,
      label: `${asset.code} · ${asset.details.name}`,
      meta: { account: asset.category.asset_account_id, version: String(asset.version) },
    }));
}

export const assetImprovementCreate: ActionDefinition = {
  id: "asset-improvement.create",
  mode: "create",
  // FA3: its event steps (submit, approve, post) are offered once it is saved.
  record: "asset-event",
  noun: "capital improvement",
  label: "New capital improvement",
  permissions: ["assets.asset.maintain", "assets.asset.read"],
  available: (sources) => Boolean(sources.assets),
  async prepare(action) {
    return (await postedLines(action, "")).length ? undefined : nothingPosted("a capital improvement");
  },
  fields: [
    recordField(
      "asset",
      "Asset",
      "Which asset is the money added to? Type its code or name.",
      (action, search) => improvableAssets(action, search),
      { noun: "active asset", sends: "asset_id" },
    ),
    recordField(
      "source_line_id",
      "Posted amount",
      "Which posted payment or bill paid for the improvement? Type its reference.",
      (action, search, scope) => postedLines(action, search, scope.values.asset?.meta?.account),
      { noun: "posted amount on this asset's account" },
    ),
    amountField(
      "cost",
      "Amount",
      "How much is added to the asset's cost?",
      assetCreateSchema.shape.units.element.shape.cost,
      {
        async suggest(_action, scope) {
          const available = scope.values.source_line_id?.meta?.available;
          return available ? [{ label: money(available), value: available }] : [];
        },
      },
    ),
    dateField("date", "Date", "When was the improvement completed?"),
    textField(
      "description",
      "What was done",
      "What was done, for example New engine fitted?",
      assetDetailsSchema.shape.description,
      {
        required: true,
      },
    ),
    // FA2: who did the work, when the posted amount doesn't already name a supplier.
    recordField(
      "supplier_id",
      "Supplier",
      "Which supplier did the work? Skip if none.",
      async (action, search) => {
        const { suppliers } = await action.sources.assets!.repository.options(action.context, action.company);
        const wanted = search.toLowerCase();
        return suppliers
          .filter((supplier) => !wanted || `${supplier.code} ${supplier.name}`.toLowerCase().includes(wanted))
          .map((supplier) => ({ ...supplier, value: supplier.id, label: `${supplier.code} · ${supplier.name}` }));
      },
      {
        noun: "supplier",
        required: false,
        applies: (scope) => Boolean(scope.values.source_line_id) && !scope.values.source_line_id?.meta?.supplier,
      },
    ),
    dateField("next_date", "Next maintenance", "When is it next due for maintenance? Skip if not planned.", {
      required: false,
    }),
  ],
  form: {
    schema: assetEventInputSchema,
    variant: "maintenance",
    set: {
      company_id: "The company in use.",
      expected_version: "The asset's version when it was chosen.",
      type: "A maintenance event: the screen records capital improvements this way.",
      treatment: "Capital improvement (added to the asset's cost).",
      maintenance_type: 'Recorded as "Capital improvement".',
      maintenance_status: "Completed: the money is already posted.",
      reason: 'Recorded as "Capital improvement recorded through the Nexora assistant: <what was done>".',
      evidence: "None: evidence attachments are uploaded on the Fixed Assets screen.",
    },
  },
  problem: (values) => sourceProblem(values, "date"),
  async execute(action, values, key) {
    const asset = values.asset!;
    const description = values.description!.value;
    const event = await action.sources.assets!.lifecycle.create(
      action.context,
      assetEventInputSchema.parse({
        company_id: action.company,
        asset_id: asset.value,
        expected_version: Number(asset.meta?.version),
        date: values.date!.value,
        reason: `Capital improvement recorded through the Nexora assistant: ${description}`.slice(0, 500),
        evidence: [],
        type: "maintenance",
        maintenance_type: "Capital improvement",
        maintenance_status: "completed",
        description,
        cost: values.cost!.value,
        treatment: "capital_improvement",
        source_line_id: values.source_line_id!.value,
        ...(values.supplier_id
          ? { supplier_id: values.supplier_id.value }
          : values.source_line_id?.meta?.supplier
            ? { supplier_id: values.source_line_id.meta.supplier }
            : {}),
        ...(values.next_date ? { next_date: values.next_date.value } : {}),
      }),
      key,
    );
    return { id: `${event.asset_id}/${event.id}` };
  },
  async readBack(action, id): Promise<ReadBack | undefined> {
    const [assetId, eventId] = id.split("/");
    const { asset, events } = await action.sources.assets!.detail(action.context, action.company, assetId!);
    const event = events.find((entry) => entry.id === eventId);
    if (!event) return undefined;
    const cost = String((event.input as { cost?: string }).cost ?? "0");
    return {
      name: `for ${asset.code} ${asset.details.name} (${event.state}, ${asset.base_currency} ${money(cost)})`,
      evidence: {
        source: "asset",
        record_id: asset.id,
        label: event.code,
        detail: `Capital improvement ${event.state} · ${asset.code} ${asset.details.name} · ${asset.base_currency} ${money(cost)}`,
      },
      facts: { cost, state: event.state, maker: event.maker_id, type: event.type },
    };
  },
  expect: (values) => ({ cost: values.cost!.value, state: "draft" }),
  nextStep:
    "Next step: submit it for approval. A user with Fixed Assets approval other than you approves it, then it is posted.",
};
