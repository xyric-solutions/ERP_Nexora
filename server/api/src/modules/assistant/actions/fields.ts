import type { AssistantEvidence } from "@nexora/contracts";
import type { BudgetService } from "../../budget/service.js";
import type { z } from "zod";
import type { AppDependencies } from "../../../app.js";
import type { BankingActorContext } from "../../banking/source-repository.js";

/**
 * The building blocks of assistant actions: what a definition asks for, how each
 * answer is checked, and the module methods it may call. Each definition asks for
 * its fields one at a time, validates every answer with the module's own contract
 * schema, and saves through the module's existing repository method, which
 * re-checks permission, company access and the record's rules as the screens do.
 */
type Dependency<K extends keyof AppDependencies> = NonNullable<AppDependencies[K]>;

export interface ActionSources {
  /** Phase B: bank accounts (governed: draft → submit → approve; deactivate → close). */
  bankAccounts?:
    | Pick<
        Dependency<"bankingRepository">,
        | "listAccounts"
        | "getAccount"
        | "listLedgerAccounts"
        | "createAccount"
        | "updateAccount"
        | "submitAccount"
        | "decideAccount"
        | "changeStatus"
      >
    | undefined;
  /** Phase B (U6): bank reconciliations, their adjustments and statement imports. */
  reconciliations?:
    | Pick<
        Dependency<"bankingReconciliationRepository">,
        "setup" | "list" | "get" | "create" | "setManualSelection" | "submit" | "decide"
      >
    | undefined;
  adjustments?:
    | Pick<Dependency<"bankingReconciliationAdjustmentRepository">, "get" | "create" | "submit" | "decide" | "post">
    | undefined;
  statements?: Pick<Dependency<"bankingStatementRepository">, "list" | "get" | "finalize"> | undefined;
  customers?:
    | Pick<
        Dependency<"subledgerRepository">,
        "createCustomerMaster" | "updateCustomerMaster" | "customerMaster" | "customerMasterSummary" | "customerMasters"
      >
    | undefined;
  suppliers?: Pick<Dependency<"procurementRepository">, "saveSupplier" | "supplierSummary" | "suppliers"> | undefined;
  products?:
    | (Pick<Dependency<"inventoryRepository">, "save" | "get" | "list" | "lookups" | "options"> &
        /** Phase P (P4): the units a product can be bought in, for a purchase line. */
        Partial<
          Pick<
            Dependency<"inventoryRepository">,
            /** Phase I (I1): categories and units of measure; products counted per category. */
            "units" | "categories" | "count"
          >
        >)
    | undefined;
  payments?:
    | Pick<
        Dependency<"bankingPaymentRepository">,
        | "create"
        | "get"
        | "options"
        | "listNominalAccounts"
        | "workflowOptions"
        | "list"
        | "update"
        | "submit"
        | "decide"
        | "post"
        | "reverse"
      >
    | undefined;
  receipts?:
    | Pick<
        Dependency<"bankingReceiptRepository">,
        | "create"
        | "get"
        | "options"
        | "listNominalAccounts"
        | "workflowOptions"
        | "list"
        | "update"
        | "submit"
        | "decide"
        | "post"
        | "reverse"
      >
    | undefined;
  purchases?:
    | Pick<
        Dependency<"procurementRepository">,
        "save" | "get" | "options" | "products" | "list" | "suppliers" | "action" | "approvers" | "flow"
      >
    | undefined;
  assets?:
    | (Pick<Dependency<"fixedAssetsService">, "repository" | "lifecycle" | "detail"> &
        /** Phase FA: who may approve (FA2), depreciation runs (FA4). */
        Partial<Pick<Dependency<"fixedAssetsService">, "reports" | "depreciation" | "workspace">>)
    | undefined;
  /** Phase BU: budget versions submitted and decided (BU2), generated (BU3); transfers and closures (BU4). */
  budget?:
    | (Pick<BudgetService, "records" | "governance" | "forecasting"> & Partial<Pick<BudgetService, "reporting">>)
    | undefined;
  /** Phase H: HR and Payroll, through HR's own repository (every record private: never sent to Gemini). */
  people?: Dependency<"hrRepository"> | undefined;
  /** H6: the company's time zone, for times typed in the chat (an interview at 10:30). */
  clock?: Pick<Dependency<"companyClock">, "read"> | undefined;
  sales?:
    | (Pick<Dependency<"salesRepository">, "save" | "get" | "lookups" | "derive"> &
        /** Phase S: the commercial steps (S1), lists and posting preparation (S2). */
        Partial<
          Pick<
            Dependency<"salesRepository">,
            "action" | "list" | "overview" | "prepareAccounting" | "prepareStock" | "productUnits"
          >
        >)
    | undefined;
  journals?:
    | (Pick<Dependency<"financeJournalRepository">, "create" | "get" | "options"> &
        /** Phase A (A2): find a journal, change or delete its draft, its steps, and who may post it. */
        Partial<
          Pick<
            Dependency<"financeJournalRepository">,
            | "list"
            | "postingEligibility"
            | "update"
            | "deleteDraft"
            | "submit"
            | "decide"
            | "reverse"
            | "assistantApprovers"
            /** A3: recurring journal templates. */
            | "listRecurring"
            | "createRecurring"
            | "updateRecurring"
            | "changeRecurringStatus"
            | "listOccurrences"
          >
        >)
    | undefined;
  /** Phase S (S2): Finance's receivable operations and Stock's movements, posted from a sales document. */
  subledger?:
    | (Pick<Dependency<"subledgerRepository">, "workspace" | "action"> &
        /** S5: customer receipts (settlements), with the assistant's read-only views of them. */
        Partial<
          Pick<
            Dependency<"subledgerRepository">,
            | "create"
            | "assistantReceiptOptions"
            | "assistantCustomerReceipts"
            | "assistantApprovers"
            | "assistantInvoiceCustomer"
            /** Phase P (P3): a supplier bill or payment prepared for posting. */
            | "preparePurchase"
            /** Phase P (P6): what the company still owes a supplier it deactivates. */
            | "assistantSupplierAccount"
            /** Phase A (A5): offsets, revaluations and reversals, the credits an offset applies, open balances. */
            | "assistantOperations"
            | "assistantCustomerCredits"
            | "ageingTotals"
          >
        >)
    | undefined;
  stock?:
    | (Pick<Dependency<"stockRepository">, "get" | "action"> &
        /** Phase P (P3): a goods receipt received into Stock (its warehouse, its stock receipt). */
        Partial<
          Pick<
            Dependency<"stockRepository">,
            | "create"
            | "lookups"
            | "assistantOperationForSource"
            /** Phase I: what a warehouse or product holds, and stock operations by kind. */
            | "workspace"
            /** I4: stock movements by code, state, kind, product or warehouse (an assistant-only read). */
            | "assistantOperations"
          >
        >)
    | undefined;
  tax?:
    | (Pick<Dependency<"taxRepository">, "save" | "get" | "options"> &
        /** P3: withholding definitions for a supplier payment prepared for posting; A4: status changes. */
        Partial<Pick<Dependency<"taxRepository">, "list" | "status">>)
    | undefined;
  masters?:
    | (Pick<Dependency<"referenceMasterRepository">, "create" | "get"> &
        /** Phase A (A2): projects and locations for a journal line's dimensions; Phase MD: renamed and (de)activated. */
        Partial<Pick<Dependency<"referenceMasterRepository">, "list" | "update" | "status">>)
    | undefined;
  fleet?:
    | (Pick<
        Dependency<"fleetRepository">,
        | "lookups"
        | "saveVehicle"
        | "getVehicle"
        | "saveDriver"
        | "getDriver"
        | "createFuel"
        | "getFuel"
        | "createMaintenance"
        | "getMaintenance"
      > &
        /** Phase FL (FL2): finding a vehicle or driver to change, and the tools kept in a vehicle. */
        Partial<Pick<Dependency<"fleetRepository">, "vehicles" | "drivers" | "tools" | "saveTool">>)
    | undefined;
  /** Phase M (M2): bills of materials, production plans and manufacturing orders. */
  manufacturing?:
    | Pick<
        Dependency<"manufacturingRepository">,
        | "lookups"
        | "productUnits"
        | "boms"
        | "getBom"
        | "bomByProduct"
        | "saveBom"
        | "plans"
        | "getPlan"
        | "savePlan"
        | "convertPlan"
        | "materialBalance"
        | "orders"
        | "getOrder"
        | "saveOrder"
        | "action"
      >
    | undefined;
  warehouses?:
    | (Pick<Dependency<"inventoryRepository">, "saveWarehouse" | "getWarehouse" | "lookups"> &
        /** Phase I (I2): warehouses found by code or name, to change or deactivate one. */
        Partial<
          Pick<
            Dependency<"inventoryRepository">,
            | "warehouses"
            /** I3: stock transfers (ST-) between warehouses. */
            | "transfers"
            | "getTransfer"
            | "saveTransfer"
          >
        >)
    | undefined;
  /** Phase A (A4): nominal accounts of the chart, changed by a Super Admin. */
  nominals?:
    | Pick<Dependency<"financeNominalRepository">, "list" | "get" | "options" | "create" | "update" | "changeStatus">
    | undefined;
  /** A4: the chart's categories and sections, and who may approve them. */
  hierarchy?:
    | (Pick<Dependency<"financeHierarchyRepository">, "list" | "change"> &
        Partial<Pick<Dependency<"financeHierarchyRepository">, "assistantApprovers">>)
    | undefined;
  /** A4: the company's currencies and exchange rates. */
  currencies?:
    | Pick<
        Dependency<"financeCurrencyRepository">,
        | "listCompanyCurrencies"
        | "listCompanyCurrencyRates"
        | "createCompanyCurrencyRate"
        | "correctCompanyCurrencyRate"
        | "changeCompanyCurrencyRateStatus"
        | "changeCompanyCurrencyStatus"
      >
    | undefined;
  /** A6: the company's fiscal years and their periods, soft-closed, locked or reopened. */
  calendars?: Pick<Dependency<"fiscalCalendarRepository">, "list" | "detail"> | undefined;
  periods?: Dependency<"financePeriodRepository"> | undefined;
  /** A new user's governed request (report of 2026-12-11, R10): raised here, approved by another administrator. */
  security?:
    | Pick<
        Dependency<"securityRepository">,
        "listUserOptions" | "createUserRequest" | "actOnUserRequest" | "assistantUserRequests"
      >
    | undefined;
  /** Phase B: bank transfers (U4) and revaluations (U5), through their own banking repositories. */
  transfers?:
    | Pick<
        Dependency<"bankingTransferRepository">,
        "list" | "get" | "options" | "workflowOptions" | "create" | "update" | "submit" | "decide" | "post" | "reverse"
      >
    | undefined;
  revaluations?:
    | Pick<
        Dependency<"bankingRevaluationRepository">,
        | "list"
        | "get"
        | "getPolicy"
        | "preview"
        | "approverOptions"
        | "create"
        | "update"
        | "submit"
        | "decide"
        | "post"
        | "reverse"
      >
    | undefined;
}

