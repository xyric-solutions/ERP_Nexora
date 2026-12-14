import { randomUUID } from "node:crypto";
import { createJournalRequestSchema, journalLineInputSchema, referenceMasterQuerySchema } from "@nexora/contracts";
import { journalReadBack } from "./journal-steps.js";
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
  type ActionField,
  type FieldValues,
} from "./fields.js";

/** Manual journals saved as drafts through the finance journal repository (assistant plan, Phase 7, wave B). */
const side = (values: FieldValues, wanted: "debit" | "credit") =>
  sum(
    linesOf(values, "lines")
      .filter((line) => line.side?.value === wanted)
      .map((line) => line.amount?.value ?? "0"),
  );

/** Dimensions the assistant asks on a journal line: Finance's project and location masters (D15). */
const askedDimensions = ["project", "location"];
const needs = (line: FieldValues | undefined, name: string) =>
  (line?.account?.meta?.dimensions ?? "").split(",").includes(name);

/** A project or location for a line whose account requires one; the id goes in the line's dimensions. */
function dimensionField(name: "project" | "location", label: string, kind: "projects" | "locations"): ActionField {
  return recordField(
    name,
    label,
    `Which ${name} is it for? The account needs one. Type its code or name.`,
    async (action, search) => {
      const found = await action.sources.masters!.list!(
        action.context,
        kind,
        referenceMasterQuerySchema.parse({
          company_id: action.company,
          status: "active",
          limit: 50,
          ...(search ? { search } : {}),
        }),
      );
      return found.items.map((record) => ({
        value: record.id,
        code: record.code,
        name: record.name,
        label: `${record.code} · ${record.name}`,
      }));
    },
    { noun: name, sends: "dimensions", applies: (scope) => needs(scope.line?.values, name) },
  );
}

/** A journal's account lines (also a recurring journal template's, A3): at least two, balanced. */
export const journalLinesField: ActionField = {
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
      [
        `${line.side?.display} ${line.account?.display}`,
        line.amount?.display,
        line.description?.display,
        ...(line.project ? [`project ${line.project.display}`] : []),
        ...(line.location ? [`location ${line.location.display}`] : []),
      ].join(" · "),
    fields: [
      recordField(
        "account",
        "Account",
        "Which account? Type its code or name.",
        async (action, search) => {
          const { nominals } = await action.sources.journals!.options(action.context, action.company);
          const wanted = search.toLowerCase();
          const asked = action.sources.masters?.list ? askedDimensions : [];
          return (
            nominals
              // A project or location is asked on the line (D15); an account needing any other
              // dimension (cost centre, department…) cannot be posted without it: the Journals screen asks those.
              .filter((account) => account.required_dimensions.every((name) => asked.includes(name)))
              .filter(
                (account) =>
                  !wanted || account.code.toLowerCase().includes(wanted) || account.name.toLowerCase().includes(wanted),
              )
              .slice(0, 50)
              .map((account) => ({
                value: account.id,
                code: account.code,
                name: account.name,
                label: `${account.code} · ${account.name}`,
                ...(account.required_dimensions.length
                  ? { meta: { dimensions: account.required_dimensions.join(",") } }
                  : {}),
              }))
          );
        },
        { noun: "account", sends: "account_id" },
      ),
      dimensionField("project", "Project", "projects"),
      dimensionField("location", "Location", "locations"),
      // Side and amount together fill the line's debit or its credit.
      {
        ...choiceField("side", "Debit or credit", "Debit or credit?", async () => [
          { label: "Debit", value: "debit" },
          { label: "Credit", value: "credit" },
        ]),
        sends: "debit",
        alsoSends: ["credit"],
      },
      {
        ...amountField("amount", "Amount", "How much?", journalLineInputSchema.shape.debit.unwrap()),
        sends: "debit",
        alsoSends: ["credit"],
      },
      textField("description", "Description", "Describe the line.", journalLineInputSchema.shape.description, {
        required: true,
      }),
    ],
  },
};

/** Why a journal's lines can't be saved: they don't balance. */
export function journalBalance(values: FieldValues) {
  const [debits, credits] = [side(values, "debit"), side(values, "credit")];
  return debits === credits
    ? undefined
    : `The journal doesn't balance: debits are ${money(debits)} and credits are ${money(credits)}.`;
}
export const journalTotals = (values: FieldValues) => [
  { field: "Total debits", value: money(side(values, "debit")) },
  { field: "Total credits", value: money(side(values, "credit")) },
];
export const journalDebits = (values: FieldValues) => side(values, "debit");
/** The lines as Finance takes them: one side each, a project or location in the line's dimensions. */
export const journalLineInputs = (values: FieldValues) =>
  linesOf(values, "lines").map((line) => ({
    account_id: line.account!.value,
    description: line.description!.value,
    [line.side!.value]: line.amount!.value,
    ...(line.project || line.location
      ? {
          dimensions: {
            ...(line.project ? { project: line.project.value } : {}),
            ...(line.location ? { location: line.location.value } : {}),
          },
        }
      : {}),
  }));

export const journalCreate: ActionDefinition = {
  id: "journal.create",
  mode: "create",
  noun: "journal",
  record: "journal",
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
    journalLinesField,
  ],
  form: {
    schema: createJournalRequestSchema,
    set: { company_id: "The company in use.", currency: "Defaults to the company's base currency." },
  },
  problem: journalBalance,
  totals: journalTotals,
  async execute(action, values, key) {
    const input = createJournalRequestSchema.parse({
      company_id: action.company,
      journal_date: values.journal_date!.value,
      ...(values.reference_number ? { reference_number: values.reference_number.value } : {}),
      lines: journalLineInputs(values),
    });
    return action.sources.journals!.create(action.context, input, key, randomUUID());
  },
  // Its submit step is offered once saved (A2); without journal steps, `nextStep` says where.
  readBack: journalReadBack,
  expect: (values) => ({
    total: side(values, "debit"),
    lines: String(linesOf(values, "lines").length),
    state: "draft",
  }),
  nextStep:
    "Next step: open it in Finance › Journals and submit it for approval. It is posted only after it is approved.",
};
