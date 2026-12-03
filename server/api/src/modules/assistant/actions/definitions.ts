import { randomUUID } from "node:crypto";
import {
  customerMasterInputSchema,
  customerMasterQuerySchema,
  customerMasterUpdateSchema,
  productInputSchema,
  productLookupQuerySchema,
  productQuerySchema,
  purchaseQuerySchema,
  supplierInputSchema,
  supplierProfileSchema,
} from "@nexora/contracts";
import type { z } from "zod";
import {
  choiceField,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
} from "./fields.js";
import { bankingActions } from "./banking.js";
import { journalCreate } from "./journals.js";
import { assetCreate, assetImprovementCreate } from "./assets.js";
import { employeeCreate } from "./people.js";
import { fleetActions } from "./fleet.js";
import { settingsActions } from "./settings.js";
import { purchaseOrderCreate, purchaseRequestCreate } from "./purchases.js";
import { salesActions } from "./sales.js";

export type {
  ActionContext,
  ActionDefinition,
  ActionField,
  ActionSources,
  ActionTarget,
  FieldChoice,
  FieldValue,
  FieldValues,
} from "./fields.js";

const statusChoices = async () => [
  { label: "Active", value: "active" },
  { label: "Inactive", value: "inactive" },
];

/** The contact and address questions customers and suppliers share. */
function partyFields(noun: string, shape: typeof customerMasterInputSchema.shape | typeof supplierInputSchema.shape) {
  return [
    textField("name", "Name", `What is the ${noun}'s name?`, shape.name, { required: true }),
    textField(
      "contact_name",
      "Contact person",
      `Who is the contact person at this ${noun}?`,
      supplierProfileSchema.shape.contact_name,
    ),
    textField("phone", "Phone", "What is their phone number?", shape.phone),
    textField("email", "Email", "What is their email address?", shape.email, {
      hint: "Enter a valid email address, such as accounts@example.com.",
    }),
    textField("address", "Address", "What is their address?", shape.address),
    textField("tax_id", "Tax number", "What is their tax registration number (NTN)?", shape.tax_id),
  ];
}

// ——— Customers (finance subledger) ———

const customerCurrencies = async ({ sources, context, company }: ActionContext) => {
  const directory = await sources.customers!.customerMasters(
    context,
    customerMasterQuerySchema.parse({ company_id: company, limit: 1 }),
  );
  // The base currency first: it is the usual answer.
  return [...directory.currencies]
    .sort((a, b) => Number(b.code === directory.base_currency) - Number(a.code === directory.base_currency))
    .map((currency) => ({ label: currency.code, value: currency.code }));
};

const customerFields = (mode: "create" | "update"): ActionField[] => [
  ...partyFields("customer", customerMasterInputSchema.shape),
  // The default currency is fixed once the customer exists.
  ...(mode === "create"
    ? [
        choiceField(
          "default_currency",
          "Default currency",
          "Which currency do you invoice this customer in?",
          customerCurrencies,
        ),
      ]
    : []),
  choiceField("status", "Status", "Should the customer be active or inactive?", statusChoices),
];

function customerInput(values: FieldValues, company: string, base?: z.infer<typeof customerMasterUpdateSchema>) {
  const text = (key: string, fallback = "") => (values[key] === undefined ? fallback : (valueOf(values, key) ?? ""));
  return {
    company_id: company,
    name: text("name", base?.name),
    tax_id: text("tax_id", base?.tax_id),
    email: text("email", base?.email),
    phone: text("phone", base?.phone),
    status: (text("status", base?.status ?? "active") || "active") as "active" | "inactive",
    address: text("address", base?.address),
    profile: supplierProfileSchema.parse({
      ...base?.profile,
      contact_name: text("contact_name", base?.profile.contact_name),
    }),
  };
}