export interface ActionContext {
  sources: ActionSources;
  context: BankingActorContext;
  company: string;
  /** Today in the company's time zone (YYYY-MM-DD); UTC when not given. */
  today?: (() => Promise<string>) | undefined;
}

/** A collected answer: the value sent to the module and how it reads in the summary. */
export interface FieldValue {
  value: string;
  display: string;
  /** Facts about the chosen record that later questions need (its currency, required dimensions…). */
  meta?: Record<string, string>;
}
export type FieldValues = Record<string, FieldValue | null>;
export interface FieldChoice {
  label: string;
  value: string;
}

/** What a field can see while it is asked: every answer so far, and its line's answers inside a line. */
export interface FieldScope {
  values: FieldValues;
  line?: { index: number; values: FieldValues } | undefined;
}

export type Parsed = FieldValue | { error: string };

export interface ActionField {
  key: string;
  label: string;
  prompt: string;
  required: boolean;
  /**
   * The create schema key the answer fills, when it isn't the field's own key: dotted for
   * nested keys ("profile.contact_name"), and relative to the line inside line items.
   */
  sends?: string;
  /** Other schema keys the same answer fills (a "use" choice setting module, treatment and trigger). */
  alsoSends?: readonly string[];
  /** The answer names the record the new one is saved under (sent in the path, so no schema key). */
  under?: true;
  /** The user's answer as a value, or the reason it cannot be accepted. */
  parse(text: string, action: ActionContext, scope: FieldScope): Promise<Parsed>;
  /** Answers offered as buttons. */
  choices?(action: ActionContext, scope: FieldScope): Promise<FieldChoice[]>;
  /** Quick mode: the usual answer to a required question, shown on the summary as filled in. */
  usual?(action: ActionContext, scope: FieldScope): Promise<string | undefined>;
  /** Asked only when this holds (for example, a customer only for a customer receipt). */
  applies?(scope: FieldScope): boolean;
  /** How a skipped answer reads in the summary, such as "Automatic" for a code the server allocates. */
  skipped?: string;
  /**
   * How the edit form shows it (text when not given). A choice or record is shown by
   * its label, anything else by its value: both are what `parse` accepts back.
   */
  input?: "text" | "date" | "amount" | "choice" | "record";
  /** A choice that also accepts an answer not among `choices` (a record found by its code or name). */
  open?: boolean;
  /** Line items: these fields are asked for each line, then "add another or done". */
  lines?: {
    noun: string;
    fields: readonly ActionField[];
    min?: number;
    max: number;
    describe?(line: FieldValues): string;
  };
}

