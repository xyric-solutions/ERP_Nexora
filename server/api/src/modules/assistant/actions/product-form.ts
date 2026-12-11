import { productLookupQuerySchema, type ProductLookupKind } from "@nexora/contracts";
import { z } from "zod";
import {
  choiceField,
  dateField,
  linesOf,
  readableDate,
  recordField,
  shown,
  textField,
  type ActionContext,
  type ActionField,
  type FieldChoice,
  type FieldValue,
  type FieldValues,
  type RecordChoice,
} from "./fields.js";

/**
 * The rest of the Products screen's form (assistant plan, Phase I, I1): what the product can be
 * used for, default discounts and taxes, invoicing, storage, packaging, opening stock, the
 * preferred supplier, its accounts and default location and warehouse. Every question can be
 * skipped (the screen's own defaults apply) and "skip the rest" leaves them all.
 */
const percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/)
  .refine((value) => Number(value) <= 100);
const quantity = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const positive = quantity.refine((value) => Number(value) > 0);
const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/);

const optional = (field: ActionField, skipped: string): ActionField => ({ ...field, required: false, skipped });
const goods = (scope: { values: FieldValues }) => (scope.values.type?.value ?? "goods") === "goods";
const yesNo = async (): Promise<FieldChoice[]> => [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];

/** A number typed with a "%" or thousands separators, checked by the screen's own rule. */
function numberField(
  key: string,
  label: string,
  prompt: string,
  schema: z.ZodType,
  hint: string,
  options: { skipped: string; suffix?: string; applies?: ActionField["applies"]; required?: boolean },
): ActionField {
  return {
    ...textField(key, label, prompt, schema, { hint }),
    required: options.required ?? false,
    skipped: options.skipped,
    input: "amount",
    ...(options.applies ? { applies: options.applies } : {}),
    async parse(text) {
      const cleaned = text
        .trim()
        .replace(/\s*%$/, "")
        .replace(/(?<=\d),(?=\d{3}\b)/g, "");
      if (!schema.safeParse(cleaned).success) return { error: hint };
      return { value: cleaned, display: `${cleaned}${options.suffix ?? ""}` };
    },
  };
}

/** Records the Products screen offers for a field: categories, suppliers, accounts, locations, warehouses. */
const lookup =
  (kind: ProductLookupKind) =>
  async ({ sources, context, company }: ActionContext, search: string): Promise<RecordChoice[]> =>
    (
      await sources.products!.lookups(
        context,
        productLookupQuerySchema.parse({ company_id: company, kind, search, limit: search ? 50 : 8 }),
      )
    ).items.map((item) => ({
      label: `${item.code} · ${item.name}`,
      value: item.id,
      code: item.code,
      name: item.name,
    }));

const recordOf = (
  key: string,
  label: string,
  prompt: string,
  kind: ProductLookupKind,
  noun: string,
  applies?: ActionField["applies"],
) =>
  optional(
    recordField(key, label, prompt, lookup(kind), { required: false, noun, ...(applies ? { applies } : {}) }),
    "None",
  );

/** Packaging units (a box, a carton) the company has, for a packaging rule. */
const packagingUnits = async ({ sources, context, company }: ActionContext): Promise<FieldChoice[]> =>
  ((await sources.products!.options(context, company)).measurement_units ?? [])
    .filter((unit) => unit.category === "packaging" && unit.status === "active")
    .map((unit) => ({ label: unit.name, value: unit.id }));

const opening = (scope: { values: FieldValues }) =>
  goods(scope) && Number(scope.values.opening_quantity?.value ?? 0) > 0;

