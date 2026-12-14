import { taxInputSchema, taxQuerySchema, taxStatusSchema, taxUpdateSchema, type TaxDetail } from "@nexora/contracts";
import { z } from "zod";
import {
  companyToday,
  dateField,
  readableDate,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";
import { percentField, taxDefinitionCreate } from "./settings.js";

/**
 * Changing a tax definition from the chat (assistant plan, Phase A, A4). Finance never edits a tax
 * in place: a change is a new revision from an effective date (today unless another is given, and
 * never before the last revision's), so documents already dated keep the rate they used. Removing a
 * tax inactivates it. Only a company administrator with tax-mapping rights may change taxes, and
 * payroll taxes stay on the HR screens. There is no approval step.
 */

const tax = (action: ActionContext) => action.sources.tax!;
const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const percent = (rate: string) => `${Number(rate)}%`;
const cleaned = (identifier: string) =>
  identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .replace(/^(?:the )?tax(?: definition| rate)?\s+/i, "")
    .trim();

/** A tax by its code (TAX-001) or exact name, else the only one whose name contains the words. */
async function findTax(action: ActionContext, identifier: string): Promise<TaxDetail | undefined> {
  const wanted = cleaned(identifier);
  if (!wanted) return undefined;
  const code = /^TAX-\d{3,}$/i.test(wanted);
  const found = await tax(action).list!(
    action.context,
    taxQuerySchema.parse({ company_id: action.company, ...(code ? {} : { search: wanted }), limit: 100 }),
  );
  const lower = wanted.toLowerCase();
  const exact = found.items.filter((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower);
  const pick = exact.length === 1 ? exact[0] : !code && found.items.length === 1 ? found.items[0] : undefined;
  return pick && tax(action).get(action.context, action.company, pick.id);
}

function taxTarget(detail: TaxDetail, values: ActionTarget["values"] = {}): ActionTarget {
  return {
    id: detail.id,
    code: detail.code,
    name: detail.name,
    version: detail.version,
    state: detail.status,
    record: detail,
    values,
    facts: [
      { field: "Tax", value: `${detail.code} · ${detail.name}` },
      { field: "Rate", value: percent(detail.rate) },
      { field: "Account", value: `${detail.account_code} · ${detail.account_name}` },
      { field: "In force from", value: readableDate(detail.effective_date) },
      { field: "Status", value: detail.status === "active" ? "Active" : "Inactive" },
    ],
  };
}

/** Why a tax can't be changed from the chat, if it can't. */
async function taxReady(action: ActionContext, target: ActionTarget) {
  const detail = target.record as TaxDetail;
  if (detail.module === "payroll")
    return `${detail.code} · ${detail.name} is a payroll tax: it is tied to payroll components, so change it on the HR screens.`;
  const options = await tax(action).options(
    action.context,
    taxQuerySchema.parse({ company_id: action.company, limit: 1 }),
  );
  return options.can_manage
    ? undefined
    : "Only a company administrator with tax mapping rights can change taxes, because they decide how documents post to the ledger. Ask an administrator to change it.";
}

const missing = (identifier: string) =>
  `I couldn't find exactly one tax "${cleaned(identifier)}". Use its code (for example TAX-001) or exact name; ask "list taxes" to see them.`;

const reasonSchema = z.string().trim().min(3).max(500);

const readBack = (action: ActionContext, id: string) => taxDefinitionCreate.readBack(action, id) as Promise<ReadBack>;

const taxUpdate: ActionDefinition = {
  id: "tax-definition.update",
  mode: "update",
  record: "tax-definition",
  noun: "tax",
  label: "Change tax",
  permissions: ["finance.tax.read", "finance.tax.manage", "finance.tax_mapping.admin"],
  available: (sources) => Boolean(sources.tax?.list),
  fields: [
    textField("name", "Name", "What should it be called?", taxInputSchema.shape.name, {
      required: true,
      hint: "Enter a name of up to 200 characters.",
    }),
    percentField("rate", "Rate", "What is the new rate, as a percentage (for example 17 or 17.5)?", true),
    percentField("additional_rate", "Additional rate", "What is the additional rate (0 for none)?", true),
    textField(
      "description",
      "Description",
      "What is the new description?",
      taxInputSchema.shape.description.removeDefault(),
      {
        hint: "Enter up to 2,000 characters.",
      },
    ),
    textField(
      "print_label",
      "Print label",
      "What should documents print for it?",
      taxInputSchema.shape.print_label.unwrap(),
      {
        hint: "Enter up to 60 characters.",
      },
    ),
    dateField("effective_date", "Applies from", "From what date does the change apply?"),
    textField("reason", "Reason", "Why is it changing?", reasonSchema, {
      hint: "Give a reason of 3 to 500 characters.",
    }),
  ] satisfies ActionField[],
  async load(action, identifier) {
    const detail = await findTax(action, identifier);
    return (
      detail &&
      taxTarget(detail, {
        name: { value: detail.name, display: detail.name },
        rate: { value: detail.rate, display: percent(detail.rate) },
        additional_rate: { value: detail.additional_rate, display: percent(detail.additional_rate) },
        description: { value: detail.description, display: shown(detail.description) },
        print_label: { value: detail.print_label, display: shown(detail.print_label) },
        effective_date: { value: detail.effective_date, display: readableDate(detail.effective_date) },
      })
    );
  },
  ready: taxReady,
  missing,
  problem(values, target) {
    const detail = target?.record as TaxDetail | undefined;
    if (!detail) return undefined;
    const rate = Number(valueOf(values, "rate") ?? detail.rate);
    const extra = Number(valueOf(values, "additional_rate") ?? detail.additional_rate);
    if (extra > rate) return "The additional rate can't be higher than the rate.";
    const from = valueOf(values, "effective_date");
    if (from && from < detail.effective_date)
      return `The change can't apply before ${readableDate(detail.effective_date)}, when the current rate took effect.`;
    return undefined;
  },
  notice:
    "Finance keeps the old details in the tax's history: the change applies from today unless you change the date it applies from, and documents dated before then keep the old rate. Finance refuses a date before its latest posted use.",
  async execute(action, values, key, target) {
    const detail = target!.record as TaxDetail;
    const today = await companyToday(action);
    const from = valueOf(values, "effective_date") ?? (today > detail.effective_date ? today : detail.effective_date);
    const input = taxUpdateSchema.parse({
      expected_version: detail.version,
      company_id: action.company,
      name: valueOf(values, "name") ?? detail.name,
      tax_type: detail.tax_type,
      rate: valueOf(values, "rate") ?? detail.rate,
      additional_rate: valueOf(values, "additional_rate") ?? detail.additional_rate,
      ...(detail.region_code ? { region_code: detail.region_code } : {}),
      print_label: "print_label" in values ? (valueOf(values, "print_label") ?? "") : detail.print_label,
      description: "description" in values ? (valueOf(values, "description") ?? "") : detail.description,
      module: detail.module,
      treatment: detail.treatment,
      trigger: detail.trigger,
      account_id: detail.account_id,
      effective_date: from,
      status: detail.status,
      reason: valueOf(values, "reason") || "Changed through the Nexora assistant.",
    });
    const saved = await tax(action).save(action.context, input, key, detail.id);
    return { id: saved.id };
  },
  readBack,
  expect: (values) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(([key]) => ["name", "rate"].includes(key))
        .map(([key, value]) => [key, key === "rate" ? Number(value?.value).toFixed(2) : (value?.value ?? "")]),
    ),
};

function taxStatus(id: "activate" | "deactivate"): ActionDefinition {
  const activate = id === "activate";
  return {
    id: `tax-definition.${id}`,
    mode: "step",
    record: "tax-definition",
    noun: "tax",
    label: activate ? "Activate" : "Deactivate",
    done: activate ? "Activated" : "Deactivated",
    verbs: activate
      ? ["activate", "reactivate", "enable"]
      : ["deactivate", "inactivate", "remove", "delete", "disable"],
    from: activate ? ["inactive"] : ["active"],
    example: "TAX-012",
    permissions: ["finance.tax.read", "finance.tax.manage", "finance.tax_mapping.admin"],
    fields: [
      textField(
        "reason",
        "Reason",
        activate ? "Why is it being activated again?" : "Why is it being deactivated?",
        reasonSchema,
        {
          required: true,
          hint: "Give a reason of 3 to 500 characters.",
        },
      ),
    ],
    fresh: true,
    offer: () => false,
    notice: activate
      ? "Once active it is offered on documents again, from its effective date."
      : "Deactivating keeps the tax and its history, but new documents can't use it. Finance never deletes a tax.",
    available: (sources) => Boolean(sources.tax?.list && sources.tax.status),
    load: async (action, identifier) => {
      const detail = await findTax(action, identifier);
      return detail && taxTarget(detail);
    },
    ready: taxReady,
    missing,
    async execute(action, values, key, target) {
      const saved = await tax(action).status!(
        action.context,
        target!.id,
        taxStatusSchema.parse({
          company_id: action.company,
          expected_version: target!.version,
          status: activate ? "active" : "inactive",
          reason: valueOf(values, "reason"),
        }),
        key,
      );
      return { id: saved.id };
    },
    readBack,
    expect: () => ({ status: activate ? "active" : "inactive" }),
  };
}

export const taxChangeActions: readonly ActionDefinition[] = [
  taxUpdate,
  taxStatus("activate"),
  taxStatus("deactivate"),
];

// ——— what people ask for ———

const because = String.raw`(?:[,.]? (?:because|as|reason:?|since) (.+?))?`;
/** A tax by its code or name; never "tax from invoice …" (a document's tax, not a definition). */
const taxNamed = String.raw`(?:(?:the )?tax(?: definition| rate)? (?!(?:from|on|of|in|for) )["“']?(.+?)["”']?|(TAX-\d{3,}))`;
const statusWords = new RegExp(
  String.raw`${lead}(activate|reactivate|re-activate|enable|deactivate|inactivate|disable|remove|delete) ${taxNamed}${because}[.!?]?$`,
  "i",
);
/** "Change the rate of tax TAX-001 to 17%", "set the rate of GST 18% on goods to 17" (a name with a tax word). */
const detailWords = new RegExp(
  String.raw`${lead}(?:change|update|set|correct|fix|amend|revise) (?:the )?(rate|additional rate|name|description|print label|label|effective date) (?:of|on|for) (?:${taxNamed}|(?:the )?["“']?(.*?\b(?:gst|wht|vat|excise|duty|withholding|sales tax|further tax)\b.*?)["”']?) to (.+?)${because}[.!?]?$`,
  "i",
);
const renameWords = new RegExp(String.raw`${lead}rename ${taxNamed} (?:to|as) ["“']?(.+?)["”']?[.!?]?$`, "i");
const editWords = new RegExp(String.raw`${lead}(?:edit|change|update|modify|amend|revise) ${taxNamed}[.!?]?$`, "i");
const detailKeys: Record<string, string> = {
  rate: "rate",
  "additional rate": "additional_rate",
  name: "name",
  description: "description",
  "print label": "print_label",
  label: "print_label",
  "effective date": "effective_date",
};
const byId = (id: string) => taxChangeActions.find((definition) => definition.id === id)!;
type Matched = { definition: ActionDefinition; request: { identifier: string; fields?: Record<string, string> } };

/**
 * "Deactivate tax TAX-012" (removing one inactivates it), "change the rate of tax TAX-001 to 17%", "set the
 * rate of GST 18% on goods to 17", "rename tax TAX-004 to Sales tax on services", "edit tax TAX-001".
 */
export function matchTaxChangeRequest(question: string): Matched | undefined {
  const message = question.trim().replace(/\s+/g, " ");
  const status = statusWords.exec(message);
  if (status) {
    const activate = /^(?:activate|reactivate|re-activate|enable)$/i.test(status[1]!);
    return {
      definition: byId(activate ? "tax-definition.activate" : "tax-definition.deactivate"),
      request: { identifier: (status[2] ?? status[3])!, ...(status[4] ? { fields: { reason: status[4] } } : {}) },
    };
  }
  const detail = detailWords.exec(message);
  if (detail) {
    const key = detailKeys[detail[1]!.toLowerCase()]!;
    return {
      definition: byId("tax-definition.update"),
      request: {
        identifier: (detail[2] ?? detail[3] ?? detail[4])!,
        fields: { [key]: detail[5]!, ...(detail[6] ? { reason: detail[6] } : {}) },
      },
    };
  }
  const rename = renameWords.exec(message);
  if (rename)
    return {
      definition: byId("tax-definition.update"),
      request: { identifier: (rename[1] ?? rename[2])!, fields: { name: rename[3]! } },
    };
  const edit = editWords.exec(message);
  if (edit) return { definition: byId("tax-definition.update"), request: { identifier: (edit[1] ?? edit[2])! } };
  return undefined;
}
