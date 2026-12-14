import { randomUUID } from "node:crypto";
import {
  bankPaymentLineInputSchema,
  bankPaymentNominalAccountDirectoryQuerySchema,
  bankReceiptLineInputSchema,
  bankWorkflowOptionQuerySchema,
  createBankPaymentRequestSchema,
  createBankReceiptRequestSchema,
} from "@nexora/contracts";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
  money,
  recordField,
  sum,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type FieldScope,
  type FieldValues,
  type ReadBack,
  type RecordChoice,
} from "./fields.js";

/**
 * Bank payments, expenses (a bank payment to an expense account) and bank receipts,
 * saved as drafts through the banking repositories (assistant plan, Phase 7, wave B).
 */
type Kind = "payment" | "receipt";
const sourceOf = (action: ActionContext, kind: Kind) =>
  kind === "payment" ? action.sources.payments! : action.sources.receipts!;

const methodLabels: Record<string, string> = {
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  cash: "Cash",
  online: "Online",
  standing_order: "Standing order",
  direct_debit: "Direct debit",
  card: "Card",
};
const paymentMethods = ["bank_transfer", "cheque", "cash", "online", "standing_order", "card"];
const receiptMethods = ["bank_transfer", "cheque", "cash", "online", "direct_debit", "card"];

/** Dimensions the assistant can fill: the header project and location, which banking copies to every line. */
const fillable = new Set(["project", "location"]);

async function bankAccounts(action: ActionContext, kind: Kind, search: string): Promise<RecordChoice[]> {
  const { bank_accounts } = await sourceOf(action, kind).options(action.context, { company_id: action.company });
  const wanted = search.toLowerCase();
  return bank_accounts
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
      meta: { currency: account.currency },
    }));
}

/**
 * Accounts a line can use. Expenses only ever use expense accounts; receipts offer
 * revenue accounts as buttons but accept any eligible account typed by name.
 */
async function nominals(
  action: ActionContext,
  kind: Kind,
  search: string,
  expensesOnly: boolean,
): Promise<RecordChoice[]> {
  const type = expensesOnly ? "expense" : kind === "receipt" && !search ? "revenue" : undefined;
  const directory = await sourceOf(action, kind).listNominalAccounts(
    action.context,
    bankPaymentNominalAccountDirectoryQuerySchema.parse({
      company_id: action.company,
      search: search || undefined,
      ...(type ? { account_type: type } : {}),
      limit: 50,
    }),
  );
  return directory.items
    .filter((account) => account.required_dimensions.every((dimension) => fillable.has(dimension)))
    .map((account) => ({
      value: account.id,
      code: account.code,
      name: account.name,
      label: `${account.code} · ${account.name}`,
      meta: { dimensions: account.required_dimensions.join(",") },
    }));
}

async function workflow(action: ActionContext, kind: Kind, type: "project" | "location", search: string) {
  const options = await sourceOf(action, kind).workflowOptions(
    action.context,
    bankWorkflowOptionQuerySchema.parse({
      company_id: action.company,
      kind: type,
      search: search || undefined,
      limit: 50,
    }),
  );
  return options.items
    .filter((item) => item.eligible)
    .map((item) => ({ value: item.id, code: item.code, name: item.name, label: `${item.code} · ${item.name}` }));
}

/** Whether any line's account needs this dimension. */
const linesNeed = (dimension: string) => (scope: FieldScope) =>
  linesOf(scope.values, "lines").some((line) => line.account?.meta?.dimensions?.split(",").includes(dimension));

const currencyOf = (values: FieldValues) => values.bank_account_id?.meta?.currency ?? "";
const total = (values: FieldValues) => sum(linesOf(values, "lines").map((line) => line.amount?.value ?? "0"));

