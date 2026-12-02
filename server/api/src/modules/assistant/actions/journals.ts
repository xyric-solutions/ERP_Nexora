import { randomUUID } from "node:crypto";
import { createJournalRequestSchema, journalLineInputSchema } from "@nexora/contracts";
import {
  amountField,
  choiceField,
  dateField,
  linesOf,
  money,
  recordField,
  sum,
  textField,
  type ActionDefinition,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/** Manual journals saved as drafts through the finance journal repository (assistant plan, Phase 7, wave B). */
const side = (values: FieldValues, wanted: "debit" | "credit") =>
  sum(
    linesOf(values, "lines")
      .filter((line) => line.side?.value === wanted)
      .map((line) => line.amount?.value ?? "0"),
  );

export const journalCreate: ActionDefinition = {
  id: "journal.create",
  mode: "create",
  noun: "journal",
  label: "New manual journal",
  permissions: ["finance.journal.create", "finance.journal.read"],
  available: (sources) => Boolean(sources.journals),
  fields: [
    dateField("journal_date", "Date", "What is the journal date?"),
    textField(
      "reference_number",
      "Reference",
      "What is its reference? Skip if there is none.",
      createJournalRequestSchema.shape.reference_number.unwrap(),
    ),
    {
      key: "lines",
      label: "Lines",
      prompt: "",
      required: true,
      async parse() {
        return { error: "" };
      },
      lines: {
        noun: "line",
        min: 2,
        max: 20,
        describe: (line) =>
          `${line.side?.display} ${line.account?.display} · ${line.amount?.display} · ${line.description?.display}`,
        fields: [
          recordField(
            "account",
            "Account",
            "Which account? Type its code or name.",
            async (action, search) => {
              const { nominals } = await action.sources.journals!.options(action.context, action.company);
              const wanted = search.toLowerCase();
              return (
                nominals
                  // Accounts that need dimensions cannot be posted without them, which the assistant does not ask for.
                  .filter((account) => !account.required_dimensions.length)
                  .filter(
                    (account) =>
                      !wanted ||
                      account.code.toLowerCase().includes(wanted) ||
                      account.name.toLowerCase().includes(wanted),
                  )
                  .slice(0, 50)
                  .map((account) => ({
                    value: account.id,
                    code: account.code,
                    name: account.name,
                    label: `${account.code} · ${account.name}`,
                  }))
              );
            },
            { noun: "account" },
          ),
          choiceField("side", "Debit or credit", "Debit or credit?", async () => [
            { label: "Debit", value: "debit" },
            { label: "Credit", value: "credit" },
          ]),
          amountField("amount", "Amount", "How much?", journalLineInputSchema.shape.debit.unwrap()),
          textField("description", "Description", "Describe the line.", journalLineInputSchema.shape.description, {
            required: true,
          }),
        ],
      },
    },
  ],
  problem(values) {
    const [debits, credits] = [side(values, "debit"), side(values, "credit")];
    return debits === credits
      ? undefined
      : `The journal doesn't balance: debits are ${money(debits)} and credits are ${money(credits)}.`;
  },
  totals: (values) => [
    { field: "Total debits", value: money(side(values, "debit")) },
    { field: "Total credits", value: money(side(values, "credit")) },
  ],
  async execute(action, values, key) {
    const input = createJournalRequestSchema.parse({
      company_id: action.company,
      journal_date: values.journal_date!.value,
      ...(values.reference_number ? { reference_number: values.reference_number.value } : {}),
      lines: linesOf(values, "lines").map((line) => ({
        account_id: line.account!.value,
        description: line.description!.value,
        [line.side!.value]: line.amount!.value,
      })),
    });
    return action.sources.journals!.create(action.context, input, key, randomUUID());
  },
  async readBack(action, id): Promise<ReadBack> {
    const record = await action.sources.journals!.get(action.context, id);
    const amount = `${record.currency} ${money(record.total)}`;
    return {
      name: `(${record.state}, ${amount})`,
      evidence: {
        source: "journal",
        record_id: record.id,
        label: record.display_number,
        detail: `${record.state === "draft" ? "Draft" : record.state} · ${amount} · ${record.lines.length} lines`,
      },
      facts: { total: record.total, lines: String(record.lines.length), state: record.state },
    };
  },
  expect: (values) => ({
    total: side(values, "debit"),
    lines: String(linesOf(values, "lines").length),
    state: "draft",
  }),
  nextStep:
    "Next step: open it in Finance › Journals and submit it for approval. It is posted only after it is approved.",
};
