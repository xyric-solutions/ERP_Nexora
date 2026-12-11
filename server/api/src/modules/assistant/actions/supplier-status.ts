import { randomUUID } from "node:crypto";
import { purchaseQuerySchema, supplierInputSchema } from "@nexora/contracts";
import { formatAmount, units } from "../aggregates.js";
import type { ActionRequest } from "./engine.js";
import { companyToday, type ActionContext, type ActionDefinition, type ActionTarget } from "./fields.js";

/**
 * Removing a supplier deactivates it (assistant plan, Phase P, P6): it keeps its code, documents
 * and ledger history and can be reactivated later. Both go through the Suppliers screen's own save
 * (saveSupplier), which re-checks permission and the record's version; nothing is deleted.
 * Purchases only accepts an active, unblocked supplier on any document it saves, receipts, bills
 * and payments of documents already made included: the summary says so, with what is still owed
 * to the supplier and its unfinished documents.
 */
type SupplierRecord = Awaited<
  ReturnType<NonNullable<ActionContext["sources"]["suppliers"]>["suppliers"]>
>["items"][number];

const riskWords: Record<string, string> = { normal: "Normal", watch: "On watch", blocked: "Blocked" };

/** What the company still owes the supplier, per currency (bills net of advances), when Finance can be read. */
async function owedTo(action: ActionContext, supplier: string): Promise<string | undefined> {
  const subledger = action.sources.subledger;
  if (!subledger?.assistantSupplierAccount) return undefined;
  try {
    // Called on the repository itself: its methods use `this`.
    const { items } = await subledger.assistantSupplierAccount(
      action.context,
      action.company,
      supplier,
      await companyToday(action),
    );
    const totals = new Map<string, bigint>();
    for (const item of items) {
      const amount = units(item.outstanding);
      const open = amount < 0n ? -amount : amount;
      // Advances and credits reduce what is owed.
      totals.set(item.currency, (totals.get(item.currency) ?? 0n) + (item.kind === "invoice" ? open : -open));
    }
    const owed = [...totals].filter(([, amount]) => amount !== 0n);
    return owed.length ? owed.map(([currency, amount]) => formatAmount(amount, currency)).join(" and ") : "Nothing";
  } catch {
    // Without finance.subledger.read the balance is left out; the step itself needs procurement.vendor.create.
    return undefined;
  }
}

/** The supplier's drafts and documents waiting for approval, which can't be saved again while it is inactive. */
async function unfinished(action: ActionContext, supplier: string): Promise<string | undefined> {
  const purchases = action.sources.purchases;
  if (!purchases) return undefined;
  try {
    const pages = await Promise.all(
      (["draft", "submitted"] as const).map((state) =>
        purchases.list(
          action.context,
          purchaseQuerySchema.parse({ company_id: action.company, supplier_id: supplier, state, limit: 20 }),
        ),
      ),
    );
    const codes = pages.flatMap((page) => page.items.map((item) => item.code));
    const more = pages.some((page) => page.next_cursor);
    return codes.length ? `${codes.slice(0, 8).join(", ")}${codes.length > 8 || more ? " and more" : ""}` : "None";
  } catch {
    return undefined;
  }
}

async function loadSupplier(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const directory = await action.sources.suppliers!.suppliers(
    action.context,
    purchaseQuerySchema.parse({ company_id: action.company, limit: 2 }),
    identifier.trim().toLowerCase(),
  );
  if (directory.items.length !== 1) return undefined;
  const record: SupplierRecord = directory.items[0]!;
  const [owed, open] = await Promise.all([owedTo(action, record.id), unfinished(action, record.id)]);
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: {},
    facts: [
      { field: "Supplier", value: `${record.code} · ${record.name}` },
      { field: "Status", value: record.status === "active" ? "Active" : "Inactive" },
      { field: "Risk", value: riskWords[record.risk_status] ?? record.risk_status },
      ...(owed ? [{ field: "Still owed to them", value: owed }] : []),
      ...(open ? [{ field: "Drafts and documents waiting for approval", value: open }] : []),
    ],
  };
}

