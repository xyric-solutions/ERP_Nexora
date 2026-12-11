import { randomUUID } from "node:crypto";
import {
  bankTransferLineInputSchema,
  bankWorkflowOptionQuerySchema,
  createBankRevaluationRequestSchema,
  createBankTransferRequestSchema,
} from "@nexora/contracts";
import { gainOrLoss } from "./banking-steps.js";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
  money,
  readableDate,
  recordField,
  sum,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Bank transfers between the company's own accounts (U4) and bank revaluations of
 * foreign-currency balances (U5), saved as drafts through their banking repositories
 * (assistant plan, Phase B). Once saved, the banking steps follow: activate (approver)
 * → approve → post, each confirmed; every rule (FX policy, revaluation policy, rates,
 * maker-checker, open period) is the module's own.
 */

// ——— Transfers (U4) ———

const transferLine = bankTransferLineInputSchema.shape;

async function transferAccounts(action: ActionContext, search: string, except?: string): Promise<RecordChoice[]> {
  const options = await action.sources.transfers!.options(action.context, { company_id: action.company });
  const wanted = search.toLowerCase();
  return options.bank_accounts
    .filter((account) => account.id !== except)
    .filter(
      (account) =>
        !wanted ||
        [
          account.reference,
          account.account_name,
          account.bank_name ?? "",
          `${account.account_name} (${account.currency})`,
        ].some((text) => text.toLowerCase().includes(wanted)),
    )
    .map((account) => ({
      value: account.id,
      code: account.reference,
      name: account.account_name,
      label: `${account.account_name} (${account.currency})`,
      meta: { currency: account.currency, fx: String(options.fx_policy_configured !== false) },
    }));
}

const currencies = (line: FieldValues) => ({
  from: line.from?.meta?.currency ?? "",
  to: line.to?.meta?.currency ?? "",
});
const crossCurrency = (line: FieldValues) => {
  const { from, to } = currencies(line);
  return Boolean(from && to && from !== to);
};
/** The amount sent, per sending currency: "PKR 1,000 + USD 50". */
const sentTotals = (values: FieldValues) => {
  const byCurrency = new Map<string, string[]>();
  for (const line of linesOf(values, "lines")) {
    const currency = currencies(line).from;
    byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), line.amount?.value ?? "0"]);
  }
  return [...byCurrency].map(([currency, amounts]) => `${currency} ${money(sum(amounts))}`.trim()).join(" + ");
};

