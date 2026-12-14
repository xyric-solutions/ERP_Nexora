import { customerMasterQuerySchema, customerMasterUpdateSchema } from "@nexora/contracts";
import { formatAmount, units } from "../aggregates.js";
import type { ActionRequest } from "./engine.js";
import { companyToday, type ActionContext, type ActionDefinition, type ActionTarget } from "./fields.js";

/**
 * Removing a customer deactivates it (assistant plan, Phase S, S6): the customer keeps its code,
 * invoices, receipts and ledger history and can be reactivated later. Both go through the
 * Customers screen's own update (updateCustomerMaster), which re-checks permission and the
 * record's version; nothing is deleted.
 */
type CustomerRecord = Awaited<ReturnType<NonNullable<ActionContext["sources"]["customers"]>["customerMaster"]>>;

/** What the customer still owes, per currency (open invoices net of credits), when Finance can be read. */
async function openBalance(action: ActionContext, party: string): Promise<string | undefined> {
  const subledger = action.sources.subledger;
  if (!subledger?.assistantReceiptOptions) return undefined;
  try {
    // Called on the repository itself: its methods use `this`.
    const { items } = await subledger.assistantReceiptOptions(
      action.context,
      action.company,
      party,
      await companyToday(action),
    );
    const totals = new Map<string, bigint>();
    for (const item of items) {
      const amount = units(item.outstanding);
      const open = amount < 0n ? -amount : amount;
      // Credit notes and advances reduce what is owed.
      totals.set(item.currency, (totals.get(item.currency) ?? 0n) + (item.kind === "invoice" ? open : -open));
    }
    const owed = [...totals].filter(([, amount]) => amount !== 0n);
    return owed.length ? owed.map(([currency, amount]) => formatAmount(amount, currency)).join(" and ") : "Nothing";
  } catch {
    // Without finance.subledger.read the balance is left out; the step itself needs manage.
    return undefined;
  }
}

async function loadCustomer(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const customers = action.sources.customers!;
  const directory = await customers.customerMasters(
    action.context,
    customerMasterQuerySchema.parse({ company_id: action.company, limit: 2 }),
    identifier.trim().toLowerCase(),
  );
  if (directory.items.length !== 1) return undefined;
  const record: CustomerRecord = await customers.customerMaster(action.context, action.company, directory.items[0]!.id);
  const owed = await openBalance(action, record.id);
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: {},
    facts: [
      { field: "Customer", value: `${record.code} · ${record.name}` },
      { field: "Status", value: record.status === "active" ? "Active" : "Inactive" },
      ...(owed ? [{ field: "Still owes", value: owed }] : []),
    ],
  };
}

function statusStep(status: "active" | "inactive"): ActionDefinition {
  const removing = status === "inactive";
  return {
    id: removing ? "customer.deactivate" : "customer.activate",
    mode: "step",
    record: "customer",
    noun: "customer",
    label: removing ? "Deactivate customer" : "Reactivate customer",
    done: removing ? "Deactivated" : "Reactivated",
    verbs: removing ? ["deactivate", "remove", "delete", "disable"] : ["reactivate", "activate", "enable", "restore"],
    from: [removing ? "active" : "inactive"],
    example: "CUS-001",
    permissions: ["finance.subledger.manage"],
    fields: [],
    manual: true,
    manualHint: (code) =>
      `To ${removing ? "deactivate" : "reactivate"} it, ask "${removing ? "deactivate" : "reactivate"} customer ${code}".`,
    notice: removing
      ? "Removing a customer deactivates it: it keeps its code, invoices, receipts and ledger history, and is no longer offered for new sales documents. Anything it still owes stays open. It can be reactivated later."
      : "Once reactivated the customer can be chosen again for new sales documents.",
    stateLabel: (state) => (state === "inactive" ? "is inactive" : "is active"),
    available: (sources) => Boolean(sources.customers),
    load: loadCustomer,
    missing: (identifier) =>
      `I couldn't find exactly one customer "${identifier.trim()}". Use its code, such as CUS-001, or its exact name; you can see them in Sales › Customers.`,
    unnamed: (verb) => `Tell me which customer to ${verb}, by its code (such as CUS-001) or its exact name.`,
    async execute({ sources, context, company }, _values, key, target) {
      const record = target!.record as CustomerRecord;
      // The update replaces the whole record: everything but the status is sent back as read.
      return sources.customers!.updateCustomerMaster(
        context,
        target!.id,
        customerMasterUpdateSchema.parse({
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
      );
    },
    async readBack({ sources, context, company }, id) {
      const record = await sources.customers!.customerMasterSummary(context, company, id);
      return {
        name: record.name,
        evidence: {
          source: "customer",
          record_id: record.id,
          label: record.code,
          detail: `${record.name} · ${record.status === "active" ? "Active" : "Inactive"} · ${record.default_currency}`,
        },
        facts: { state: record.status, status: record.status },
      };
    },
    expect: () => ({ status }),
  };
}

export const customerStatusActions: readonly ActionDefinition[] = [statusStep("inactive"), statusStep("active")];

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const removing = String.raw`deactivate|inactivate|disable|remove|delete|archive`;
const restoring = String.raw`reactivate|activate|enable|restore|unarchive`;
const quoted = String.raw`["“']?(.+?)["”']?`;
/** Other customer records that aren't the customer itself ("customer receipt SET-001", "customer invoice"). */
const notTheCustomer =
  /^(?:receipts?|payments?|invoices?|credit notes?|returns?|orders?|quotations?|statements?|balance)\b/i;

/**
 * "Deactivate customer CUS-231", "remove the customer Gulberg Supplies Ltd", "delete CUS-012",
 * "reactivate customer CUS-231", "disable Gulberg Supplies Ltd customer". Undefined otherwise.
 */
export function matchCustomerStatusRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [verbs, definition] of [
    [removing, customerStatusActions[0]!],
    [restoring, customerStatusActions[1]!],
  ] as const) {
    const code = new RegExp(String.raw`${lead}(?:${verbs}) (?:the )?(?:customer )?(CUS-\d{3,10})[.!?]?$`, "i").exec(
      text,
    );
    if (code) return { definition, request: { identifier: code[1]!.toUpperCase() } };
    const first = new RegExp(String.raw`${lead}(?:${verbs}) (?:the |our )?customer:? ${quoted}[.!?]?$`, "i").exec(text);
    if (first && !notTheCustomer.test(first[1]!)) return { definition, request: { identifier: first[1]! } };
    const last = new RegExp(String.raw`${lead}(?:${verbs}) (?:the )?(.+?) (?:as a )?customer[.!?]?$`, "i").exec(text);
    if (last && !/^(?:a|an|this|that|new|my|our)$/i.test(last[1]!))
      return { definition, request: { identifier: last[1]! } };
  }
  return undefined;
}