export const productMoreFields: ActionField[] = [
  optional(choiceField("sales_enabled", "Can be sold", "Can it be sold?", yesNo), "Yes"),
  optional(choiceField("purchase_enabled", "Can be bought", "Can it be bought?", yesNo), "Yes"),
  {
    ...optional(choiceField("manufacture_enabled", "Can be manufactured", "Is it manufactured in-house?", yesNo), "No"),
    applies: goods,
  },
  numberField(
    "sale_discount",
    "Sale discount",
    "What default discount does it sell at (a percentage)? Skip for none.",
    percent,
    "Enter a percentage from 0 to 100, such as 5 or 2.5.",
    { skipped: "0%", suffix: "%" },
  ),
  numberField(
    "purchase_discount",
    "Purchase discount",
    "What default discount is it bought at (a percentage)? Skip for none.",
    percent,
    "Enter a percentage from 0 to 100, such as 5 or 2.5.",
    { skipped: "0%", suffix: "%" },
  ),
  numberField(
    "sales_tax",
    "Sales tax",
    "What sales tax rate applies to it (a percentage)? Skip for none.",
    percent,
    "Enter a percentage from 0 to 100, such as 18.",
    { skipped: "0%", suffix: "%" },
  ),
  numberField(
    "purchase_tax",
    "Purchase tax",
    "What purchase tax rate applies to it (a percentage)? Skip for none.",
    percent,
    "Enter a percentage from 0 to 100, such as 18.",
    { skipped: "0%", suffix: "%" },
  ),
  numberField(
    "non_filer_tax",
    "Non-filer tax",
    "What extra tax applies for non-filers (a percentage)? Skip for none.",
    percent,
    "Enter a percentage from 0 to 100, such as 4.",
    { skipped: "0%", suffix: "%" },
  ),
  optional(
    choiceField(
      "invoice_policy",
      "Invoice on",
      "Is it invoiced on the quantity ordered or the quantity delivered?",
      async () => [
        { label: "Ordered quantity", value: "ordered" },
        { label: "Delivered quantity", value: "delivered" },
      ],
    ),
    "Ordered quantity",
  ),
  {
    ...textField(
      "bin_location",
      "Bin location",
      "Where is it kept (a bin or shelf)? Skip if none.",
      z.string().trim().max(120),
    ),
    skipped: "None",
    applies: goods,
  },
  numberField(
    "weight",
    "Weight",
    "What does one unit weigh? Skip if not needed.",
    quantity,
    "Enter a quantity such as 2.5.",
    { skipped: "0", applies: goods },
  ),
  numberField(
    "large_pack_size",
    "Large pack size",
    "How many units are in a large pack? Skip for 1.",
    positive,
    "Enter a quantity greater than zero, such as 12.",
    { skipped: "1", applies: goods },
  ),
  numberField(
    "small_pack_size",
    "Small pack size",
    "How many units are in a small pack? Skip for 1.",
    positive,
    "Enter a quantity greater than zero, such as 6.",
    { skipped: "1", applies: goods },
  ),
  {
    ...optional(
      choiceField(
        "add_packaging",
        "Packaging",
        "Is it also bought or sold in packaging, such as a box or carton?",
        yesNo,
      ),
      "None",
    ),
    sends: "packaging_rules",
    applies: goods,
  },
  {
    key: "packaging_rules",
    label: "Packaging",
    prompt: "",
    required: true,
    applies: (scope) => goods(scope) && scope.values.add_packaging?.value === "yes",
    lines: {
      noun: "packaging",
      max: 30,
      fields: [
        choiceField("unit_id", "Packaging unit", "Which packaging unit?", (action) => packagingUnits(action)),
        numberField(
          "quantity",
          "Contents",
          "How many of the product's own units does it hold?",
          positive,
          "Enter a quantity greater than zero, such as 12.",
          { skipped: "", required: true },
        ),
      ],
      describe: (line) => `${line.unit_id?.display ?? "?"} of ${line.quantity?.display ?? "?"}`,
    },
    // Asked line by line through `lines`, never as one answer.
    async parse() {
      return { error: "" };
    },
  },
  numberField(
    "opening_quantity",
    "Opening quantity",
    "How much of it do you hold now, for its opening stock? Skip for none.",
    quantity,
    "Enter a quantity such as 100.",
    { skipped: "0", applies: goods },
  ),
  { ...dateField("opening_date", "Opening date", "On what date was that quantity held?"), applies: opening },
  numberField(
    "opening_rate",
    "Opening rate",
    "At what cost per unit?",
    amount,
    "Enter an amount such as 900 or 900.50.",
    { skipped: "0", applies: opening },
  ),
  recordOf(
    "preferred_supplier_id",
    "Preferred supplier",
    "Which supplier do you usually buy it from? Skip if none.",
    "supplier",
    "supplier",
  ),
  recordOf(
    "stock_account_id",
    "Stock account",
    "Which stock (asset) account holds its value? Skip to use the default.",
    "stock_account",
    "stock account",
    goods,
  ),
  recordOf(
    "income_account_id",
    "Income account",
    "Which income account do its sales go to? Skip to use the default.",
    "income_account",
    "income account",
  ),
  recordOf(
    "expense_account_id",
    "Expense account",
    "Which expense account do its costs go to? Skip to use the default.",
    "expense_account",
    "expense account",
  ),
  recordOf("location_id", "Location", "Which location does it belong to? Skip if none.", "location", "location"),
  recordOf(
    "default_warehouse_id",
    "Default warehouse",
    "Which warehouse is it usually kept in? Skip if none.",
    "warehouse",
    "warehouse",
    goods,
  ),
];