function lineFields(kind: Kind, expensesOnly: boolean): ActionField[] {
  const schema = kind === "payment" ? bankPaymentLineInputSchema.shape : bankReceiptLineInputSchema.shape;
  return [
    ...(kind === "receipt"
      ? [
          {
            ...textField("payer", "Payer", "Who paid?", bankReceiptLineInputSchema.shape.payer_name, {
              required: true,
            }),
            sends: "payer_name",
          },
        ]
      : []),
    recordField(
      "account",
      "Account",
      kind === "receipt"
        ? "Which account does it go to, for example a sales or income account? Type its code or name."
        : expensesOnly
          ? "Which expense account? Type its code or name, for example Rent or Utilities."
          : "Which account is it paid to? Type its code or name.",
      (action, search) => nominals(action, kind, search, expensesOnly),
      { noun: "account", sends: "nominal_account_id" },
    ),
    amountField("amount", "Amount", "How much?", schema.amount),
    textField(
      "narration",
      "Description",
      kind === "receipt" ? "What is it for?" : "What is it for (at least 3 characters)?",
      bankPaymentLineInputSchema.shape.narration,
      { required: kind === "payment", hint: "Describe it in 3 to 500 characters." },
    ),
    {
      ...choiceField("method", "Method", kind === "receipt" ? "How was it received?" : "How is it paid?", async () =>
        (kind === "payment" ? paymentMethods : receiptMethods).map((value) => ({ label: methodLabels[value]!, value })),
      ),
      sends: kind === "payment" ? "payment_method" : "receipt_method",
    },
    {
      ...textField(
        "reference",
        "Reference",
        kind === "payment"
          ? "What is the reference, such as the cheque number, transfer ID or bill number?"
          : "What is the reference, such as the cheque or transfer number?",
        bankPaymentLineInputSchema.shape.external_reference,
        { required: kind === "payment", hint: "Enter a reference of up to 128 characters." },
      ),
      sends: "external_reference",
    },
    textField(
      "document_reference",
      "Document reference",
      kind === "payment"
        ? "Is there a document reference, such as the supplier's invoice or bill number? Skip if none."
        : "Is there a document reference, such as the invoice or remittance number? Skip if none.",
      bankPaymentLineInputSchema.shape.external_reference,
      { hint: "Enter a reference of up to 128 characters." },
    ),
    dateField("document_date", "Line date", "What is the date on this line's document? Skip to use the posting date.", {
      required: false,
      skipped: "Same as the posting date",
    }),
  ];
}

