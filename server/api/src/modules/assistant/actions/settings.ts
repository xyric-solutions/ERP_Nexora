import { randomUUID } from "node:crypto";
import {
  createReferenceMasterRequestSchema,
  taxContextRules,
  taxInputSchema,
  taxQuerySchema,
  taxRateSchema,
  taxTypeSchema,
} from "@nexora/contracts";
import {
  choiceField,
  dateField,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionDefinition,
  type ActionField,
  type ReadBack,
} from "./fields.js";

/**
 * Company set-up records (assistant plan, Phase 7, wave D): reporting projects and
 * locations, and tax definitions. These have no approval step in Nexora: they are
 * active once saved, so the summary says so before the user confirms.
 */

// ——— Reporting projects and locations ———

function referenceDefinition(kind: "projects" | "locations"): ActionDefinition {
  const noun = kind === "projects" ? "project" : "location";
  const permission = `master_data.${noun}`;
  return {
    id: `${noun}.create`,
    mode: "create",
    noun,
    label: `New ${noun}`,
    permissions: [`${permission}.manage`, `${permission}.read`],
    available: (sources) => Boolean(sources.masters),
    fields: [
      textField("name", "Name", `What is the ${noun} called?`, createReferenceMasterRequestSchema.shape.name, {
        required: true,
      }),
      textField(
        "code",
        "Code",
        `What code should it have? Skip to number it automatically (${kind === "projects" ? "PRJ" : "LOC"}-###).`,
        createReferenceMasterRequestSchema.shape.code.unwrap(),
        {
          hint: "Use letters, numbers, dots, dashes or underscores, starting with a letter or number.",
          skipped: "Automatic",
        },
      ),
    ],
    form: { schema: createReferenceMasterRequestSchema, set: { company_id: "The company in use." } },
    async execute(action, values, key) {
      const input = createReferenceMasterRequestSchema.parse({
        company_id: action.company,
        name: valueOf(values, "name"),
        ...(values.code ? { code: values.code.value } : {}),
      });
      return (await action.sources.masters!.create(action.context, kind, input, key, randomUUID())).record;
    },
    async readBack(action, id): Promise<ReadBack> {
      const record = await action.sources.masters!.get(action.context, kind, action.company, id);
      return {
        name: record.name,
        evidence: {
          source: noun,
          record_id: record.id,
          label: record.code,
          detail: `${record.status === "active" ? "Active" : "Inactive"} · ${record.name}`,
        },
        facts: { name: record.name, status: record.status },
      };
    },
    expect: (values) => ({ name: valueOf(values, "name")!, status: "active" }),
    notice: `There is no approval step: the ${noun} is active as soon as it is saved.`,
    nextStep: "It is active now and can be chosen on documents.",
  };
}

// ——— Tax definitions ———

/** Where a tax is used, in words; payroll taxes need payroll components and stay on the HR screens. */
const uses: Record<string, string> = {
  "sales:output:recognition": "Tax charged on sales (output tax)",
  "purchases:recoverable:recognition": "Tax paid on purchases and recovered (input tax)",
  "purchases:withholding:recognition": "Withholding tax deducted from supplier invoices",
  "purchases:withholding:settlement": "Withholding tax deducted when paying suppliers",
  "fixed_assets:recoverable:recognition": "Tax paid on fixed assets and recovered",
  "fixed_assets:withholding:recognition": "Withholding tax on fixed asset purchases",
};
const useChoices = taxContextRules
  .map((rule) => `${rule.module}:${rule.treatment}:${rule.trigger}`)
  .filter((value) => uses[value])
  .map((value) => ({ label: uses[value]!, value }));

/** A rate as typed ("18", "18%", "17.5 %"), checked by the tax module's own rule. */
export const percentField = (key: string, label: string, prompt: string, required: boolean): ActionField => ({
  key,
  label,
  prompt,
  required,
  async parse(text) {
    const value = text.trim().replace(/\s*%$/, "");
    const parsed = taxRateSchema.safeParse(value);
    return parsed.success
      ? { value, display: `${value}%` }
      : { error: "Enter a rate from 0 to 100 with at most two decimals, such as 18 or 17.5." };
  },
});
const rateField = percentField("rate", "Rate", "What is the rate, as a percentage (for example 18 or 17.5)?", true);
const additionalRateField = percentField(
  "additional_rate",
  "Additional rate",
  "Is there an additional rate, such as the extra rate for non-filers? Skip if none.",
  false,
);

