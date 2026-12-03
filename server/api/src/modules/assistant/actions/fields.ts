import type { AssistantEvidence } from "@nexora/contracts";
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
  customers?:
    | Pick<
        Dependency<"subledgerRepository">,
        "createCustomerMaster" | "updateCustomerMaster" | "customerMaster" | "customerMasterSummary" | "customerMasters"
      >
    | undefined;
  suppliers?: Pick<Dependency<"procurementRepository">, "saveSupplier" | "supplierSummary" | "suppliers"> | undefined;
  products?: Pick<Dependency<"inventoryRepository">, "save" | "get" | "list" | "lookups" | "options"> | undefined;
  payments?:
    | Pick<
        Dependency<"bankingPaymentRepository">,
        "create" | "get" | "options" | "listNominalAccounts" | "workflowOptions"
      >
    | undefined;
  receipts?:
    | Pick<
        Dependency<"bankingReceiptRepository">,
        "create" | "get" | "options" | "listNominalAccounts" | "workflowOptions"
      >
    | undefined;
  purchases?:
    | Pick<Dependency<"procurementRepository">, "save" | "get" | "options" | "products" | "list" | "suppliers">
    | undefined;
  assets?: Pick<Dependency<"fixedAssetsService">, "repository" | "lifecycle" | "detail"> | undefined;
  people?:
    Pick<Dependency<"hrRepository">, "createEmployeeDraft" | "getEmployeeDraft" | "listOrganizationUnits"> | undefined;
  sales?: Pick<Dependency<"salesRepository">, "save" | "get" | "lookups"> | undefined;
  journals?: Pick<Dependency<"financeJournalRepository">, "create" | "get" | "options"> | undefined;
  tax?: Pick<Dependency<"taxRepository">, "save" | "get" | "options"> | undefined;
  masters?: Pick<Dependency<"referenceMasterRepository">, "create" | "get"> | undefined;
  fleet?:
    | Pick<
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
      >
    | undefined;
  warehouses?: Pick<Dependency<"inventoryRepository">, "saveWarehouse" | "getWarehouse" | "lookups"> | undefined;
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
  /** The user's answer as a value, or the reason it cannot be accepted. */
  parse(text: string, action: ActionContext, scope: FieldScope): Promise<Parsed>;
  /** Answers offered as buttons. */
  choices?(action: ActionContext, scope: FieldScope): Promise<FieldChoice[]>;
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

/** The record an update changes, read before anything is asked. */
export interface ActionTarget {
  id: string;
  code: string;
  name: string;
  version: number;
  /** The current values of the fields that can be changed, for the before → after summary. */
  values: FieldValues;
  record: unknown;
}

export interface ReadBack {
  evidence: AssistantEvidence;
  /** The record's name or, for documents, what it is (shown in the completion message). */
  name: string;
  /** Saved values compared with what the user confirmed (see ActionDefinition.expect). */
  facts?: Record<string, string>;
  /** Anything the saved record still needs, said after saving (for example, readiness warnings). */
  note?: string;
}

export interface ActionDefinition {
  id: string;
  mode: "create" | "update";
  noun: string;
  label: string;
  permissions: readonly string[];
  fields: readonly ActionField[];
  available(sources: ActionSources): boolean;
  /**
   * Checked after permission, before any question: an answer explaining what is
   * missing first (for example, no approved purchase request to order from).
   */
  prepare?(action: ActionContext): Promise<{ status: "help"; message: string; links: never[] } | undefined>;
  /** Updates: the record named by a code or exact name, or undefined when none or several match. */
  load?(action: ActionContext, identifier: string): Promise<ActionTarget | undefined>;
  /** Why the answers cannot be saved as they are (for example, an unbalanced journal). */
  problem?(values: FieldValues): string | undefined;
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
  options: { required?: boolean; applies?: ActionField["applies"]; noun?: string; offer?: number } = {},
): ActionField {
  const noun = options.noun ?? label.toLowerCase();
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.applies ? { applies: options.applies } : {}),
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
  options: { required?: boolean; applies?: ActionField["applies"]; notFuture?: boolean } = {},
): ActionField {
  return {
    key,
    label,
    prompt,
    required: options.required ?? true,
    ...(options.applies ? { applies: options.applies } : {}),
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
        .replace(/^[a-z]{3}\s*/i, "")
        .replace(/(?<=\d),(?=\d{3}\b)/g, "");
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