function bankDefinition(kind: Kind, options: { expense?: boolean } = {}): ActionDefinition {
  const expense = Boolean(options.expense);
  const noun = expense ? "expense" : `bank ${kind}`;
  const permissions = [`banking.${kind}.create`, `banking.${kind}.read`];
  const lineNoun = expense ? "expense line" : "line";
  return {
    id: expense ? "expense.create" : `bank-${kind}.create`,
    mode: "create",
    // An expense is a bank payment: once saved, a payment's steps follow.
    record: `bank-${kind}`,
    noun,
    label: expense ? "New expense (bank payment)" : `New bank ${kind}`,
    permissions,
    available: (sources) => Boolean(kind === "payment" ? sources.payments : sources.receipts),
    async prepare(action) {
      if ((await bankAccounts(action, kind, "")).length) return undefined;
      return {
        status: "help",
        message: `There is no active bank account to ${kind === "payment" ? "pay from" : "receive into"} in this company yet. Add one in Banking › Bank accounts, then ask me again.`,
        links: [],
      };
    },
    fields: [
      recordField(
        "bank_account_id",
        "Bank account",
        kind === "payment" ? "Which bank account is it paid from?" : "Which bank account was it received into?",
        (action, search) => bankAccounts(action, kind, search),
        { noun: "bank account" },
      ),
      dateField("posting_date", "Date", kind === "payment" ? "What is the payment date?" : "What is the receipt date?"),
      dateField(
        "value_date",
        "Value date",
        `What is the value date, when the bank ${kind === "payment" ? "pays it out" : "credits it"}? Skip if it is the same as the posting date.`,
        { required: false, skipped: "Not set" },
      ),
      {
        key: "lines",
        label: expense ? "Expenses" : "Lines",
        prompt: "",
        required: true,
        lines: {
          noun: lineNoun,
          max: 20,
          fields: lineFields(kind, expense),
          describe: (line) =>
            [
              line.payer?.display,
              line.account?.display,
              line.amount?.display,
              line.narration?.display,
              line.document_reference ? `Document ${line.document_reference.display}` : undefined,
              line.document_date ? `Dated ${line.document_date.display}` : undefined,
            ]
              .filter(Boolean)
              .join(" · "),
        },
        async parse() {
          return { error: "" };
        },
      },
      // The header project and location, which Banking copies to every line: optional, unless a line's account needs one.
      ...(["project", "location"] as const).flatMap((dimension) => {
        const label = dimension === "project" ? "Project" : "Location";
        const find = (action: ActionContext, search: string) => workflow(action, kind, dimension, search);
        return [
          recordField(`${dimension}_id`, label, `Which ${dimension} is it for? Skip if none.`, find, {
            applies: (scope) => !linesNeed(dimension)(scope),
            noun: dimension,
            required: false,
            skipped: "None",
          }),
          recordField(
            `${dimension}_needed`,
            label,
            `That account needs a ${dimension}. Which ${dimension} is it for?`,
            find,
            {
              applies: linesNeed(dimension),
              noun: dimension,
              sends: `${dimension}_id`,
            },
          ),
        ];
      }),
    ],
    form: {
      schema: kind === "payment" ? createBankPaymentRequestSchema : createBankReceiptRequestSchema,
      set: {
        company_id: "The company in use.",
        approver_user_id:
          "Asked by the activate step (submit for approval), which offers the eligible approvers; a draft needs none.",
        "lines.line_order": "The line's position.",
        "lines.dimensions":
          "Banking copies the header project and location to every line; accounts that need any other dimension are not offered.",
      },
    },
    totals: (values) => [{ field: "Total", value: `${currencyOf(values)} ${money(total(values))}`.trim() }],
    async execute(action, values, key) {
      const date = valueOf(values, "posting_date")!;
      const lines = linesOf(values, "lines");
      // Only the question that applied counts: the optional one, or the one a line's account made required.
      const dimension = (name: "project" | "location") =>
        linesNeed(name)({ values }) ? values[`${name}_needed`] : values[`${name}_id`];
      const project = dimension("project");
      const location = dimension("location");
      const header = {
        company_id: action.company,
        bank_account_id: valueOf(values, "bank_account_id")!,
        posting_date: date,
        ...(values.value_date ? { value_date: values.value_date.value } : {}),
        ...(project ? { project_id: project.value } : {}),
        ...(location ? { location_id: location.value } : {}),
      };
      const lineDetails = (line: FieldValues) => ({
        document_date: line.document_date?.value ?? date,
        ...(line.document_reference ? { document_reference: line.document_reference.value } : {}),
      });
      if (kind === "payment") {
        const input = createBankPaymentRequestSchema.parse({
          ...header,
          lines: lines.map((line, index) => ({
            line_order: index + 1,
            ...lineDetails(line),
            external_reference: line.reference!.value,
            payment_method: line.method!.value,
            nominal_account_id: line.account!.value,
            narration: line.narration!.value,
            amount: line.amount!.value,
            dimensions: {},
          })),
        });
        return action.sources.payments!.create(action.context, input, key, randomUUID());
      }
      const input = createBankReceiptRequestSchema.parse({
        ...header,
        lines: lines.map((line, index) => ({
          line_order: index + 1,
          ...lineDetails(line),
          payer_name: line.payer!.value,
          nominal_account_id: line.account!.value,
          receipt_method: line.method!.value,
          amount: line.amount!.value,
          dimensions: {},
          ...(line.narration ? { narration: line.narration.value } : {}),
          ...(line.reference ? { external_reference: line.reference.value } : {}),
        })),
      });
      return action.sources.receipts!.create(action.context, input, key, randomUUID());
    },
    async readBack(action, id): Promise<ReadBack> {
      const record = await sourceOf(action, kind).get(action.context, id);
      const amount = `${record.currency} ${money(record.total_amount)}`;
      return {
        name: `(${record.state}, ${amount})`,
        evidence: {
          source: kind === "payment" ? "bank-payment" : "bank-receipt",
          record_id: record.id,
          label: record.reference,
          detail: `${record.state === "draft" ? "Draft" : record.state} · ${amount} · ${record.bank_account_name}`,
        },
        facts: { total: record.total_amount, lines: String(record.line_count), state: record.state },
      };
    },
    expect: (values) => ({ total: total(values), lines: String(linesOf(values, "lines").length), state: "draft" }),
    // Shown only when no step can be offered (for example, without permission to submit).
    nextStep: `Next step: open it in Banking, choose an approver and submit it for approval. It is posted to the ledger only after it is approved.`,
  };
}

export const bankingActions: readonly ActionDefinition[] = [
  bankDefinition("payment"),
  bankDefinition("payment", { expense: true }),
  bankDefinition("receipt"),
];