/** The record an update or step changes, read before anything is asked. */
export interface ActionTarget {
  id: string;
  code: string;
  name: string;
  version: number;
  /** The current values of the fields that can be changed, for the before → after summary. */
  values: FieldValues;
  record: unknown;
  /** Steps: the record's state now (draft, submitted…), checked against the step's `from`. */
  state?: string;
  /** Steps: what the record is, shown above the step's own details in the summary. */
  facts?: { field: string; value: string }[];
}

/** A next step offered once a record is saved or moved on. */
export interface ActionOffer {
  label: string;
  /** The chat message that starts it, such as "submit bank payment BP-2026-00000012". */
  value: string;
}

export interface ReadBack {
  evidence: AssistantEvidence;
  /** The record's name or, for documents, what it is (shown in the completion message). */
  name: string;
  /**
   * Saved values compared with what the user confirmed (see ActionDefinition.expect).
   * `state` also decides which next steps are offered.
   */
  facts?: Record<string, string>;
  /** Anything the saved record still needs, said after saving (for example, readiness warnings). */
  note?: string;
}

/**
 * - create: a new record, every field asked in turn.
 * - update: chosen fields of an existing record (masters).
 * - step: a lifecycle step on an existing record (submit, approve, post…), asking only
 *   what the step needs (an approver, a reason) before its own confirmation.
 */