const transferCreate: ActionDefinition = {
  id: "bank-transfer.create",
  mode: "create",
  record: "bank-transfer",
  noun: "bank transfer",
  label: "New bank transfer",
  permissions: ["banking.transfer.create", "banking.transfer.read"],
  available: (sources) => Boolean(sources.transfers),
  async prepare(action) {
    if ((await transferAccounts(action, "")).length >= 2) return undefined;
    return {
      status: "help",
      message:
        "A bank transfer needs two active bank accounts in this company, and there are fewer. Add one in Banking › Bank accounts, then ask me again.",
      links: [],
    };
  },
  fields: [
    dateField("posting_date", "Date", "What is the transfer date?"),
    dateField(
      "value_date",
      "Value date",
      "What is the value date, when the bank moves the money? Skip if it is the same as the posting date.",
      { required: false, skipped: "Not set" },
    ),
    {
      key: "lines",
      label: "Transfers",
      prompt: "",
      required: true,
      lines: {
        noun: "transfer",
        max: 10,
        describe: (line) =>
          [
            `${line.from?.display ?? "—"} → ${line.to?.display ?? "—"}`,
            line.amount ? `${currencies(line).from} ${line.amount.display}`.trim() : undefined,
            line.mode?.display,
            line.rate ? `Rate ${line.rate.display}` : crossCurrency(line) ? "Company rate" : undefined,
            line.charge ? `Bank charge ${line.charge.display}` : undefined,
            line.reference ? `Ref ${line.reference.display}` : undefined,
            line.details?.display,
            line.document_date ? `Dated ${line.document_date.display}` : undefined,
          ]
            .filter(Boolean)
            .join(" · "),
        fields: [
          recordField(
            "from",
            "From",
            "Which bank account does the money leave?",
            (action, search) => transferAccounts(action, search),
            { noun: "bank account", sends: "from_bank_account_id" },
          ),
          recordField(
            "to",
            "To",
            "Which bank account does it go to?",
            (action, search, scope) => transferAccounts(action, search, scope.line?.values.from?.value),
            { noun: "other bank account", sends: "to_bank_account_id" },
          ),
          {
            ...amountField(
              "amount",
              "Amount",
              "How much is sent, in the sending account's currency?",
              transferLine.source_amount,
            ),
            sends: "source_amount",
          },
          {
            ...choiceField("mode", "Mode", "How is it transferred?", async (action) =>
              (
                await action.sources.transfers!.options(action.context, { company_id: action.company })
              ).transfer_modes.map((mode) => ({ label: mode.label, value: mode.value })),
            ),
            sends: "transfer_mode",
          },
          {
            ...amountField(
              "rate",
              "Conversion rate",
              "The accounts are in different currencies. How many units of the receiving currency for one unit sent? Skip to use the company's exchange rates for the date.",
              transferLine.conversion_rate,
              { required: false, applies: (scope) => Boolean(scope.line && crossCurrency(scope.line.values)) },
            ),
            sends: "conversion_rate",
            skipped: "Company rate",
          },
          {
            ...amountField(
              "charge",
              "Bank charge",
              "Is there a bank charge? Skip if none.",
              transferLine.bank_charge_amount,
              {
                required: false,
              },
            ),
            sends: "bank_charge_amount",
            skipped: "None",
          },
          {
            ...textField(
              "reference",
              "Reference",
              "Is there a reference, such as the bank's transaction ID? Skip if none.",
              transferLine.external_reference,
              { hint: "Enter a reference of up to 128 characters." },
            ),
            sends: "external_reference",
          },
          textField("details", "Details", "Any details for the transfer? Skip if none.", transferLine.details, {
            hint: "Describe it in up to 500 characters.",
          }),
          dateField(
            "document_date",
            "Line date",
            "What is the date on this transfer's document? Skip to use the posting date.",
            {
              required: false,
              skipped: "Same as the posting date",
            },
          ),
        ],
      },
      async parse() {
        return { error: "" };
      },
    },
    ...(["project", "location"] as const).map((dimension) =>
      recordField(
        `${dimension}_id`,
        dimension === "project" ? "Project" : "Location",
        `Which ${dimension} is it for? Skip if none.`,
        async (action, search) =>
          (
            await action.sources.transfers!.workflowOptions(
              action.context,
              bankWorkflowOptionQuerySchema.parse({
                company_id: action.company,
                kind: dimension,
                search: search || undefined,
                limit: 50,
              }),
            )
          ).items
            .filter((item) => item.eligible)
            .map((item) => ({
              value: item.id,
              code: item.code ?? item.id,
              name: item.name,
              label: `${item.code} · ${item.name}`,
            })),
        { noun: dimension, required: false, skipped: "None" },
      ),
    ),
  ],
  form: {
    schema: createBankTransferRequestSchema,
    set: {
      company_id: "The company in use.",
      approver_user_id:
        "Asked by the activate step (submit for approval), which offers the eligible approvers; a draft needs none.",
      "lines.line_order": "The line's position.",
    },
  },
  // Between currencies the company's FX policy decides where the difference posts.
  problem: (values) =>
    linesOf(values, "lines").some((line) => crossCurrency(line) && line.from?.meta?.fx === "false")
      ? "Transfers between currencies need the company's bank transfer FX policy (the exchange gain and loss accounts), which isn't set up yet. A finance administrator can set it in Banking; until then, transfer between accounts in the same currency."
      : undefined,
  totals: (values) => [{ field: "Total sent", value: sentTotals(values) || "—" }],
  notice: "Rates, the receiving amount and any exchange difference are worked out by Banking when it is saved.",
  async execute(action, values, key) {
    const date = valueOf(values, "posting_date")!;
    const input = createBankTransferRequestSchema.parse({
      company_id: action.company,
      posting_date: date,
      ...(values.value_date ? { value_date: values.value_date.value } : {}),
      ...(values.project_id ? { project_id: values.project_id.value } : {}),
      ...(values.location_id ? { location_id: values.location_id.value } : {}),
      lines: linesOf(values, "lines").map((line, index) => ({
        line_order: index + 1,
        document_date: line.document_date?.value ?? date,
        from_bank_account_id: line.from!.value,
        to_bank_account_id: line.to!.value,
        transfer_mode: line.mode!.value,
        source_amount: line.amount!.value,
        bank_charge_amount: line.charge?.value ?? "0",
        ...(line.rate ? { conversion_rate: line.rate.value } : {}),
        ...(line.reference ? { external_reference: line.reference.value } : {}),
        ...(line.details ? { details: line.details.value } : {}),
      })),
    });
    return action.sources.transfers!.create(action.context, input, key, randomUUID());
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.transfers!.get(action.context, id);
    const amount = record.source_totals.map((total) => `${total.currency} ${money(total.amount)}`).join(" + ");
    return {
      name: `(${record.state}, ${amount})`,
      evidence: {
        source: "bank-transfer",
        record_id: record.id,
        label: record.reference,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${amount} · ${record.source_bank_summary} → ${record.destination_bank_summary}`,
      },
      facts: { lines: String(record.line_count), state: record.state },
    };
  },
  expect: (values) => ({ lines: String(linesOf(values, "lines").length), state: "draft" }),
  nextStep:
    "Next step: open it in Banking, choose an approver and submit it for approval. It is posted only after it is approved.",
};

// ——— Revaluations (U5) ———

const revaluationCurrency = createBankRevaluationRequestSchema.shape.currency;

/** Why the module would not revalue, said in the user's words where the code is known. */
function revaluationRefusal(error: unknown, currency: string, date: string) {
  const known = error as { code?: string; message?: string };
  switch (known.code) {
    case "REVALUATION_RATE_MISSING":
      return `There is no company exchange rate for ${currency} on or before ${readableDate(date)}. Add the closing rate in Finance › Exchange rates, then try again.`;
    case "REVALUATION_POLICY_NOT_FOUND":
      return "Bank revaluation needs its policy first (the unrealized gain and loss accounts).";
    case "REVALUATION_BASE_CURRENCY_MISSING":
      return "The company's base currency isn't set, so nothing can be revalued yet.";
    case "REVALUATION_CURRENCY_INACTIVE":
      return `${currency} isn't an active currency in this company.`;
    default:
      return known.message ?? `I couldn't work out the revaluation of ${currency}.`;
  }
}

const revaluationCreate: ActionDefinition = {
  id: "bank-revaluation.create",
  mode: "create",
  record: "bank-revaluation",
  noun: "bank revaluation",
  label: "New bank revaluation",
  permissions: ["banking.revaluation.create", "banking.revaluation.read"],
  available: (sources) => Boolean(sources.revaluations),
  async prepare(action) {
    try {
      await action.sources.revaluations!.getPolicy(action.context, action.company);
      return undefined;
    } catch (error) {
      if ((error as { code?: string }).code !== "REVALUATION_POLICY_NOT_FOUND") return undefined;
      return {
        status: "help",
        message:
          "Bank revaluation isn't set up in this company yet: its policy (the unrealized gain and loss accounts) is missing. A finance administrator can set it in Banking › Revaluation; then ask me again.",
        links: [],
      };
    }
  },
  fields: [
    choiceField(
      "currency",
      "Currency",
      "Which currency's bank balances should be revalued?",
      async (action) => {
        const { bank_accounts } = await action.sources.transfers!.options(action.context, {
          company_id: action.company,
        });
        return [...new Set(bank_accounts.map((account) => account.currency))].map((code) => ({
          label: code,
          value: code,
        }));
      },
      true,
      // Any active currency typed as its code.
      async (_action, text) =>
        revaluationCurrency.safeParse(text.toUpperCase()).success
          ? [{ label: text.toUpperCase(), value: text.toUpperCase() }]
          : [],
    ),
    {
      ...dateField("revaluation_date", "Date", "At what date? Usually the last day of the month."),
      // The module's own preview of each account at that date and rate, shown in the summary.
      async parse(text, action, scope) {
        const parsed = await dateField("revaluation_date", "Date", "").parse(text, action, scope);
        if ("error" in parsed) return parsed;
        const currency = scope.values.currency?.value;
        if (!currency) return parsed;
        try {
          const preview = await action.sources.revaluations!.preview(action.context, {
            company_id: action.company,
            currency,
            revaluation_date: parsed.value,
          });
          if (!preview.lines.length)
            return {
              error: `No active bank account holds ${currency} on ${readableDate(parsed.value)}, so there is nothing to revalue.`,
            };
          const accounts = preview.lines
            .slice(0, 5)
            .map(
              (line) =>
                `${line.bank_account_name}: ${currency} ${money(line.foreign_balance)} → ${preview.base_currency} ${money(line.revalued_base_balance)} (${gainOrLoss(line.direction, preview.base_currency, line.adjustment).toLowerCase()})`,
            );
          return {
            ...parsed,
            meta: {
              currency,
              rate: `1 ${currency} = ${preview.rate_snapshot.rate} ${preview.base_currency} (rate of ${readableDate(preview.rate_snapshot.effective_date)})`,
              accounts: `${accounts.join("; ")}${preview.lines.length > 5 ? `; and ${preview.lines.length - 5} more` : ""}`,
              result: gainOrLoss(
                Number(preview.totals.net_gain_loss) < 0
                  ? "loss"
                  : Number(preview.totals.net_gain_loss) > 0
                    ? "gain"
                    : "none",
                preview.base_currency,
                preview.totals.net_gain_loss,
              ),
            },
          };
        } catch (error) {
          return { error: revaluationRefusal(error, currency, parsed.value) };
        }
      },
    },
    textField(
      "external_reference",
      "Reference",
      "Is there a reference for it? Skip if none.",
      createBankRevaluationRequestSchema.shape.external_reference,
    ),
    textField(
      "narration",
      "Narration",
      "Any narration for the journal? Skip if none.",
      createBankRevaluationRequestSchema.shape.narration,
    ),
  ],
  form: {
    schema: createBankRevaluationRequestSchema,
    set: {
      company_id: "The company in use.",
      approver_user_id:
        "Asked by the activate step (submit for approval), which offers the eligible approvers; a draft needs none.",
    },
  },
  totals: (values) => {
    const preview = values.revaluation_date?.meta;
    // A preview for another currency (the currency was changed afterwards) is not shown.
    if (!preview || preview.currency !== values.currency?.value) return [];
    return [
      { field: "Closing rate", value: preview.rate ?? "—" },
      { field: "Accounts", value: preview.accounts ?? "—" },
      { field: "Unrealized result", value: preview.result ?? "—" },
    ];
  },
  notice:
    "Banking works the figures out again from the balances and rate when it is saved. Once posted, the gain or loss reverses on the first day of the next open period.",
  async execute(action, values, key) {
    const input = createBankRevaluationRequestSchema.parse({
      company_id: action.company,
      currency: valueOf(values, "currency"),
      revaluation_date: valueOf(values, "revaluation_date"),
      ...(values.external_reference ? { external_reference: values.external_reference.value } : {}),
      ...(values.narration ? { narration: values.narration.value } : {}),
    });
    return action.sources.revaluations!.create(action.context, input, key, randomUUID());
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.revaluations!.get(action.context, id);
    const result = gainOrLoss(record.direction, record.base_currency, record.gain_loss_amount);
    return {
      name: `of ${record.currency} (${record.state}, ${result.toLowerCase()})`,
      evidence: {
        source: "bank-revaluation",
        record_id: record.id,
        label: record.voucher_number,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${record.currency} at ${record.closing_rate} · ${result}`,
      },
      facts: { currency: record.currency, state: record.state },
    };
  },
  expect: (values) => ({ currency: valueOf(values, "currency") ?? "", state: "draft" }),
  nextStep: "Next step: open it in Banking › Revaluation, choose an approver and submit it for approval.",
};

export const treasuryActions: readonly ActionDefinition[] = [transferCreate, revaluationCreate];
