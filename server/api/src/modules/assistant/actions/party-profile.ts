import { randomUUID } from "node:crypto";
import {
  supplierAddressSchema,
  supplierBankAccountSchema,
  supplierProfileSchema,
  type SupplierProfile,
} from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  linesOf,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionField,
  type FieldChoice,
  type FieldValues,
} from "./fields.js";

/**
 * The business profile the Customers screen collects (assistant plan, Phase S, S6): identity,
 * contact, billing and delivery address, tax, payment terms, bank accounts and notes, the same
 * shared profile (BusinessProfileFields) Suppliers use. Every question is optional; "skip the
 * rest" leaves the rest at the screen's own defaults.
 */
const profile = supplierProfileSchema.shape;
const address = supplierAddressSchema.shape;
const bank = supplierBankAccountSchema.shape;

const optional = (field: ActionField, skipped: string): ActionField => ({ ...field, required: false, skipped });
const text = (key: string, label: string, prompt: string, schema: z.ZodType, sends: string, hint?: string) => ({
  ...textField(key, label, prompt, schema, { skipped: "None", ...(hint ? { hint } : {}) }),
  sends,
});
const choices = (entries: readonly (readonly [string, string])[]) => async (): Promise<FieldChoice[]> =>
  entries.map(([value, label]) => ({ label, value }));

const entityTypes = [
  ["company", "Company"],
  ["individual", "Individual"],
] as const;
const taxStatuses = [
  ["registered", "Registered"],
  ["unregistered", "Unregistered"],
  ["exempt", "Exempt"],
] as const;
const paymentMethods = [
  ["bank_transfer", "Bank transfer"],
  ["cheque", "Cheque"],
  ["cash", "Cash"],
  ["other", "Other"],
] as const;
const yesNo = [
  ["yes", "Yes"],
  ["no", "No"],
] as const;
const differentDelivery = (scope: { values: FieldValues }) => scope.values.delivery_same_as_billing?.value === "no";
const addsBankAccount = (scope: { values: FieldValues }) => scope.values.add_bank_account?.value === "yes";

const creditDays: ActionField = {
  key: "credit_days",
  label: "Credit days",
  prompt: "How many days of credit do you give them (0 to 365)? Skip for none.",
  required: false,
  skipped: "0 days",
  sends: "profile.credit_days",
  input: "amount",
  async parse(answer) {
    const days = /^\s*(\d{1,3})\s*(?:days?)?\s*$/i.exec(answer)?.[1];
    if (days === undefined || Number(days) > 365) return { error: "Enter a whole number of days from 0 to 365." };
    return { value: String(Number(days)), display: `${Number(days)} days` };
  },
};

/** The bank accounts a customer pays from (for matching receipts and refunds), or a supplier is paid into. */
const bankAccountLines: ActionField = {
  key: "bank_accounts",
  label: "Bank accounts",
  prompt: "",
  required: true,
  sends: "profile.bank_accounts",
  applies: addsBankAccount,
  lines: {
    noun: "bank account",
    max: 10,
    fields: [
      textField("bank_name", "Bank", "Which bank is the account with?", bank.bank_name, { required: true }),
      textField("account_title", "Account title", "What is the account title?", bank.account_title, { required: true }),
      text(
        "account_number",
        "Account number",
        "What is the account number? Skip if you give the IBAN instead.",
        bank.account_number,
        "account_number",
      ),
      text(
        "iban",
        "IBAN",
        "What is the IBAN? Skip if none.",
        bank.iban,
        "iban",
        "Enter a valid IBAN including its check digits.",
      ),
      text(
        "swift",
        "SWIFT/BIC",
        "What is the bank's SWIFT/BIC code? Skip if none.",
        bank.swift,
        "swift",
        "Enter an 8 or 11 character SWIFT/BIC.",
      ),
      text("branch", "Branch", "Which branch? Skip if not needed.", bank.branch, "branch"),
      text("branch_code", "Branch code", "What is the branch code? Skip if none.", bank.branch_code, "branch_code"),
      text("country", "Country", "Which country is the bank in? Skip if local.", bank.country, "country"),
      text(
        "account_currency",
        "Currency",
        "Which currency is the account in (such as PKR)? Skip if the usual one.",
        bank.currency,
        "currency",
        "Use a three-letter currency code, such as PKR.",
      ),
    ],
    describe: (line) =>
      [line.bank_name?.display, line.account_title?.display, line.iban?.value || line.account_number?.value]
        .filter(Boolean)
        .join(" · "),
  },
  async parse() {
    return { error: "" };
  },
};

/**
 * The profile questions, in the screen's order. `currencies` offers the company's currencies for
 * the preferred currency; bank accounts are added on a new record only (changed on the screen).
 */