export type ActionMode = "create" | "update" | "step";

/**
 * Plan F8: how a create definition covers the module's create schema (the one its screen
 * saves through). Each schema key is asked by a field (`sends`, else its key) or listed
 * here; a unit test fails on any key that is neither.
 */
export interface FormCoverage {
  schema: z.ZodType;
  /** For a schema with several shapes (a discriminated union): the discriminator value of the one saved. */
  variant?: string;
  /** Keys filled without asking, each with how: the company in use, the line's position, copied from the source… */
  set: Readonly<Record<string, string>>;
  /** Keys not asked yet, each naming the plan phase that adds them; listed in the coverage report. */
  later?: Readonly<Record<string, string>>;
}

export interface ActionDefinition {
  id: string;
  mode: ActionMode;
  noun: string;
  label: string;
  permissions: readonly string[];
  fields: readonly ActionField[];
  /** Creates: the module's create schema and what is filled without asking (F8). */
  form?: FormCoverage;
  available(sources: ActionSources): boolean;
  /**
   * The kind of record it creates or acts on (such as "bank-payment"); steps for the
   * same kind are offered once it is saved or moved on.
   */
  record?: string;
  /**
   * Steps that make a record of another kind (assigning a salary to an employee): the kind
   * whose next steps are offered once it is done. By default, `record`.
   */
  follows?: string;
  /**
   * A step whose answers are never filled in from the record or from the last time it was taken
   * (each production movement has its own quantity and date): every question is asked.
   */
  fresh?: boolean;
  /**
   * A new record's questions that confirming it later needs answered: asked when the request itself
   * said "and confirm it", though quick mode would leave them empty.
   */
  toConfirm?: readonly string[];
  /**
   * Said with the first question, without stopping the request: something a later step will
   * need that is missing now (for example, no salary structure yet when an employee is added).
   */
  caution?(action: ActionContext): Promise<string | undefined>;
  /**
   * Steps: hidden answers known from the record before anything is asked (keys starting with
   * "_", never shown or sent), such as an employee's joining date for "joining date" answers.
   */
  given?(target: ActionTarget, action: ActionContext): FieldValues;
  /**
   * Steps: how the record's state reads after its reference when it is continued (F9), such
   * as "is placed; the hire request is next". By default "is a placed employee".
   */
  stateLabel?(state: string): string | undefined;
  /** Steps: the states the record must be in. */
  from?: readonly string[];
  /** Steps: the words that ask for it, the first used in offers ("submit", "activate"). */
  verbs?: readonly string[];
  /** Steps: how the outcome reads, such as "Submitted" or "Posted". */
  done?: string;
  /** Steps: the step said of the record when it can't be taken ("send it to the workshop"); by default "<verb> it". */
  doing?: string;
  /** Steps: a reference shown in examples ("BP-2026-00000012"). */
  example?: string;
  /**
   * Steps: whether to offer it after the record reached a state in `from`, given its
   * read-back facts (for example, approve only when the user is the assigned approver).
   */
  offer?(facts: Record<string, string>, action: ActionContext): boolean;
  /** Steps: never offered as a button (a reversal); said in words when a record is continued (F9). */
  manual?: boolean;
  /** Manual steps: how to ask for it, in a sentence, when the default ("To reverse it, ask …") reads badly. */
  /** Given the record and the user too (Phase S, additive): an empty hint leaves the step out (a cancel the record already blocks). */
  manualHint?(code: string, target?: ActionTarget, action?: ActionContext): string;
  /** Manual steps said together: the steps whose hint this one's covers (they add nothing of their own). */
  hintCovers?: readonly string[];
  /**
   * Checked after permission, before any question: an answer explaining what is
   * missing first (for example, no approved purchase request to order from).
   */
  prepare?(action: ActionContext): Promise<{ status: "help"; message: string; links: never[] } | undefined>;
  /**
   * Steps and updates: checked once the record is loaded (and a step's state is right), before any
   * question: why it can't be done (no assignment that can move, a request pending, not a draft).
   */
  ready?(action: ActionContext, target: ActionTarget): Promise<string | undefined>;
  /** Updates and steps: the record named by a code or exact name, or undefined when none or several match. */
  load?(action: ActionContext, identifier: string): Promise<ActionTarget | undefined>;
  /** Steps: said with a refusal from the module (such as who the assigned approver is). */
  refused?(target: ActionTarget): string | undefined;
  /** Why the answers cannot be saved as they are (for example, an unbalanced journal). */
  problem?(values: FieldValues, target?: ActionTarget): string | undefined;
  /**
   * Summary rows the module works out from the answers, read when the summary is shown
   * (a reconciliation's opening balance and expected difference); `problem` is shown like a broken rule.
   */
  preview?(
    action: ActionContext,
    values: FieldValues,
  ): Promise<{ rows?: { field: string; value: string }[]; problem?: string }>;
  /** Steps and updates: said when the record named isn't found (instead of "no record with the reference …"). */
  missing?(identifier: string): string;
  /** Steps: said when no record is named, given the step's first verb (a payroll month: "Tell me which month …"). */
  unnamed?(verb: string): string;
  /** Extra summary rows, such as a document's total. */
  totals?(values: FieldValues): { field: string; value: string }[];
  /** Saves through the module's own method; `key` makes a retry or double confirm return the same record. */
  execute(action: ActionContext, values: FieldValues, key: string, target?: ActionTarget): Promise<{ id: string }>;
  /** The saved record read back from the database. */
  readBack(action: ActionContext, id: string): Promise<ReadBack | undefined>;
  /** What the read-back must show (compared with ReadBack.facts); by default its name. */
  expect?(values: FieldValues, target?: ActionTarget): Record<string, string>;
  /** Said with the summary, before confirming: anything that cannot be undone, such as no approval step. */
  notice?: string;
  /** Said after saving, such as the approval step that follows a draft. */
  nextStep?: string;
  /** Answers are never sent to Gemini to read values out of the request (personal data). */
  private?: boolean;
}