/** The answers above as the Products schema wants them (booleans, packaging rules). */
export function productMoreInput(changes: Record<string, unknown>, values: FieldValues): Record<string, unknown> {
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(changes).filter(([key]) => key !== "add_packaging" && !key.startsWith("packaging_rules")),
  );
  for (const key of ["sales_enabled", "purchase_enabled", "manufacture_enabled"])
    if (typeof out[key] === "string") out[key] = out[key] === "yes";
  // A record or date cleared (or never chosen) is sent as none.
  for (const key of nullable) if (out[key] === "") out[key] = null;
  if (values.add_packaging?.value === "no") out.packaging_rules = [];
  if (values.add_packaging?.value === "yes")
    out.packaging_rules = linesOf(values, "packaging_rules").map((line) => ({
      unit_id: line.unit_id!.value,
      quantity: line.quantity!.value,
    }));
  // Opening stock without a quantity has no date or rate.
  if (values.opening_quantity && Number(values.opening_quantity.value) === 0)
    Object.assign(out, { opening_date: null, opening_rate: "0" });
  return out;
}
const nullable = [
  "category_id",
  "opening_date",
  "preferred_supplier_id",
  "stock_account_id",
  "income_account_id",
  "expense_account_id",
  "location_id",
  "default_warehouse_id",
];

const said = (value: string | null | undefined, display?: string): FieldValue => ({
  value: value ?? "",
  display: display ?? shown(value),
});
const flag = (value: boolean) => ({ value: value ? "yes" : "no", display: value ? "Yes" : "No" });

/** The current values of the fields above, for a product being changed. */
export function productMoreValues(record: Record<string, unknown>): FieldValues {
  const text = (key: string) => (record[key] === null || record[key] === undefined ? "" : String(record[key]));
  const named = (key: string, name: string) =>
    record[key] ? said(String(record[key]), shown(record[name] as string | null)) : said("", "None");
  return {
    sales_enabled: flag(Boolean(record.sales_enabled)),
    purchase_enabled: flag(Boolean(record.purchase_enabled)),
    manufacture_enabled: flag(Boolean(record.manufacture_enabled)),
    sale_discount: said(text("sale_discount"), `${text("sale_discount")}%`),
    purchase_discount: said(text("purchase_discount"), `${text("purchase_discount")}%`),
    sales_tax: said(text("sales_tax"), `${text("sales_tax")}%`),
    purchase_tax: said(text("purchase_tax"), `${text("purchase_tax")}%`),
    non_filer_tax: said(text("non_filer_tax"), `${text("non_filer_tax")}%`),
    invoice_policy: said(
      text("invoice_policy"),
      record.invoice_policy === "delivered" ? "Delivered quantity" : "Ordered quantity",
    ),
    bin_location: said(text("bin_location")),
    weight: said(text("weight")),
    large_pack_size: said(text("large_pack_size")),
    small_pack_size: said(text("small_pack_size")),
    opening_quantity: said(text("opening_quantity")),
    opening_date: record.opening_date
      ? said(text("opening_date"), readableDate(text("opening_date")))
      : said("", "None"),
    opening_rate: said(text("opening_rate")),
    preferred_supplier_id: named("preferred_supplier_id", "preferred_supplier_name"),
    stock_account_id: named("stock_account_id", "stock_account_name"),
    income_account_id: named("income_account_id", "income_account_name"),
    expense_account_id: named("expense_account_id", "expense_account_name"),
    location_id: named("location_id", "location_name"),
    default_warehouse_id: named("default_warehouse_id", "default_warehouse_name"),
  };
}