const customerReadBack: ActionDefinition["readBack"] = async ({ sources, context, company }, id) => {
  const record = await sources.customers!.customerMasterSummary(context, company, id);
  return {
    name: record.name,
    evidence: {
      source: "customer",
      record_id: record.id,
      label: record.code,
      detail: `${record.name} · ${record.status === "active" ? "Active" : "Inactive"} · ${record.default_currency}`,
    },
  };
};

async function findCustomer(
  { sources, context, company }: ActionContext,
  identifier: string,
): Promise<ActionTarget | undefined> {
  const directory = await sources.customers!.customerMasters(
    context,
    customerMasterQuerySchema.parse({ company_id: company, limit: 2 }),
    identifier.trim().toLowerCase(),
  );
  if (directory.items.length !== 1) return undefined;
  const record = await sources.customers!.customerMaster(context, company, directory.items[0]!.id);
  const display = (value: string) => ({ value, display: shown(value) });
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    values: {
      name: display(record.name),
      contact_name: display(record.profile.contact_name),
      phone: display(record.phone),
      email: display(record.email),
      address: display(record.address),
      tax_id: display(record.tax_id),
      status: { value: record.status, display: record.status === "active" ? "Active" : "Inactive" },
    },
  };
}

const customerCreate: ActionDefinition = {
  id: "customer.create",
  mode: "create",
  noun: "customer",
  label: "New customer",
  permissions: ["finance.subledger.manage"],
  fields: customerFields("create"),
  available: (sources) => Boolean(sources.customers),
  async execute({ sources, context, company }, values, key) {
    const input = customerMasterInputSchema.parse({
      ...customerInput(values, company),
      default_currency: valueOf(values, "default_currency"),
    });
    return sources.customers!.createCustomerMaster(context, input, key);
  },
  readBack: customerReadBack,
};

const customerUpdate: ActionDefinition = {
  id: "customer.update",
  mode: "update",
  noun: "customer",
  label: "Change customer",
  permissions: ["finance.subledger.manage"],
  fields: customerFields("update"),
  available: (sources) => Boolean(sources.customers),
  load: findCustomer,
  async execute({ sources, context, company }, values, key, target) {
    const current = target!.record as z.infer<typeof customerMasterUpdateSchema> & { version: number };
    // Updates replace the whole profile, so unchanged fields are carried over from the record just read.
    const input = customerMasterUpdateSchema.parse({
      ...customerInput(values, company, current),
      expected_version: target!.version,
    });
    return sources.customers!.updateCustomerMaster(context, target!.id, input, key);
  },
  readBack: customerReadBack,
};

// ——— Suppliers (procurement) ———

const supplierFields: ActionField[] = [
  ...partyFields("supplier", supplierInputSchema.shape),
  choiceField("status", "Status", "Should the supplier be active or inactive?", statusChoices),
];

const supplierReadBack: ActionDefinition["readBack"] = async ({ sources, context, company }, id) => {
  const record = await sources.suppliers!.supplierSummary(context, company, id);
  return {
    name: record.name,
    evidence: {
      source: "supplier",
      record_id: record.id,
      label: record.code,
      detail: `${record.name} · ${record.status === "active" ? "Active" : "Inactive"}`,
    },
  };
};

type SupplierRecord = z.infer<typeof supplierInputSchema> & { id: string; code: string; version: number };

function supplierInput(values: FieldValues, company: string, base?: SupplierRecord) {
  const text = (key: string, fallback = "") => (values[key] === undefined ? fallback : (valueOf(values, key) ?? ""));
  return supplierInputSchema.parse({
    company_id: company,
    name: text("name", base?.name),
    tax_id: text("tax_id", base?.tax_id),
    email: text("email", base?.email),
    phone: text("phone", base?.phone),
    address: text("address", base?.address),
    status: text("status", base?.status ?? "active") || "active",
    profile: supplierProfileSchema.parse({
      ...base?.profile,
      contact_name: text("contact_name", base?.profile?.contact_name),
    }),
    ...(base ? { expected_version: base.version } : {}),
  });
}