const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "That value is not valid.";

/** A free-text field validated by the module's own schema for it. */
export function textField(
  key: string,
  label: string,
  prompt: string,
  schema: z.ZodType,
  options: { required?: boolean; hint?: string; applies?: ActionField["applies"]; skipped?: string } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? false,
    ...(options.applies ? { applies: options.applies } : {}),
    ...(options.skipped ? { skipped: options.skipped } : {}),
    async parse(text) {
      const parsed = schema.safeParse(text.trim());
      if (!parsed.success) return { error: options.hint ?? firstIssue(parsed.error) };
      const value = String(parsed.data);
      return { value, display: value };
    },
  };
}

/** A field answered by choosing one option (by its label or value, ignoring case). */
export function choiceField(
  key: string,
  label: string,
  prompt: string,
  choices: (action: ActionContext, scope: FieldScope) => Promise<FieldChoice[]>,
  required = true,
  /** Every option an answer may name, when there are more than the choices offered. */
  candidates?: (action: ActionContext, text: string) => Promise<FieldChoice[]>,
): ActionField {
  return {
    key,
    label,
    prompt,
    required,
    choices,
    input: "choice",
    ...(candidates ? { open: true } : {}),
    async parse(text, action, scope) {
      const wanted = text.trim().toLowerCase();
      const options = candidates ? await candidates(action, text.trim()) : await choices(action, scope);
      const match = options.find(
        (choice) => choice.value.toLowerCase() === wanted || choice.label.toLowerCase() === wanted,
      );
      if (match) return { value: match.value, display: match.label };
      const offered = candidates ? await choices(action, scope) : options;
      return {
        error: `Choose one of: ${offered.map((choice) => choice.label).join(", ")}${candidates ? ", or type another one's exact name" : ""}.`,
      };
    },
  };
}

