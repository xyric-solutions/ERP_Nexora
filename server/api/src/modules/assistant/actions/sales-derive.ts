import { randomUUID } from "node:crypto";
import { z } from "zod";
import { salesDerivedDraftInputSchema, salesLookupQuerySchema, type assistantSourceSchema } from "@nexora/contracts";

import {
  companyToday,
  dateField,
  money,
  recordField,
  sum,
  times,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";
import { salesAllowed } from "./sales-steps.js";

type AssistantSource = z.infer<typeof assistantSourceSchema>;

/**
 * Plan F3: a sales document made from an approved one (quotation → order, order →
 * invoice or delivery, invoice → delivery or credit note, delivery → return). The
 * sales module's own derive works out what is still open on the source and prefills
 * the new draft from it, exactly as the Sales screen's "create from" does; the
 * assistant asks only what is left (the date, and the warehouse for goods moving)
 * and saves that draft. Nothing is reserved or posted: it is a draft.
 */
export type DerivedKind = "order" | "invoice" | "delivery" | "credit" | "return";
type SourceKind = "quotation" | "order" | "invoice" | "delivery";

const sourceNouns: Record<SourceKind, string> = {
  quotation: "quotation",
  order: "sales order",
  invoice: "sales invoice",
  delivery: "delivery",
};

export const derivedSales: Record<
  DerivedKind,
  { noun: string; from: readonly SourceKind[]; done: string; source: AssistantSource; warehouse?: string }
> = {
  order: { noun: "sales order", from: ["quotation"], done: "ordered", source: "sales-order" },
  invoice: { noun: "sales invoice", from: ["order"], done: "invoiced", source: "sales-invoice" },
  delivery: {
    noun: "delivery",
    from: ["order", "invoice"],
    done: "delivered",
    source: "sales-delivery",
    warehouse: "Which warehouse does it ship from? Skip to use the source's warehouse.",
  },
  credit: { noun: "credit note", from: ["invoice"], done: "credited", source: "sales-credit" },
  return: {
    noun: "sales return",
    from: ["delivery"],
    done: "returned",
    source: "sales-return",
    warehouse: "Which warehouse do the goods come back to? Skip to use the delivery's warehouse.",
  },
};

type Lookup = "source" | "warehouse";
async function lookup(action: ActionContext, kind: Lookup, search: string, extra: Record<string, string> = {}) {
  return (
    await action.sources.sales!.lookups(
      action.context,
      salesLookupQuerySchema.parse({ company_id: action.company, kind, search, limit: 25, ...extra }),
    )
  ).items;
}

/** The new draft as the module prepares it from the source, for the summary and to save. */
async function prepare(
  action: ActionContext,
  target: DerivedKind,
  sourceId: string,
  input: { version: number; date: string; warehouse?: string | undefined },
) {
  return action.sources.sales!.derive(action.context, sourceId, {
    company_id: action.company,
    expected_version: input.version,
    kind: target,
    document_date: input.date,
    ...(input.warehouse ? { warehouse_id: input.warehouse } : {}),
  });
}

/** Why the module would not prepare it, in the user's words where the code is known. */
function refusal(error: unknown, code: string, target: DerivedKind) {
  const known = error as { code?: string; message?: string };
  if (known.code === "SALES_SOURCE_EXHAUSTED")
    return `Everything on ${code} has already been ${derivedSales[target].done}, so there is nothing left to put on a new ${derivedSales[target].noun}.`;
  if (known.code === "SALES_SOURCE_INELIGIBLE")
    return `${code} must be approved before a ${derivedSales[target].noun} can be made from it.`;
  return known.message
    ? `${code}: ${known.message}`
    : `I couldn't prepare a ${derivedSales[target].noun} from ${code}.`;
}

/** The approved source, checked by preparing the draft from it now (nothing is saved). */
function sourceField(target: DerivedKind): ActionField {
  const { from } = derivedSales[target];
  const nouns = from.map((kind) => sourceNouns[kind]);
  const base = recordField(
    "source",
    "Made from",
    `Which approved ${nouns.join(" or ")} is it from? Type its code.`,
    async (action, search) =>
      (
        await Promise.all(
          from.map(async (kind) =>
            (await lookup(action, "source", search, { source_kind: kind })).map((item): RecordChoice => ({
              value: item.id,
              code: item.code,
              name: item.name,
              label: item.name ? `${item.code} · ${item.name}` : item.code,
              meta: { code: item.code, kind },
            })),
          ),
        )
      ).flat(),
    { noun: `approved ${nouns.join(" or ")}`, sends: "source_id" },
  );
  return {
    ...base,
    async parse(text, action, scope) {
      const picked = await base.parse(text, action, scope);
      // Named by its code but not found here: most often it is still a draft.
      if ("error" in picked)
        return /^I couldn't find/.test(picked.error) && /^[A-Z]{2,5}-\d+$/i.test(text.trim())
          ? { error: `${picked.error} If it is still a draft, have it approved first.` }
          : picked;
      const code = picked.meta?.code ?? picked.display;
      try {
        const { record } = await action.sources.sales!.get(action.context, action.company, picked.value);
        const draft = await prepare(action, target, picked.value, {
          version: record.version,
          date: await companyToday(action),
        });
        const lines = draft.lines.map((line) => `${line.description} × ${Number(line.quantity)}`);
        return {
          ...picked,
          meta: {
            ...picked.meta,
            version: String(record.version),
            currency: draft.currency,
            lines: String(draft.lines.length),
            items: `${lines.slice(0, 4).join(" · ")}${lines.length > 4 ? ` and ${lines.length - 4} more` : ""}`,
            value: sum(draft.lines.map((line) => times(line.quantity, line.unit_price))),
          },
        };
      } catch (error) {
        return { error: refusal(error, code, target) };
      }
    },
  };
}

function derivation(target: DerivedKind): ActionDefinition {
  const { noun, warehouse } = derivedSales[target];
  const fields: ActionField[] = [
    sourceField(target),
    dateField("document_date", "Date", `What is the ${noun} date?`),
    ...(warehouse
      ? [
          recordField(
            "warehouse_id",
            "Warehouse",
            warehouse,
            async (action, search) =>
              (await lookup(action, "warehouse", search)).map((item) => ({
                value: item.id,
                code: item.code,
                name: item.name,
                label: `${item.code} · ${item.name}`,
              })),
            { noun: "warehouse", required: false, skipped: "The source's warehouse" },
          ),
        ]
      : []),
  ];
  return {
    id: `sales-${target}.derive`,
    mode: "create",
    noun,
    label: `New ${noun} from an approved document`,
    record: derivedSales[target].source,
    permissions: ["sales.document.create", "sales.document.read"],
    available: (sources) => Boolean(sources.sales?.derive),
    fields,
    form: {
      // The derive request is the form: the source is its path, everything else of the
      // draft (customer, currency, lines, prices, taxes, discounts) comes from the source.
      schema: z.strictObject({ ...salesDerivedDraftInputSchema.shape, source_id: z.string() }),
      set: {
        company_id: "The company in use.",
        expected_version: "The source's version when it was read; a change since is refused by the module.",
        kind: `The document asked for (${noun}).`,
        customer_id: "The source's customer, as the module's derive fills it (only recurring templates choose one).",
        ...(warehouse ? {} : { warehouse_id: "The source's warehouse, as the module's derive keeps it." }),
      },
      later: {
        billing_period: "Phase S: invoices from recurring templates (billing period and customer).",
      },
    },
    notice:
      "Only what is still open on the source is copied, as the Sales screen does; the draft keeps its customer, prices, taxes and discounts.",
    totals: (values: FieldValues) => {
      const meta = values.source?.meta;
      if (!meta) return [];
      return [
        { field: "Items", value: meta.items || "—" },
        { field: "Value before tax", value: `${meta.currency ?? ""} ${money(meta.value ?? "0")}`.trim() },
      ];
    },
    async execute(action, values, key) {
      const source = values.source!;
      const draft = await prepare(action, target, source.value, {
        version: Number(source.meta?.version),
        date: valueOf(values, "document_date")!,
        warehouse: valueOf(values, "warehouse_id"),
      });
      return (await action.sources.sales!.save(action.context, null, draft, key, randomUUID())).record;
    },
    async readBack(action, id): Promise<ReadBack> {
      const { record } = await action.sources.sales!.get(action.context, action.company, id);
      const amount = `${record.currency} ${money(record.total_amount)}`;
      return {
        name: `for ${record.customer_name} (${record.state}, ${amount})`,
        evidence: {
          source: derivedSales[target].source,
          record_id: record.id,
          label: record.code,
          detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.customer_name} · ${amount}`,
        },
        facts: { source: record.source_id ?? "", state: record.state, allowed: salesAllowed(record, action).join(",") },
        ...(record.readiness.length ? { note: `Before it can go ahead: ${record.readiness.join(" ")}` } : {}),
      };
    },
    expect: (values) => ({ source: valueOf(values, "source") ?? "", state: "draft" }),
    nextStep: `Next step: whoever created it confirms it in Sales when it is ready.`,
  };
}

export const salesDerivations: readonly ActionDefinition[] = (
  ["order", "invoice", "delivery", "credit", "return"] as const
).map(derivation);