const supplierCreate: ActionDefinition = {
  id: "supplier.create",
  mode: "create",
  noun: "supplier",
  label: "New supplier",
  permissions: ["procurement.vendor.create"],
  fields: supplierFields,
  available: (sources) => Boolean(sources.suppliers),
  async execute({ sources, context, company }, values, key) {
    return (await sources.suppliers!.saveSupplier(context, null, supplierInput(values, company), key, randomUUID()))
      .record;
  },
  readBack: supplierReadBack,
};

const supplierUpdate: ActionDefinition = {
  id: "supplier.update",
  mode: "update",
  noun: "supplier",
  label: "Change supplier",
  permissions: ["procurement.vendor.create"],
  fields: supplierFields,
  available: (sources) => Boolean(sources.suppliers),
  async load({ sources, context, company }, identifier) {
    const directory = await sources.suppliers!.suppliers(
      context,
      purchaseQuerySchema.parse({ company_id: company, limit: 2 }),
      identifier.trim().toLowerCase(),
    );
    if (directory.items.length !== 1) return undefined;
    const record = directory.items[0]! as SupplierRecord;
    const display = (value: string | undefined) => ({ value: value ?? "", display: shown(value) });
    return {
      id: record.id,
      code: record.code,
      name: record.name,
      version: record.version,
      record,
      values: {
        name: display(record.name),
        contact_name: display(record.profile?.contact_name),
        phone: display(record.phone),
        email: display(record.email),
        address: display(record.address),
        tax_id: display(record.tax_id),
        status: { value: record.status, display: record.status === "active" ? "Active" : "Inactive" },
      },
    };
  },
  async execute({ sources, context, company }, values, key, target) {
    return (
      await sources.suppliers!.saveSupplier(
        context,
        target!.id,
        supplierInput(values, company, target!.record as SupplierRecord),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: supplierReadBack,
};

// ——— Products (inventory) ———

/** Categories offered as choices (the first twelve), or those matching a typed name. */
const productCategories = async ({ sources, context, company }: ActionContext, search = "") =>
  (
    await sources.products!.lookups(
      context,
      productLookupQuerySchema.parse({ company_id: company, kind: "category", search, limit: search ? 50 : 12 }),
    )
  ).items.map((category) => ({ label: category.name, value: category.id }));
const allUnits = async ({ sources, context, company }: ActionContext) =>
  (await sources.products!.options(context, company)).units.map((unit) => ({ label: unit, value: unit }));
const productUnits = async (action: ActionContext) => (await allUnits(action)).slice(0, 12);
const productShape = productInputSchema.shape;

const productFields: ActionField[] = [
  textField("name", "Name", "What is the product called?", productShape.name, { required: true }),
  choiceField("type", "Type", "Is it goods or a service?", async () => [
    { label: "Goods", value: "goods" },
    { label: "Service", value: "service" },
  ]),
  choiceField(
    "category_id",
    "Category",
    "Which category does it belong to?",
    (action) => productCategories(action),
    true,
    productCategories,
  ),
  choiceField("unit", "Unit", "What unit is it sold in?", productUnits, true, allUnits),
  textField("sale_price", "Sale price", "What is its sale price?", productShape.sale_price, {
    hint: "Enter an amount such as 1250 or 1250.50.",
  }),
  textField("cost", "Cost", "What does it cost you?", productShape.cost, {
    hint: "Enter an amount such as 900 or 900.75.",
  }),
  textField(
    "low_stock_level",
    "Low-stock level",
    "At what quantity should it count as low stock?",
    productShape.low_stock_level,
    { hint: "Enter a quantity such as 10." },
  ),
  choiceField("status", "Status", "Should the product be active or inactive?", statusChoices),
];

type ProductRecord = z.infer<typeof productInputSchema> & { id: string; code: string; version: number };
const productKeys = Object.keys(productShape).filter((key) => key !== "expected_version");

function productInput(values: FieldValues, company: string, currency: string, base?: ProductRecord) {
  const picked = base
    ? Object.fromEntries(
        productKeys.filter((key) => key in base).map((key) => [key, (base as Record<string, unknown>)[key]]),
      )
    : {};
  const changes = Object.fromEntries(
    Object.entries(values).flatMap(([key, entry]) => (entry ? [[key, entry.value]] : [])),
  );
  const type = (changes.type ?? picked.type ?? "goods") as string;
  return productInputSchema.parse({
    ...picked,
    company_id: company,
    ...(base ? {} : { currency, track_inventory: type === "goods" }),
    ...changes,
    ...(type === "service" ? { track_inventory: false, manufacture_enabled: false } : {}),
    ...(base ? { expected_version: base.version } : {}),
  });
}

const productReadBack: ActionDefinition["readBack"] = async ({ sources, context, company }, id) => {
  const record = await sources.products!.get(context, company, id);
  return {
    name: record.name,
    evidence: {
      source: "product",
      record_id: record.id,
      label: record.code,
      detail: `${record.name} · ${record.category || "No category"} · ${record.unit} · Sale price ${record.currency} ${record.sale_price}`,
    },
  };
};

const productCreate: ActionDefinition = {
  id: "product.create",
  mode: "create",
  noun: "product",
  label: "New product",
  permissions: ["inventory.item.create"],
  fields: productFields,
  available: (sources) => Boolean(sources.products),
  async execute({ sources, context, company }, values, key) {
    // Products are priced in the company's base currency (listed first).
    const [base] = (await sources.products!.options(context, company)).currencies;
    if (!base) throw new Error("This company has no active currency for products.");
    return (await sources.products!.save(context, null, productInput(values, company, base.code), key, randomUUID()))
      .record;
  },
  readBack: productReadBack,
};

const productUpdate: ActionDefinition = {
  id: "product.update",
  mode: "update",
  noun: "product",
  label: "Change product",
  permissions: ["inventory.item.create"],
  fields: productFields.filter((field) => field.key !== "type"),
  available: (sources) => Boolean(sources.products),
  async load({ sources, context, company }, identifier) {
    // The exact code or name, as the assistant's product answers look it up.
    const directory = await sources.products!.list(
      context,
      productQuerySchema.parse({ company_id: company, limit: 2 }),
      identifier.trim().toLowerCase(),
    );
    const matches = directory.items;
    if (matches.length !== 1) return undefined;
    const record = (await sources.products!.get(context, company, matches[0]!.id)) as unknown as ProductRecord & {
      category?: string;
    };
    const display = (value: unknown) => ({ value: String(value ?? ""), display: shown(String(value ?? "")) });
    return {
      id: record.id,
      code: record.code,
      name: record.name,
      version: record.version,
      record,
      values: {
        name: display(record.name),
        category_id: { value: String(record.category_id ?? ""), display: shown(record.category) },
        unit: display(record.unit),
        sale_price: display(record.sale_price),
        cost: display(record.cost),
        low_stock_level: display(record.low_stock_level),
        status: { value: record.status, display: record.status === "active" ? "Active" : "Inactive" },
      },
    };
  },
  async execute({ sources, context, company }, values, key, target) {
    const base = target!.record as ProductRecord;
    return (
      await sources.products!.save(
        context,
        target!.id,
        productInput(values, company, base.currency, base),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: productReadBack,
};

export const actionDefinitions: readonly ActionDefinition[] = [
  customerCreate,
  customerUpdate,
  supplierCreate,
  supplierUpdate,
  productCreate,
  productUpdate,
  ...bankingActions,
  ...salesActions,
  purchaseRequestCreate,
  journalCreate,
  purchaseOrderCreate,
  assetCreate,
  assetImprovementCreate,
  employeeCreate,
  ...settingsActions,
  ...fleetActions,
];
export const actionDefinition = (id: string) => actionDefinitions.find((definition) => definition.id === id);