function statusStep(status: "active" | "inactive"): ActionDefinition {
  const removing = status === "inactive";
  return {
    id: removing ? "supplier.deactivate" : "supplier.activate",
    mode: "step",
    record: "supplier",
    noun: "supplier",
    label: removing ? "Deactivate supplier" : "Reactivate supplier",
    done: removing ? "Deactivated" : "Reactivated",
    verbs: removing ? ["deactivate", "remove", "delete", "disable"] : ["reactivate", "activate", "enable", "restore"],
    from: [removing ? "active" : "inactive"],
    example: "SUP-001",
    permissions: ["procurement.vendor.create"],
    fields: [],
    manual: true,
    manualHint: (code) =>
      `To ${removing ? "deactivate" : "reactivate"} it, ask "${removing ? "deactivate" : "reactivate"} supplier ${code}".`,
    notice: removing
      ? "Removing a supplier deactivates it: it keeps its code, purchase documents and ledger history, and can be reactivated later. While it is inactive Purchases won't save any document for it, including receipts, bills and payments of orders and bills already approved, so anything still owed to it can't be paid until it is reactivated."
      : "Once reactivated the supplier can be chosen again, and its orders and bills can be received, billed and paid.",
    stateLabel: (state) => (state === "inactive" ? "is inactive" : "is active"),
    available: (sources) => Boolean(sources.suppliers),
    load: loadSupplier,
    missing: (identifier) =>
      `I couldn't find exactly one supplier "${identifier.trim()}". Use its code, such as SUP-001, or its exact name; you can see them in Purchases › Suppliers.`,
    unnamed: (verb) => `Tell me which supplier to ${verb}, by its code (such as SUP-001) or its exact name.`,
    async execute({ sources, context, company }, _values, key, target) {
      const record = target!.record as SupplierRecord;
      // The save replaces the whole record: everything but the status is sent back as read.
      return (
        await sources.suppliers!.saveSupplier(
          context,
          target!.id,
          supplierInputSchema.parse({
            company_id: company,
            name: record.name,
            tax_id: record.tax_id,
            email: record.email,
            phone: record.phone,
            address: record.address,
            profile: record.profile,
            status,
            expected_version: target!.version,
          }),
          key,
          randomUUID(),
        )
      ).record;
    },
    async readBack({ sources, context, company }, id) {
      const record = await sources.suppliers!.supplierSummary(context, company, id);
      return {
        name: record.name,
        evidence: {
          source: "supplier",
          record_id: record.id,
          label: record.code,
          detail: `${record.name} · ${record.status === "active" ? "Active" : "Inactive"}`,
        },
        facts: { state: record.status, status: record.status },
      };
    },
    expect: () => ({ status }),
  };
}

export const supplierStatusActions: readonly ActionDefinition[] = [statusStep("inactive"), statusStep("active")];

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const removing = String.raw`deactivate|inactivate|disable|remove|delete|archive`;
const restoring = String.raw`reactivate|activate|enable|restore|unarchive`;
const quoted = String.raw`["“']?(.+?)["”']?`;
/** Other supplier records that aren't the supplier itself ("supplier payment PAY-001", "supplier bill"). */
const notTheSupplier =
  /^(?:payments?|bills?|invoices?|orders?|quotations?|statements?|balance|receipts?|advances?|returns?)\b/i;

/**
 * "Deactivate supplier SUP-116", "remove the supplier Summit Textiles", "delete SUP-012",
 * "reactivate supplier SUP-116", "disable Summit Textiles supplier". Undefined otherwise.
 */
export function matchSupplierStatusRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [verbs, definition] of [
    [removing, supplierStatusActions[0]!],
    [restoring, supplierStatusActions[1]!],
  ] as const) {
    const code = new RegExp(
      String.raw`${lead}(?:${verbs}) (?:the )?(?:supplier |vendor )?(SUP-\d{3,10})[.!?]?$`,
      "i",
    ).exec(text);
    if (code) return { definition, request: { identifier: code[1]!.toUpperCase() } };
    const first = new RegExp(
      String.raw`${lead}(?:${verbs}) (?:the |our )?(?:supplier|vendor):? ${quoted}[.!?]?$`,
      "i",
    ).exec(text);
    if (first && !notTheSupplier.test(first[1]!)) return { definition, request: { identifier: first[1]! } };
    const last = new RegExp(
      String.raw`${lead}(?:${verbs}) (?:the )?(.+?) (?:as a )?(?:supplier|vendor)[.!?]?$`,
      "i",
    ).exec(text);
    if (last && !/^(?:a|an|this|that|new|my|our)$/i.test(last[1]!))
      return { definition, request: { identifier: last[1]! } };
  }
  return undefined;
}
