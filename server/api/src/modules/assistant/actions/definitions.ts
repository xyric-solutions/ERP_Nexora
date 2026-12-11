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
  money,
  shown,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldValues,
} from "./fields.js";
import { profileFields, profileInput, profileProblem, profileValues } from "./party-profile.js";
import { productMoreFields, productMoreInput, productMoreValues } from "./product-form.js";
import { bankingActions } from "./banking.js";
import { bankingSteps } from "./banking-steps.js";
import { journalStepActions, journalUpdate } from "./journal-steps.js";
import { journalCreate } from "./journals.js";
import { recurringJournalActions } from "./recurring-journals.js";
import { chartOfAccountsActions } from "./chart-of-accounts.js";
import { subledgerOperationActions } from "./subledger-operations.js";
import { fiscalPeriodActions } from "./fiscal-periods.js";
import { taxChangeActions } from "./tax-changes.js";
import { currencyRateActions } from "./currency-rates.js";
import { assetCreate, assetImprovementCreate } from "./assets.js";
import { assetStepActions, assetUpdate } from "./asset-steps.js";
import { assetEventCreates, assetEventStepActions } from "./asset-events.js";
import { depreciationRunCreate, depreciationRunStepActions } from "./depreciation-runs.js";
import { assetCategoryCreate, assetCategorySteps, assetCategoryUpdate } from "./asset-categories.js";
import { budgetStepActions } from "./budget-steps.js";
import { budgetVersionActions } from "./budget-versions.js";
import { budgetRequestActions } from "./budget-requests.js";
import { employeeCreate } from "./people.js";
import { userCreate } from "./users.js";
import { hireActions } from "./hr-hire.js";
import { masterActions } from "./hr-masters.js";
import { movementActions } from "./hr-movements.js";
import { recordActions } from "./hr-records.js";
import { attendanceActions } from "./hr-attendance.js";
import { shiftActions } from "./hr-shifts.js";
import { leaveActions } from "./hr-leave.js";
import { payrollActions } from "./hr-payroll.js";
import { lifecycleActions } from "./hr-lifecycle.js";
import { recruitmentActions } from "./hr-recruitment.js";
import { fleetActions } from "./fleet.js";
import { fleetStepActions } from "./fleet-steps.js";
import { settingsActions } from "./settings.js";
import { referenceMasterActions } from "./reference-masters.js";
import { purchaseOrderCreate, purchaseRequestCreate } from "./purchases.js";
import { salesActions } from "./sales.js";
import { salesDerivations } from "./sales-derive.js";
import { salesStepActions } from "./sales-steps.js";
import { salesRecurringActions, salesUpdateActions } from "./sales-forms.js";
import { customerReceiptActions } from "./customer-receipts.js";
import { customerStatusActions } from "./customer-status.js";
import { supplierStatusActions } from "./supplier-status.js";
import { inventoryMasterActions, inventoryStatusActions, warehouseCreate } from "./inventory-masters.js";
import { manufacturingActions } from "./manufacturing.js";
import { productionActions } from "./production.js";
import { stockMovementActions } from "./stock-movements.js";
import { stockTransferActions } from "./stock-transfers.js";
import { purchaseStepActions } from "./purchase-steps.js";
import { purchaseMoveActions } from "./purchase-moves.js";
import { purchasePostingActions } from "./purchase-posting.js";
import { purchaseUpdateActions } from "./purchase-forms.js";
import { treasuryActions } from "./treasury.js";
import { reconciliationActions } from "./reconciliation.js";
import { bankAccountActions } from "./bank-accounts.js";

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
    {
      ...textField(
        "contact_name",
        "Contact person",
        `Who is the contact person at this ${noun}?`,
        supplierProfileSchema.shape.contact_name,
      ),
      sends: "profile.contact_name",
    },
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
  // The rest of the business profile the Customers screen collects (Phase S, S6): all optional,
  // so "Skip the rest" goes straight to the summary.
  ...profileFields("customer", customerCurrencies, mode),
];
const customerCreateFields = customerFields("create");
const customerUpdateFields = customerFields("update");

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
    profile: profileInput(values, base ? customerUpdateFields : customerCreateFields, base?.profile, {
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
      ...profileValues(record.profile),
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
  fields: customerCreateFields,
  form: {
    schema: customerMasterInputSchema,
    set: {
      company_id: "The company in use.",
      "profile.bank_accounts.id": "A new id for each account added.",
      "profile.bank_accounts.is_default": "The first account added is the default, as on the screen.",
    },
  },
  problem: (values) => profileProblem(values),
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
  fields: customerUpdateFields,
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

/** The company's active currencies, as Purchases offers them (none without Purchases' read access). */
const supplierCurrencies = async ({ sources, context, company }: ActionContext) => {
  if (!sources.purchases?.options) return [];
  try {
    return (await sources.purchases.options(context, company)).currencies.map((currency) => ({
      label: currency.code,
      value: currency.code,
    }));
  } catch {
    return [];
  }
};

const supplierFields = (mode: "create" | "update"): ActionField[] => [
  ...partyFields("supplier", supplierInputSchema.shape),
  choiceField("status", "Status", "Should the supplier be active or inactive?", statusChoices),
  // The rest of the business profile the Suppliers screen collects (Phase P, P6): all optional,
  // so "Skip the rest" goes straight to the summary.
  ...profileFields("supplier", supplierCurrencies, mode),
];
const supplierCreateFields = supplierFields("create");
const supplierUpdateFields = supplierFields("update");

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
    // Saving replaces the whole profile: unchanged details are carried over from the record just read.
    profile: profileInput(values, base ? supplierUpdateFields : supplierCreateFields, base?.profile, {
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
  fields: supplierCreateFields,
  form: {
    schema: supplierInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing supplier.",
      "profile.bank_accounts.id": "A new id for each account added.",
      "profile.bank_accounts.is_default": "The first account added is the default, as on the screen.",
    },
  },
  problem: (values) => profileProblem(values),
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
  fields: supplierUpdateFields,
  problem: (values) => profileProblem(values),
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
        ...profileValues(record.profile),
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
  {
    ...choiceField("type", "Type", "Is it goods or a service?", async () => [
      { label: "Goods", value: "goods" },
      { label: "Service", value: "service" },
    ]),
    usual: async () => "Goods",
  },
  choiceField(
    "category_id",
    "Category",
    "Which category does it belong to?",
    (action) => productCategories(action),
    true,
    productCategories,
  ),
  {
    ...choiceField("unit", "Unit", "What unit is it sold in?", productUnits, true, allUnits),
    usual: async (action) =>
      (await allUnits(action)).find((unit) => /^(?:each|pcs|piece|unit)s?$/i.test(unit.label))?.label,
  },
  textField("sale_price", "Sale price", "What is its sale price?", productShape.sale_price, {
    hint: "Enter an amount such as 1250 or 1250.50.",
    skipped: "Not given: saved as 0 (set it before selling)",
  }),
  textField("cost", "Cost", "What does it cost you?", productShape.cost, {
    hint: "Enter an amount such as 900 or 900.75.",
    skipped: "Not given: saved as 0",
  }),
  textField(
    "low_stock_level",
    "Low-stock level",
    "At what quantity should it count as low stock?",
    productShape.low_stock_level,
    { hint: "Enter a quantity such as 10.", skipped: "Not given: saved as 0 (no low-stock alert)" },
  ),
  textField("reference", "Reference", "Is there an internal reference for it? Skip if none.", productShape.reference),
  textField("barcode", "Barcode", "What is its barcode? Skip if none.", productShape.barcode),
  textField(
    "sales_description",
    "Sales description",
    "How should it be described on sales documents? Skip to use the name.",
    productShape.sales_description,
  ),
  textField(
    "purchase_description",
    "Purchase description",
    "How should it be described on purchase documents? Skip to use the name.",
    productShape.purchase_description,
  ),
  textField("notes", "Notes", "Any notes? Skip if none.", productShape.notes),
  // Phase I (I1): the rest of the Products screen's form, every question skippable.
  ...productMoreFields,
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
  // D6: a new unit is resolved by the module from its name; the old unit's id would contradict it.
  if (base && changes.unit !== undefined && changes.unit !== base.unit) delete picked.unit_id;
  return productInputSchema.parse({
    ...picked,
    company_id: company,
    ...(base ? {} : { currency, track_inventory: type === "goods" }),
    ...productMoreInput(changes, values),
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
      detail: `${record.name} · ${record.category || "No category"} · ${record.unit} · Sale price ${record.currency} ${money(record.sale_price)} · Cost price ${record.currency} ${money(record.cost)}`,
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
  form: {
    schema: productInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing product.",
      currency: "The company's base currency, which products are priced in.",
      category: "The chosen category's name, filled by the module.",
      unit_id: "Resolved by the module from the chosen unit.",
      track_inventory: "Goods are stock-tracked and services aren't, the screen's default.",
    },
  },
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
  // Packaging rules are changed on the Products screen (they keep documents' quantities meaningful).
  fields: productFields.filter((field) => !["type", "add_packaging", "packaging_rules"].includes(field.key)),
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
        reference: display(record.reference),
        barcode: display(record.barcode),
        sales_description: display(record.sales_description),
        purchase_description: display(record.purchase_description),
        notes: display(record.notes),
        ...productMoreValues(record as unknown as Record<string, unknown>),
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
  ...treasuryActions,
  ...reconciliationActions,
  ...bankAccountActions,
  ...bankingSteps,
  ...salesActions,
  ...salesDerivations,
  // Phase S: the commercial steps on every sales document.
  ...salesStepActions,
  // Phase S (S3): editing drafts, recurring bills and the invoices generated from them.
  ...salesUpdateActions,
  ...salesRecurringActions,
  ...customerReceiptActions,
  // S6: removing a customer deactivates it; it can be reactivated.
  ...customerStatusActions,
  ...supplierStatusActions,
  // Phase I (I1): product categories and units of measure; deactivating inventory masters.
  ...inventoryMasterActions,
  ...inventoryStatusActions,
  // I3: stock transfers between warehouses, through Stock's maker-checker movements.
  ...stockTransferActions,
  // I4: Stock's own movements (STK-): their steps, reversal and opening stock.
  ...stockMovementActions,
  // Phase M (M2): BOMs, production plans (convert to an order) and manufacturing orders (approve).
  ...manufacturingActions,
  // M3: material issues, completions and production charges drafted in Stock from an approved order.
  ...productionActions,
  // Phase P: the approval steps on every purchase document.
  ...purchaseStepActions,
  // P2: RFQs, goods receipts, bills and payments made from approved purchase documents.
  ...purchaseMoveActions,
  // P3: goods receipts into Stock; bills and payments through Finance.
  ...purchasePostingActions,
  // P4: editing a draft or rejected purchase document's details.
  ...purchaseUpdateActions,
  purchaseRequestCreate,
  journalCreate,
  // Phase A (A2): a manual journal submitted, posted or rejected, deleted as a draft, reversed, or its draft changed.
  ...journalStepActions,
  journalUpdate,
  // A3: recurring journal templates: added, activated or inactivated, changed.
  ...recurringJournalActions,
  // Phase A (A4): the chart of accounts, tax changes, currencies and exchange rates.
  ...chartOfAccountsActions,
  ...taxChangeActions,
  ...currencyRateActions,
  // A5: customer offsets, FX revaluations of receivables and payables, their steps and reversals.
  ...subledgerOperationActions,
  // A6: fiscal periods soft-closed, locked and reopened (decision 5b-3).
  ...fiscalPeriodActions,
  purchaseOrderCreate,
  assetCreate,
  assetImprovementCreate,
  // Phase FA (FA2): an asset submitted, approved or rejected, activated, and its details changed.
  ...assetStepActions,
  assetUpdate,
  // FA3: lifecycle events drafted, then submitted, approved or rejected, and posted.
  ...assetEventCreates,
  ...assetEventStepActions,
  // FA4: month-end depreciation prepared, decided, posted and reversed.
  depreciationRunCreate,
  ...depreciationRunStepActions,
  // FA5: asset categories added, changed, deactivated and reactivated.
  assetCategoryCreate,
  assetCategoryUpdate,
  ...assetCategorySteps,
  // Phase BU (BU2): budget versions submitted to a chosen approver, then approved or rejected.
  ...budgetStepActions,
  // BU3: revisions, scenarios and forecasts generated from a version; new budget plans.
  ...budgetVersionActions,
  // BU4: budget transfers and commitment closures raised, approved or rejected.
  ...budgetRequestActions,
  employeeCreate,
  userCreate,
  ...hireActions,
  ...movementActions,
  ...masterActions,
  ...recordActions,
  ...recruitmentActions,
  ...attendanceActions,
  ...shiftActions,
  ...leaveActions,
  ...payrollActions,
  ...lifecycleActions,
  ...settingsActions,
  ...referenceMasterActions,
  ...fleetActions,
  // D21: a warehouse is Inventory's; it keeps its place in the list (requests are matched in this order).
  warehouseCreate,
  ...fleetStepActions,
];
export const actionDefinition = (id: string) => actionDefinitions.find((definition) => definition.id === id);