export function profileFields(
  noun: string,
  currencies: (action: ActionContext) => Promise<FieldChoice[]>,
  mode: "create" | "update",
): ActionField[] {
  return [
    {
      ...optional(
        choiceField("entity_type", "Type", `Is the ${noun} a company or an individual?`, choices(entityTypes)),
        "Company",
      ),
      sends: "profile.entity_type",
    },
    text(
      "trading_name",
      "Trading name",
      "What is their trading or display name? Skip if it is the same as the name.",
      profile.trading_name,
      "profile.trading_name",
    ),
    text(
      "category",
      "Category",
      `Which ${noun} category are they in (such as Retail or Distributor)? Skip if none.`,
      profile.category,
      "profile.category",
    ),
    text(
      "registration_number",
      "Registration number",
      "What is their business registration number? Skip if none.",
      profile.registration_number,
      "profile.registration_number",
    ),
    text(
      "website",
      "Website",
      "What is their website? Skip if none.",
      profile.website,
      "profile.website",
      "Enter a full web address, such as https://example.com.",
    ),
    text(
      "contact_title",
      "Contact title",
      "What is the contact person's title (Mr, Ms, Dr)? Skip if none.",
      profile.contact_title,
      "profile.contact_title",
    ),
    text(
      "designation",
      "Contact designation",
      "What is the contact person's designation (such as Accounts Manager)? Skip if none.",
      profile.designation,
      "profile.designation",
    ),
    text(
      "mobile",
      "Mobile",
      "What is the contact person's mobile number? Skip if none.",
      profile.mobile,
      "profile.mobile",
    ),
    text(
      "billing_city",
      "City",
      "Which city is the billing address in? Skip if none.",
      profile.billing_city,
      "profile.billing_city",
    ),
    text(
      "billing_province",
      "Province",
      "Which province or state? Skip if none.",
      profile.billing_province,
      "profile.billing_province",
    ),
    text(
      "billing_postal_code",
      "Postal code",
      "What is the postal code? Skip if none.",
      profile.billing_postal_code,
      "profile.billing_postal_code",
    ),
    text(
      "billing_country",
      "Country",
      "Which country? Skip if local.",
      profile.billing_country,
      "profile.billing_country",
    ),
    {
      ...optional(
        choiceField(
          "delivery_same_as_billing",
          "Delivery address",
          "Do goods go to the same address as the bills?",
          choices(yesNo),
        ),
        "Same as billing",
      ),
      sends: "profile.delivery_same_as_billing",
    },
    ...(
      [
        ["street", "Delivery street", "What is the delivery street address?"],
        ["city", "Delivery city", "Which city is it in?"],
        ["province", "Delivery province", "Which province or state? Skip if none."],
        ["postal_code", "Delivery postal code", "What is its postal code? Skip if none."],
        ["country", "Delivery country", "Which country? Skip if local."],
      ] as const
    ).map(([key, label, prompt]) => ({
      ...text(`delivery_${key}`, label, prompt, address[key], `profile.delivery_address.${key}`),
      applies: differentDelivery,
    })),
    {
      ...optional(
        choiceField("tax_status", "Tax status", "Are they registered for sales tax?", choices(taxStatuses)),
        "Unregistered",
      ),
      sends: "profile.tax_status",
    },
    text(
      "tax_registration",
      "Sales tax number",
      "What is their sales tax registration number (STRN)? Skip if none.",
      profile.tax_registration,
      "profile.tax_registration",
    ),
    text(
      "withholding_reference",
      "Withholding reference",
      "What is their withholding tax reference? Skip if none.",
      profile.withholding_reference,
      "profile.withholding_reference",
    ),
    {
      ...optional(
        choiceField(
          "payment_method",
          "Payment method",
          noun === "supplier" ? "How do you usually pay them?" : "How do they usually pay?",
          choices(paymentMethods),
        ),
        "Not specified",
      ),
      sends: "profile.payment_method",
    },
    // A supplier gives the company credit; the company gives a customer credit.
    noun === "supplier"
      ? { ...creditDays, prompt: "How many days of credit do they give you (0 to 365)? Skip for none." }
      : creditDays,
    {
      ...optional(
        choiceField(
          "preferred_currency",
          "Preferred currency",
          `Which currency do they prefer to ${noun === "supplier" ? "be paid" : "pay"} in? Skip if not specified.`,
          (action) => currencies(action),
        ),
        "Not specified",
      ),
      sends: "profile.currency",
    },
    text(
      "payment_reference",
      "Payment reference",
      "What reference should their payments carry (such as their account code)? Skip if none.",
      profile.payment_reference,
      "profile.payment_reference",
    ),
    ...(mode === "create"
      ? [
          {
            ...optional(
              choiceField(
                "add_bank_account",
                "Bank accounts",
                "Do you want to add their bank account?",
                choices(yesNo),
              ),
              "None",
            ),
            sends: "profile.bank_accounts",
          },
          bankAccountLines,
        ]
      : []),
    text("notes", "Internal notes", "Any internal notes about them? Skip if none.", profile.notes, "profile.notes"),
  ];
}