/** A record found by its code or name: "CUS-004", "Lahore Traders" or the "CUS-004 · Lahore Traders" button. */
export interface RecordChoice extends FieldChoice {
  code: string;
  name: string;
  meta?: Record<string, string>;
}

/**
 * A field naming another record. The first few are offered as buttons; any other
 * is found by searching. An exact code or name is taken; a single partial match is
 * taken too (the summary shows it before anything is saved); several ask again.
 */
export function recordField(
  key: string,
  label: string,
  prompt: string,
  find: (action: ActionContext, search: string, scope: FieldScope) => Promise<RecordChoice[]>,
  options: {
    required?: boolean;
    applies?: ActionField["applies"];
    noun?: string;
    offer?: number;
    skipped?: string;
    sends?: string;
  } = {},
): ActionField {
  const noun = options.noun ?? label.toLowerCase();
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.applies ? { applies: options.applies } : {}),
    ...(options.skipped ? { skipped: options.skipped } : {}),
    ...(options.sends ? { sends: options.sends } : {}),
    input: "record",
    open: true,
    async choices(action, scope) {
      return (await find(action, "", scope)).slice(0, options.offer ?? 8).map(({ label, value }) => ({ label, value }));
    },
    async parse(text, action, scope) {
      const wanted = text.trim().toLowerCase();
      // A required record cannot be skipped; an optional one never gets here (the engine skips it).
      if (/^(?:skip|none|n\/?a|no|-)$/i.test(wanted))
        return { error: `${/^[aeiou]/i.test(noun) ? "An" : "A"} ${noun} is needed here.` };
      // A button sends the whole label; a typed answer is a code or a name.
      const search = text.includes(" · ") ? text.split(" · ")[0]!.trim() : text.trim();
      const found = await find(action, search, scope);
      const exact = found.filter((choice) =>
        [choice.label, choice.code, choice.name, choice.value].some((entry) => entry.toLowerCase() === wanted),
      );
      const pick = exact.length === 1 ? exact[0] : exact.length === 0 && found.length === 1 ? found[0] : undefined;
      if (pick) return { value: pick.value, display: pick.label, ...(pick.meta ? { meta: pick.meta } : {}) };
      if (found.length > 1)
        return {
          error: `Several ${noun} records match "${text.trim()}": ${found
            .slice(0, 5)
            .map((choice) => choice.label)
            .join(", ")}${found.length > 5 ? " and more" : ""}. Type the exact code or name.`,
        };
      return { error: `I couldn't find ${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun} matching "${text.trim()}".` };
    },
  };
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : undefined;
};
const shiftDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const readableDate = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} ${months[month! - 1]![0]!.toUpperCase()}${months[month! - 1]!.slice(1)} ${year}`;
};
export const companyToday = async (action: ActionContext) =>
  (await action.today?.()) ?? new Date().toISOString().slice(0, 10);

/** A date in words the way people type it: "today", "yesterday", 2026-12-02, 2/12/2026 (day first) or 2 Dec 2026. */
export function parseDate(text: string, today: string): string | undefined {
  const value = text.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  if (value === "today") return today;
  if (value === "yesterday") return shiftDays(today, -1);
  if (value === "tomorrow") return shiftDays(today, 1);
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (match) return iso(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  if (match) return iso(Number(match[3]), Number(match[2]), Number(match[1]));
  match =
    /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+) (\d{4})$/.exec(value) ??
    /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/.exec(value);
  if (match) {
    const [day, name] = /^\d/.test(match[1]!) ? [match[1]!, match[2]!] : [match[2]!, match[1]!];
    const month = months.indexOf(name.slice(0, 3)) + 1;
    return month ? iso(Number(match[3]), month, Number(day)) : undefined;
  }
  return undefined;
}

/** A date, offered as Today and Yesterday by the company's clock. */
export function dateField(
  key: string,
  label: string,
  prompt: string,
  options: { required?: boolean; applies?: ActionField["applies"]; notFuture?: boolean; skipped?: string } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.applies ? { applies: options.applies } : {}),
    ...(options.skipped ? { skipped: options.skipped } : {}),
    input: "date",
    async choices() {
      return [
        { label: "Today", value: "today" },
        { label: "Yesterday", value: "yesterday" },
      ];
    },
    async parse(text, action) {
      const today = await companyToday(action);
      const day = parseDate(text, today);
      if (day && options.notFuture && day > today) return { error: "The date can't be in the future." };
      return day
        ? { value: day, display: readableDate(day) }
        : { error: "Enter a date such as today, 2 Dec 2026 or 02/12/2026 (day first)." };
    },
  };
}

/** An amount as people type it ("5,000", "PKR 1,250.50"), validated by the module's schema for it. */
export function amountField(
  key: string,
  label: string,
  prompt: string,
  schema: z.ZodType,
  options: {
    required?: boolean;
    applies?: ActionField["applies"];
    suggest?: (action: ActionContext, scope: FieldScope) => Promise<FieldChoice[]>;
  } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.applies ? { applies: options.applies } : {}),
    ...(options.suggest ? { choices: options.suggest } : {}),
    input: "amount",
    async parse(text) {
      const cleaned = text
        .trim()
        .replace(/^(?:[a-z]{3}|rs\.?)\s*/i, "")
        .replace(/(?<=\d),(?=\d{2,3}(?:\D|$))/g, "");
      const parsed = schema.safeParse(cleaned);
      if (!parsed.success || !/^\d+(?:\.\d+)?$/.test(cleaned))
        return { error: "Enter an amount such as 5000 or 1,250.50." };
      return { value: String(parsed.data), display: money(cleaned) };
    },
  };
}

/** A decimal with thousands separators and at most two decimals when they are not zero. */
export function money(value: string) {
  const [whole, fraction = ""] = value.split(".");
  const cents = fraction.replace(/0+$/, "");
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return cents ? `${grouped}.${fraction.padEnd(2, "0").slice(0, Math.max(2, cents.length))}` : grouped;
}

export const valueOf = (values: FieldValues, key: string) => values[key]?.value;
export const shown = (value: string | null | undefined) => (value && value.trim() ? value : "—");

/** The answers for each line of a line-items field, in order. */
export function linesOf(values: FieldValues, key: string): FieldValues[] {
  const count = Number(values[`${key}.n`]?.value ?? 0);
  return Array.from({ length: count }, (_, index) =>
    Object.fromEntries(
      Object.entries(values).flatMap(([entry, value]) =>
        entry.startsWith(`${key}.${index}.`) ? [[entry.slice(`${key}.${index}.`.length), value]] : [],
      ),
    ),
  );
}

/** Exact decimal sum of decimal strings (to 8 places, as amounts are stored). */
export function sum(amounts: readonly string[]) {
  const scale = 10n ** 8n;
  const total = amounts.reduce((acc, amount) => {
    const [whole, fraction = ""] = amount.split(".");
    return acc + BigInt(whole || "0") * scale + BigInt((fraction + "00000000").slice(0, 8));
  }, 0n);
  const fraction = (total % scale).toString().padStart(8, "0").replace(/0+$/, "");
  return `${total / scale}${fraction ? `.${fraction}` : ""}`;
}

/** Exact product of two decimal strings, to 8 places. */
export function times(a: string, b: string) {
  const scaled = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole || "0") * 10n ** 8n + BigInt((fraction + "00000000").slice(0, 8));
  };
  const product = (scaled(a) * scaled(b)) / 10n ** 8n;
  const fraction = (product % 10n ** 8n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${product / 10n ** 8n}${fraction ? `.${fraction}` : ""}`;
}

/** Two decimals are the same number ("5000" and "5000.00000000"). */
export const sameAmount = (a: string, b: string) => sum([a]) === sum([b]);