export const taxDefinitionCreate: ActionDefinition = {
  id: "tax-definition.create",
  mode: "create",
  noun: "tax definition",
  label: "New tax definition",
  permissions: ["finance.tax.manage", "finance.tax_mapping.admin", "finance.tax.read"],
  available: (sources) => Boolean(sources.tax),
  async prepare(action) {
    // Tax mappings change how documents post, so the module allows only company administrators.
    const options = await action.sources.tax!.options(
      action.context,
      taxQuerySchema.parse({ company_id: action.company, limit: 1 }),
    );
    return options.can_manage
      ? undefined
      : {
          status: "help",
          message:
            "Only a company administrator with tax mapping rights can create tax definitions, because they decide how documents post to the ledger. Ask an administrator to add it.",
          links: [],
        };
  },
  fields: [
    textField("name", "Name", "What is the tax called, for example GST 18% on goods?", taxInputSchema.shape.name, {
      required: true,
    }),
    choiceField("tax_type", "Type", "What type of tax is it?", async () =>
      taxTypeSchema.options.filter((type) => type !== "Payroll Tax").map((type) => ({ label: type, value: type })),
    ),
    rateField,
    additionalRateField,
    {
      ...choiceField("use", "Used for", "What is it used for?", async () => useChoices),
      sends: "module",
      alsoSends: ["treatment", "trigger"],
    },
    recordField(
      "account_id",
      "Posting account",
      "Which account does it post to? Type its code or name.",
      async (action, search, scope) => {
        // Recoverable tax is an asset (it is claimed back); everything else is owed, a liability.
        const type = scope.values.use?.value.split(":")[1] === "recoverable" ? "asset" : "liability";
        const { accounts } = await action.sources.tax!.options(
          action.context,
          taxQuerySchema.parse({ company_id: action.company, search, limit: 50 }),
        );
        return accounts
          .filter((account) => account.type === type)
          .map((account) => ({
            value: account.id,
            code: account.code,
            name: account.name,
            label: `${account.code} · ${account.name}`,
          }));
      },
      { noun: "tax account" },
    ),
    dateField("effective_date", "Effective from", "From what date does it apply?"),
    textField("description", "Description", "Any description? Skip if none.", taxInputSchema.shape.description),
    textField(
      "print_label",
      "Print label",
      "What should documents print for it, such as GST? Skip to use the name.",
      taxInputSchema.shape.print_label,
      { hint: "Enter up to 60 characters." },
    ),
  ],
  form: {
    schema: taxInputSchema,
    set: {
      company_id: "The company in use.",
      status: "Active, the screen's default.",
      reason: 'Recorded as "Created through the Nexora assistant." for the audit trail.',
      payroll_component_id: "Only for payroll taxes, which the chat doesn't offer: they stay on the HR screens.",
      payroll_basis_component_id: "Only for payroll taxes, as above.",
    },
    later: { region_code: "Phase A: the tax region, from the tax configuration's regions." },
  },
  problem(values) {
    const rate = values.rate?.value;
    const extra = values.additional_rate?.value;
    return rate && extra && Number(extra) > Number(rate)
      ? "The additional rate can't be higher than the rate."
      : undefined;
  },
  async execute(action, values, key) {
    const [module, treatment, trigger] = valueOf(values, "use")!.split(":");
    const input = taxInputSchema.parse({
      company_id: action.company,
      name: valueOf(values, "name"),
      tax_type: valueOf(values, "tax_type"),
      rate: valueOf(values, "rate"),
      module,
      treatment,
      trigger,
      account_id: valueOf(values, "account_id"),
      effective_date: valueOf(values, "effective_date"),
      ...(values.additional_rate ? { additional_rate: values.additional_rate.value } : {}),
      ...(values.description ? { description: values.description.value } : {}),
      ...(values.print_label ? { print_label: values.print_label.value } : {}),
      reason: "Created through the Nexora assistant.",
    });
    return action.sources.tax!.save(action.context, input, key);
  },
  async readBack(action, id): Promise<ReadBack> {
    const tax = await action.sources.tax!.get(action.context, action.company, id);
    return {
      name: `${tax.name} (${Number(tax.rate)}%, from ${readableDate(tax.effective_date)})`,
      evidence: {
        source: "tax-definition",
        record_id: tax.id,
        label: tax.code,
        detail: `${tax.status === "active" ? "Active" : "Inactive"} · ${tax.name} · ${Number(tax.rate)}% · ${tax.account_code} ${tax.account_name}`,
      },
      facts: { name: tax.name, rate: tax.rate, status: tax.status, account: tax.account_id },
    };
  },
  expect: (values) => ({
    name: valueOf(values, "name")!,
    rate: valueOf(values, "rate")!,
    status: "active",
    account: valueOf(values, "account_id")!,
  }),
  notice:
    "There is no approval step: the tax is active as soon as it is saved, for documents dated on or after its effective date.",
  nextStep: "It is active now. You can review it in Finance › Taxes.",
};

export const settingsActions: readonly ActionDefinition[] = [
  referenceDefinition("projects"),
  referenceDefinition("locations"),
  taxDefinitionCreate,
];