/** Profile keys the questions above send, by field key (without "profile."). */
const profileKeys = (fields: readonly ActionField[]) =>
  fields
    .filter((field) => field.sends?.startsWith("profile.") && !field.lines && field.key !== "add_bank_account")
    .map((field) => [field.key, field.sends!.slice("profile.".length)] as const);

/** The profile to save: the answers given, the record's own (on an update) or the screen's defaults for the rest. */
export function profileInput(
  values: FieldValues,
  fields: readonly ActionField[],
  base?: SupplierProfile,
  /** Answers already folded in by the caller (the contact person). */
  extra: Partial<SupplierProfile> = {},
): SupplierProfile {
  const result: Record<string, unknown> = { ...base, ...extra };
  const delivery: Record<string, unknown> = { ...base?.delivery_address };
  for (const [key, path] of profileKeys(fields)) {
    if (values[key] === undefined) continue;
    const answer = valueOf(values, key);
    const value =
      key === "credit_days"
        ? Number(answer ?? 0)
        : key === "delivery_same_as_billing"
          ? answer !== "no"
          : key === "entity_type"
            ? (answer ?? "company")
            : key === "tax_status"
              ? (answer ?? "unregistered")
              : key === "payment_method"
                ? (answer ?? "unspecified")
                : (answer ?? "");
    if (path.startsWith("delivery_address.")) delivery[path.slice("delivery_address.".length)] = value;
    else result[path] = value;
  }
  result.delivery_address = delivery;
  if (values.add_bank_account?.value === "yes")
    result.bank_accounts = linesOf(values, "bank_accounts").map((line, index) => ({
      id: randomUUID(),
      bank_name: valueOf(line, "bank_name") ?? "",
      account_title: valueOf(line, "account_title") ?? "",
      account_number: valueOf(line, "account_number") ?? "",
      iban: valueOf(line, "iban") ?? "",
      swift: valueOf(line, "swift") ?? "",
      branch: valueOf(line, "branch") ?? "",
      branch_code: valueOf(line, "branch_code") ?? "",
      country: valueOf(line, "country") ?? "",
      currency: valueOf(line, "account_currency") ?? "",
      // The first account is the default one, as the screen makes the first account added.
      is_default: index === 0,
    }));
  return supplierProfileSchema.parse(result);
}

/** Why the profile answers can't be saved (a bank account with neither number nor IBAN). */
export function profileProblem(values: FieldValues): string | undefined {
  if (values.add_bank_account?.value !== "yes") return undefined;
  const lines = linesOf(values, "bank_accounts");
  const missing = lines.findIndex((line) => !valueOf(line, "account_number") && !valueOf(line, "iban"));
  return missing >= 0 ? `Bank account ${missing + 1} needs an account number or an IBAN.` : undefined;
}

const labels = (entries: readonly (readonly [string, string])[]) =>
  Object.fromEntries(entries) as Record<string, string>;
/** A record's profile as the update summary shows it ("before" values). */
export function profileValues(record: Partial<SupplierProfile> | undefined): FieldValues {
  // A record saved before a profile key existed carries the screen's defaults for it.
  const defaults = supplierProfileSchema.parse({});
  const saved: SupplierProfile = {
    ...defaults,
    ...record,
    delivery_address: { ...defaults.delivery_address, ...record?.delivery_address },
  };
  const display = (value: string) => ({ value, display: shown(value) });
  const named = (value: string, names: Record<string, string>) => ({ value, display: names[value] ?? value });
  return {
    entity_type: named(saved.entity_type, labels(entityTypes)),
    trading_name: display(saved.trading_name),
    category: display(saved.category),
    registration_number: display(saved.registration_number),
    website: display(saved.website),
    contact_title: display(saved.contact_title),
    designation: display(saved.designation),
    mobile: display(saved.mobile),
    billing_city: display(saved.billing_city),
    billing_province: display(saved.billing_province),
    billing_postal_code: display(saved.billing_postal_code),
    billing_country: display(saved.billing_country),
    delivery_same_as_billing: saved.delivery_same_as_billing
      ? { value: "yes", display: "Same as billing" }
      : { value: "no", display: "Different" },
    delivery_street: display(saved.delivery_address.street),
    delivery_city: display(saved.delivery_address.city),
    delivery_province: display(saved.delivery_address.province),
    delivery_postal_code: display(saved.delivery_address.postal_code),
    delivery_country: display(saved.delivery_address.country),
    tax_status: named(saved.tax_status, labels(taxStatuses)),
    tax_registration: display(saved.tax_registration),
    withholding_reference: display(saved.withholding_reference),
    payment_method: named(saved.payment_method, { ...labels(paymentMethods), unspecified: "Not specified" }),
    credit_days: { value: String(saved.credit_days), display: `${saved.credit_days} days` },
    preferred_currency: { value: saved.currency, display: saved.currency || "Not specified" },
    payment_reference: display(saved.payment_reference),
    notes: display(saved.notes),
  };
}
