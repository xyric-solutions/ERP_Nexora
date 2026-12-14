import { randomUUID } from "node:crypto";
import {
  inventoryDirectoryQuerySchema,
  productCategoryInputSchema,
  productCategoryQuerySchema,
  productInputSchema,
  productLookupQuerySchema,
  productQuerySchema,
  reduceUnitRatio,
  unitInputSchema,
  unitQuerySchema,
  warehouseInputSchema,
  type MeasurementUnit,
  type Product,
  type ProductCategory,
  type Warehouse,
} from "@nexora/contracts";
import { formatAmount, units } from "../aggregates.js";
import type { ActionRequest } from "./engine.js";
import { stockBalances } from "../inventory-questions.js";
import {
  choiceField,
  companyToday,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldValues,
  type ReadBack,
} from "./fields.js";

/**
 * Inventory's masters in the chat (assistant plan, Phase I, I1/I2): product categories and
 * units of measure are added and changed through Inventory's own repositories, which check
 * permission, company access, versions and every catalogue rule. Removing a product,
 * category, unit or warehouse deactivates it: its code and history stay and it can be
 * reactivated later. Nothing is deleted.
 */

const statusChoices = async (): Promise<FieldChoice[]> => [
  { label: "Active", value: "active" },
  { label: "Inactive", value: "inactive" },
];
const statusWord = (status: string) => (status === "active" ? "Active" : "Inactive");
const quantityOf = (value: string | null | undefined, unit: string) => {
  const amount = Number(value ?? 0);
  return `${amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${unit}`;
};

// ——— Product categories ———

const categoryShape = productCategoryInputSchema.shape;
const reasonField = (prompt: string, skipped: string): ActionField => ({
  ...textField("reason", "Reason", prompt, categoryShape.reason),
  required: false,
  skipped,
});
const reasonOf = (values: FieldValues, fallback: string) => valueOf(values, "reason") ?? fallback;

async function findCategories(action: ActionContext, identifier: string): Promise<ProductCategory[]> {
  const categories = action.sources.products?.categories;
  if (!categories) return [];
  const wanted = identifier.trim().toLowerCase();
  const { items } = await categories.list(
    action.context,
    productCategoryQuerySchema.parse({ company_id: action.company, search: identifier.trim(), limit: 20 }),
  );
  const exact = items.filter((item) => item.code.toLowerCase() === wanted || item.name.toLowerCase() === wanted);
  return exact.length ? exact : items;
}

async function loadCategory(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const found = await findCategories(action, identifier);
  if (found.length !== 1) return undefined;
  const record = found[0]!;
  // How many products use it (active and inactive), when products can be read.
  let used: string | undefined;
  try {
    const count = await action.sources.products?.count?.(
      action.context,
      productQuerySchema.parse({ company_id: action.company, category_id: record.id }),
    );
    if (typeof count === "number") used = count === 1 ? "1 product" : `${count.toLocaleString("en-US")} products`;
  } catch {
    used = undefined;
  }
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: {
      name: { value: record.name, display: record.name },
      status: { value: record.status, display: statusWord(record.status) },
    },
    facts: [
      { field: "Category", value: `${record.code} · ${record.name}` },
      { field: "Status", value: statusWord(record.status) },
      ...(used ? [{ field: "Products in it", value: used }] : []),
    ],
  };
}

/** A category by its id: the directory is read in pages (categories are few). */
async function categoryById(action: ActionContext, id: string): Promise<ProductCategory | undefined> {
  let after: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const { items, next_cursor } = await action.sources.products!.categories!.list(
      action.context,
      productCategoryQuerySchema.parse({ company_id: action.company, limit: 100, ...(after ? { after } : {}) }),
    );
    const found = items.find((item) => item.id === id);
    if (found || !next_cursor) return found;
    after = next_cursor;
  }
  return undefined;
}

const categoryReadBack: ActionDefinition["readBack"] = async (action, id) => {
  const record = await categoryById(action, id);
  if (!record) return undefined;
  return {
    name: record.name,
    evidence: {
      source: "product-category",
      record_id: record.id,
      label: record.code,
      detail: `${record.name} · ${statusWord(record.status)}`,
    },
    facts: { name: record.name, status: record.status, state: record.status },
  };
};

const categoryAvailable = (sources: ActionContext["sources"]) => Boolean(sources.products?.categories);

export const categoryCreate: ActionDefinition = {
  id: "product-category.create",
  mode: "create",
  noun: "product category",
  label: "New product category",
  record: "product-category",
  permissions: ["inventory.category.manage"],
  available: categoryAvailable,
  fields: [
    textField("name", "Name", "What is the category called?", categoryShape.name, { required: true }),
    reasonField(
      "Why is it being added? It is kept in the category's history. Skip to say it was added in the chat.",
      "Added in the assistant chat",
    ),
  ],
  form: {
    schema: productCategoryInputSchema,
    set: {
      company_id: "The company in use.",
      status: "Active, as the screen starts it.",
      expected_version: "Only for changes to an existing category.",
    },
  },
  async execute({ sources, context, company }, values, key) {
    return (
      await sources.products!.categories!.save(
        context,
        null,
        productCategoryInputSchema.parse({
          company_id: company,
          name: valueOf(values, "name"),
          reason: reasonOf(values, "Added in the assistant chat"),
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: categoryReadBack,
  expect: (values) => ({ name: valueOf(values, "name") ?? "" }),
  nextStep: "It can now be chosen for products.",
};

export const categoryUpdate: ActionDefinition = {
  id: "product-category.update",
  mode: "update",
  noun: "product category",
  label: "Change product category",
  record: "product-category",
  permissions: ["inventory.category.manage"],
  available: categoryAvailable,
  fields: [
    textField("name", "Name", "What should it be called?", categoryShape.name, { required: true }),
    choiceField("status", "Status", "Should it be active or inactive?", statusChoices),
    reasonField("Why is it being changed? Skip to say it was changed in the chat.", "Changed in the assistant chat"),
  ],
  load: loadCategory,
  missing: (identifier) =>
    `I couldn't find exactly one product category "${identifier.trim()}". Use its code, such as CAT-001, or its exact name.`,
  async execute({ sources, context, company }, values, key, target) {
    const record = target!.record as ProductCategory;
    return (
      await sources.products!.categories!.save(
        context,
        target!.id,
        productCategoryInputSchema.parse({
          company_id: company,
          name: valueOf(values, "name") ?? record.name,
          status: valueOf(values, "status") ?? record.status,
          reason: reasonOf(values, "Changed in the assistant chat"),
          expected_version: target!.version,
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: categoryReadBack,
};

// ——— Units of measure ———

const unitShape = unitInputSchema.shape;
const unitKinds: readonly (readonly [MeasurementUnit["category"], string, string])[] = [
  ["count", "Count (pieces)", "Each"],
  ["mass", "Weight", "kilograms (Kg)"],
  ["length", "Length", "metres"],
  ["area", "Area", "square metres"],
  ["volume", "Volume", "litres"],
  ["time", "Time", "seconds"],
  ["packaging", "Packaging (a box, carton or bag)", ""],
];
const unitKindName = (kind: string) => unitKinds.find(([value]) => value === kind)?.[1] ?? kind;

/** "1000", "0.001", "1/1000" or "12": the unit's size against its kind's reference unit, as a reduced fraction. */
export function unitSize(text: string): { numerator: string; denominator: string } | undefined {
  const cleaned = text.trim().replace(/(?<=\d),(?=\d{3}\b)/g, "");
  const fraction = /^(\d{1,18})\s*\/\s*(\d{1,18})$/.exec(cleaned);
  let numerator: bigint, denominator: bigint;
  if (fraction) [numerator, denominator] = [BigInt(fraction[1]!), BigInt(fraction[2]!)];
  else {
    const decimal = /^(\d{1,18})(?:\.(\d{1,12}))?$/.exec(cleaned);
    if (!decimal) return undefined;
    const places = decimal[2] ?? "";
    [numerator, denominator] = [BigInt(`${decimal[1]}${places}`), 10n ** BigInt(places.length)];
  }
  if (numerator === 0n || denominator === 0n) return undefined;
  const reduced = reduceUnitRatio(numerator, denominator);
  if (reduced.numerator.length > 18 || reduced.denominator.length > 18) return undefined;
  return reduced;
}

const sizeField: ActionField = {
  key: "size",
  label: "Size",
  prompt:
    "How big is one of it, against its kind's base unit (pieces for a count, kilograms, metres, square metres, litres or seconds)? For example 12 for a dozen, 0.001 for a gram or 1/1000.",
  required: true,
  sends: "numerator",
  alsoSends: ["denominator"],
  input: "amount",
  applies: (scope) => (scope.values.category?.value ?? "count") !== "packaging",
  async parse(text) {
    const size = unitSize(text);
    if (!size) return { error: "Enter how many, such as 12, 1000, 0.001 or 1/1000." };
    return {
      value: `${size.numerator}/${size.denominator}`,
      display: size.denominator === "1" ? size.numerator : `${size.numerator}/${size.denominator}`,
    };
  },
};

const precisionChoices = async (): Promise<FieldChoice[]> => [
  { label: "0 (whole units only)", value: "0" },
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "3", value: "3" },
  { label: "4", value: "4" },
];

export const unitCreate: ActionDefinition = {
  id: "unit.create",
  mode: "create",
  noun: "unit of measure",
  label: "New unit of measure",
  record: "unit",
  permissions: ["inventory.item.create"],
  available: (sources) => Boolean(sources.products?.units),
  fields: [
    textField("name", "Name", "What is the unit called (such as Bundle or Pound)?", unitShape.name, { required: true }),
    textField("symbol", "Symbol", "What is its short symbol (such as bdl or lb)?", unitShape.symbol, {
      required: true,
    }),
    choiceField("category", "Measures", "What does it measure?", async () =>
      unitKinds.map(([value, label]) => ({ label, value })),
    ),
    sizeField,
    {
      ...choiceField(
        "precision",
        "Decimal places",
        "How many decimal places can a quantity in it have?",
        precisionChoices,
      ),
      required: false,
      skipped: "4",
    },
  ],
  form: {
    schema: unitInputSchema,
    set: {
      company_id: "The company in use.",
      status: "Active, as the screen starts it.",
      expected_version: "Only for changes to an existing unit.",
    },
  },
  notice:
    "A unit's name, symbol and size can't be changed once it is saved, so documents keep their meaning; only its status can.",
  problem(values) {
    const kind = valueOf(values, "category");
    return kind && kind !== "packaging" && !values.size ? "Tell me how big one unit is." : undefined;
  },
  async execute({ sources, context, company }, values, key) {
    const kind = valueOf(values, "category") as MeasurementUnit["category"];
    const [numerator, denominator] = kind === "packaging" ? ["1", "1"] : valueOf(values, "size")!.split("/");
    return (
      await sources.products!.units!.save(
        context,
        null,
        unitInputSchema.parse({
          company_id: company,
          name: valueOf(values, "name"),
          symbol: valueOf(values, "symbol"),
          category: kind,
          numerator,
          denominator,
          precision: Number(valueOf(values, "precision") ?? 4),
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  async readBack({ sources, context, company }, id) {
    const record = await sources.products!.units!.get(context, company, id);
    return {
      name: record.name,
      evidence: {
        source: "unit",
        record_id: record.id,
        label: record.code,
        detail: `${record.name} (${record.symbol}) · ${unitKindName(record.category)}`,
      },
      facts: { name: record.name, state: record.status },
    };
  },
  expect: (values) => ({ name: valueOf(values, "name") ?? "" }),
};

async function findUnits(action: ActionContext, identifier: string): Promise<MeasurementUnit[]> {
  const wanted = identifier.trim().toLowerCase();
  const { items } = await action.sources.products!.units!.list(
    action.context,
    unitQuerySchema.parse({ company_id: action.company, search: identifier.trim(), limit: 20 }),
  );
  const exact = items.filter((item) =>
    [item.code, item.name, item.symbol].some((entry) => entry.toLowerCase() === wanted),
  );
  return exact.length ? exact : items;
}

// ——— Deactivating and reactivating (products, categories, units, warehouses) ———

interface StatusKind {
  record: string;
  noun: string;
  example: string;
  where: string;
  permissions: readonly string[];
  available(sources: ActionContext["sources"]): boolean;
  load(action: ActionContext, identifier: string): Promise<ActionTarget | undefined>;
  save(
    action: ActionContext,
    target: ActionTarget,
    status: "active" | "inactive",
    key: string,
  ): Promise<{ id: string }>;
  read(action: ActionContext, id: string): Promise<{ id: string; code: string; name: string; status: string }>;
  removed: string;
  restored: string;
}

async function loadProduct(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const { items } = await action.sources.products!.list(
    action.context,
    productQuerySchema.parse({ company_id: action.company, limit: 2 }),
    identifier.trim().toLowerCase(),
  );
  if (items.length !== 1) return undefined;
  const record = await action.sources.products!.get(action.context, action.company, items[0]!.id);
  const tracked = record.type === "goods" && record.track_inventory;
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: {},
    facts: [
      { field: "Product", value: `${record.code} · ${record.name}` },
      { field: "Status", value: statusWord(record.status) },
      ...(tracked
        ? [
            {
              field: "On hand",
              value:
                record.on_hand_quantity === null
                  ? `0 ${record.unit} (no stock posted yet)`
                  : quantityOf(record.on_hand_quantity, record.unit),
            },
          ]
        : []),
    ],
  };
}

/** Every product input key, from the record as read (the save replaces the whole record). */
const productInputKeys = Object.keys(productInputSchema.shape).filter((key) => key !== "expected_version");

async function loadUnit(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const found = await findUnits(action, identifier);
  if (found.length !== 1) return undefined;
  const record = found[0]!;
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: {},
    facts: [
      { field: "Unit", value: `${record.code} · ${record.name} (${record.symbol})` },
      { field: "Measures", value: unitKindName(record.category) },
      { field: "Status", value: statusWord(record.status) },
    ],
  };
}

async function loadWarehouse(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const warehouses = action.sources.warehouses;
  if (!warehouses?.warehouses) return undefined;
  const wanted = identifier.trim().toLowerCase();
  // Called on the repository itself: its methods use `this`.
  const { items } = await warehouses.warehouses(
    action.context,
    inventoryDirectoryQuerySchema.parse({ company_id: action.company, search: identifier.trim(), limit: 20 }),
  );
  const exact = items.filter((item) => item.code.toLowerCase() === wanted || item.name.toLowerCase() === wanted);
  const matches = exact.length ? exact : items;
  if (matches.length !== 1) return undefined;
  const record = matches[0]!;
  const holding = await warehouseHolding(action, record.id);
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    record,
    state: record.status,
    values: warehouseValues(record),
    facts: [
      { field: "Warehouse", value: `${record.code} · ${record.name}` },
      { field: "Status", value: statusWord(record.status) },
      ...(holding ? [{ field: "Stock held there", value: holding }] : []),
    ],
  };
}

/** The current values of a warehouse's form, for changing it. */
export function warehouseValues(record: Warehouse): FieldValues {
  const shown = (value: string | null) => ({ value: value ?? "", display: value?.trim() ? value : "—" });
  return {
    name: shown(record.name),
    location_id: { value: record.location_id ?? "", display: record.location_name ?? "None" },
    address: shown(record.address),
    contact_name: shown(record.contact_name),
    phone: shown(record.phone),
    email: shown(record.email),
    notes: shown(record.notes),
    status: { value: record.status, display: statusWord(record.status) },
  };
}

/** What a warehouse holds now (products and posted value), when Stock can be read. */
export async function warehouseHolding(action: ActionContext, warehouse: string): Promise<string | undefined> {
  try {
    const stock = action.sources.stock;
    if (!stock?.workspace) return undefined;
    const balances = await stockBalances(
      { workspace: stock.workspace.bind(stock) },
      action.context,
      action.company,
      await companyToday(action),
      { warehouse_id: warehouse },
    );
    const held = balances.rows.filter((row) => units(row.quantity) !== 0n);
    if (!held.length) return "Nothing";
    const value = held.reduce((total, row) => total + units(row.value), 0n);
    return `${held.length.toLocaleString("en-US")} product${held.length === 1 ? "" : "s"}, valued at ${formatAmount(value, balances.currency)}`;
  } catch {
    // Without inventory.stock.read the holding is left out; the step needs the warehouse permissions.
    return undefined;
  }
}

const statusKinds: readonly StatusKind[] = [
  {
    record: "product",
    noun: "product",
    example: "PRD-001",
    where: "Inventory › Products",
    permissions: ["inventory.item.create"],
    available: (sources) => Boolean(sources.products),
    load: loadProduct,
    async save(action, target, status, key) {
      const record = target.record as Product;
      const input = Object.fromEntries(
        productInputKeys
          .filter((entry) => entry in record)
          .map((entry) => [entry, (record as Record<string, unknown>)[entry]]),
      );
      return (
        await action.sources.products!.save(
          action.context,
          target.id,
          productInputSchema.parse({ ...input, status, expected_version: target.version }),
          key,
          randomUUID(),
        )
      ).record;
    },
    read: (action, id) => action.sources.products!.get(action.context, action.company, id),
    removed:
      "Removing a product deactivates it: it keeps its code, documents and stock history, and can be reactivated later. While inactive it can't be chosen on new documents, transfers or stock movements; any stock it has stays recorded.",
    restored: "Once reactivated it can be chosen on documents and stock movements again.",
  },
  {
    record: "product-category",
    noun: "product category",
    example: "CAT-001",
    where: "Inventory › Product categories",
    permissions: ["inventory.category.manage"],
    available: categoryAvailable,
    load: loadCategory,
    async save(action, target, status, key) {
      const record = target.record as ProductCategory;
      return (
        await action.sources.products!.categories!.save(
          action.context,
          target.id,
          productCategoryInputSchema.parse({
            company_id: action.company,
            name: record.name,
            status,
            reason: status === "inactive" ? "Deactivated in the assistant chat" : "Reactivated in the assistant chat",
            expected_version: target.version,
          }),
          key,
          randomUUID(),
        )
      ).record;
    },
    async read(action, id) {
      const record = await categoryById(action, id);
      if (!record) throw new Error("The category was not found.");
      return record;
    },
    removed:
      "Removing a category deactivates it: it keeps its code and history, and can be reactivated later. While inactive it can't be chosen for products; products already in it keep it.",
    restored: "Once reactivated it can be chosen for products again.",
  },
  {
    record: "unit",
    noun: "unit of measure",
    example: "UOM-001",
    where: "Inventory › Units of measure",
    permissions: ["inventory.item.create"],
    available: (sources) => Boolean(sources.products?.units),
    load: loadUnit,
    async save(action, target, status, key) {
      const record = target.record as MeasurementUnit;
      return (
        await action.sources.products!.units!.save(
          action.context,
          target.id,
          unitInputSchema.parse({
            company_id: action.company,
            name: record.name,
            symbol: record.symbol,
            category: record.category,
            numerator: record.numerator,
            denominator: record.denominator,
            precision: record.precision,
            status,
            expected_version: target.version,
          }),
          key,
          randomUUID(),
        )
      ).record;
    },
    read: (action, id) => action.sources.products!.units!.get(action.context, action.company, id),
    removed:
      "Removing a unit deactivates it: it keeps its code and history, and can be reactivated later. While inactive it can't be chosen for new products or packaging; products and documents already using it keep it.",
    restored: "Once reactivated it can be chosen for products and packaging again.",
  },
  {
    record: "warehouse",
    noun: "warehouse",
    example: "WH-002",
    where: "Inventory › Warehouses",
    permissions: ["inventory.bin.create", "inventory.bin.read"],
    available: (sources) => Boolean(sources.warehouses?.warehouses),
    load: loadWarehouse,
    async save(action, target, status, key) {
      const record = target.record as Warehouse;
      return (
        await action.sources.warehouses!.saveWarehouse(
          action.context,
          target.id,
          warehouseInputSchema.parse({
            company_id: action.company,
            name: record.name,
            location_id: record.location_id,
            address: record.address,
            contact_name: record.contact_name,
            phone: record.phone,
            email: record.email,
            notes: record.notes,
            status,
            expected_version: target.version,
          }),
          key,
          randomUUID(),
        )
      ).record;
    },
    read: (action, id) => action.sources.warehouses!.getWarehouse(action.context, action.company, id),
    removed:
      "Removing a warehouse deactivates it: it keeps its code and stock history, and can be reactivated later. While inactive it can't be chosen on new transfers or stock movements, so any stock still held there can't be moved out until it is reactivated.",
    restored: "Once reactivated it can be chosen on transfers and stock movements again.",
  },
];

function statusStep(kind: StatusKind, status: "active" | "inactive"): ActionDefinition {
  const removing = status === "inactive";
  const verb = removing ? "deactivate" : "reactivate";
  return {
    id: `${kind.record}.${removing ? "deactivate" : "activate"}`,
    mode: "step",
    record: kind.record,
    noun: kind.noun,
    label: `${removing ? "Deactivate" : "Reactivate"} ${kind.noun}`,
    done: removing ? "Deactivated" : "Reactivated",
    verbs: removing ? ["deactivate", "remove", "delete", "disable"] : ["reactivate", "activate", "enable", "restore"],
    from: [removing ? "active" : "inactive"],
    example: kind.example,
    permissions: kind.permissions,
    fields: [],
    manual: true,
    manualHint: (code) => `To ${verb} it, ask "${verb} ${kind.noun} ${code}".`,
    notice: removing ? kind.removed : kind.restored,
    stateLabel: (state) => (state === "inactive" ? "is inactive" : "is active"),
    available: kind.available,
    load: kind.load,
    missing: (identifier) =>
      `I couldn't find exactly one ${kind.noun} "${identifier.trim()}". Use its code, such as ${kind.example}, or its exact name; you can see them in ${kind.where}.`,
    unnamed: (stepVerb) =>
      `Tell me which ${kind.noun} to ${stepVerb}, by its code (such as ${kind.example}) or its exact name.`,
    execute: (action, _values, key, target) => kind.save(action, target!, status, key),
    async readBack(action, id) {
      const record = await kind.read(action, id);
      return {
        name: record.name,
        evidence: {
          source: kind.record as "product",
          record_id: record.id,
          label: record.code,
          detail: `${record.name} · ${statusWord(record.status)}`,
        },
        facts: { state: record.status, status: record.status },
      };
    },
    expect: () => ({ status }),
  };
}

export const inventoryStatusActions: readonly ActionDefinition[] = statusKinds.flatMap((kind) => [
  statusStep(kind, "inactive"),
  statusStep(kind, "active"),
]);

// ——— New warehouses (D21: registered with Fleet before Phase FL; contacts are personal data, never sent to Gemini) ———

const warehouseShape = warehouseInputSchema.shape;

export const warehouseCreate: ActionDefinition = {
  id: "warehouse.create",
  mode: "create",
  noun: "warehouse",
  label: "New warehouse",
  permissions: ["inventory.bin.create", "inventory.bin.read"],
  private: true,
  available: (sources) => Boolean(sources.warehouses),
  fields: [
    textField("name", "Name", "What is the warehouse called?", warehouseShape.name, { required: true }),
    recordField(
      "location_id",
      "Location",
      "Which location is it at? Skip to set it later.",
      async (action, search) =>
        (
          await action.sources.warehouses!.lookups(
            action.context,
            productLookupQuerySchema.parse({
              company_id: action.company,
              kind: "location",
              surface: "warehouses",
              search,
              limit: 25,
            }),
          )
        ).items.map((location) => ({
          value: location.id,
          code: location.code,
          name: location.name,
          label: `${location.code} · ${location.name}`,
        })),
      { noun: "location", required: false },
    ),
    textField("address", "Address", "What is its address? Skip if you'd rather not.", warehouseShape.address),
    textField("contact_name", "Contact", "Who is the contact person there? Skip if none.", warehouseShape.contact_name),
    textField("phone", "Phone", "What is its phone number? Skip if none.", warehouseShape.phone),
    textField("email", "Email", "What is its email address? Skip if none.", warehouseShape.email, {
      hint: "Enter a valid email address, such as stores@example.com.",
    }),
    textField("notes", "Notes", "Any notes? Skip if none.", warehouseShape.notes),
  ],
  form: {
    schema: warehouseInputSchema,
    set: {
      company_id: "The company in use.",
      status: "Active, as the screen starts it.",
      expected_version: "Only for changes to an existing warehouse.",
    },
  },
  async execute(action, values, key) {
    const optional = (field: string) => (values[field] ? { [field]: values[field]!.value } : {});
    const input = warehouseInputSchema.parse({
      company_id: action.company,
      name: valueOf(values, "name"),
      ...optional("location_id"),
      ...optional("address"),
      ...optional("contact_name"),
      ...optional("phone"),
      ...optional("email"),
      ...optional("notes"),
    });
    return (await action.sources.warehouses!.saveWarehouse(action.context, null, input, key, randomUUID())).record;
  },
  async readBack(action, id): Promise<ReadBack> {
    const warehouse = await action.sources.warehouses!.getWarehouse(action.context, action.company, id);
    return {
      name: warehouse.name,
      evidence: {
        source: "warehouse",
        record_id: warehouse.id,
        label: warehouse.code,
        detail: `${statusWord(warehouse.status)} · ${warehouse.name}${warehouse.location_name ? ` · ${warehouse.location_name}` : ""}`,
      },
      facts: { name: warehouse.name, status: warehouse.status },
    };
  },
  expect: (values) => ({ name: valueOf(values, "name")!, status: "active" }),
  notice: "There is no approval step: the warehouse can receive stock as soon as it is saved.",
};

// ——— Warehouses (I2): every detail the Warehouses screen edits; contacts are personal (never sent to Gemini) ———

export const warehouseUpdate: ActionDefinition = {
  id: "warehouse.update",
  mode: "update",
  noun: "warehouse",
  label: "Change warehouse",
  record: "warehouse",
  permissions: ["inventory.bin.create", "inventory.bin.read"],
  private: true,
  available: (sources) => Boolean(sources.warehouses?.warehouses),
  fields: [
    ...warehouseCreate.fields,
    choiceField("status", "Status", "Should the warehouse be active or inactive?", statusChoices),
  ],
  load: loadWarehouse,
  missing: (identifier) =>
    `I couldn't find exactly one warehouse "${identifier.trim()}". Use its code, such as WH-002, or its exact name; you can see them in Inventory › Warehouses.`,
  async execute(action, values, key, target) {
    const record = target!.record as Warehouse;
    const changed = (field: keyof Warehouse) => (values[field] ? values[field]!.value : record[field]);
    return (
      await action.sources.warehouses!.saveWarehouse(
        action.context,
        target!.id,
        warehouseInputSchema.parse({
          company_id: action.company,
          name: changed("name"),
          // A location cleared (skipped) is sent as none.
          location_id: (changed("location_id") as string | null) || null,
          address: changed("address"),
          contact_name: changed("contact_name"),
          phone: changed("phone"),
          email: changed("email"),
          notes: changed("notes"),
          status: changed("status"),
          expected_version: target!.version,
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: warehouseCreate.readBack,
};

export const inventoryMasterActions: readonly ActionDefinition[] = [
  categoryCreate,
  categoryUpdate,
  unitCreate,
  warehouseUpdate,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const removingWords = String.raw`deactivate|inactivate|disable|remove|delete|archive|retire`;
const restoringWords = String.raw`reactivate|activate|enable|restore|unarchive`;
const quoted = String.raw`["“']?(.+?)["”']?`;
/** The words for each kind, and the code prefix that names it without a noun. */
const kindWords: readonly (readonly [string, string, string])[] = [
  ["product", String.raw`products?|items?`, "PRD"],
  ["product-category", String.raw`(?:product |item |inventory |stock )?categor(?:y|ies)`, "CAT"],
  ["unit", String.raw`units? of measure|measurement units?|uoms?|units?`, "UOM"],
  ["warehouse", String.raw`warehouses?|stores?|godowns?`, "WH"],
];
/** Words after the noun that make it another record ("product price", "unit cost", "warehouse transfer"). */
const notTheRecord =
  /^(?:prices?|costs?|transfers?|movements?|stock|balances?|valuations?|lines?|rules?|codes?|of\b|from\b|for\b|to\b|in\b|on\b)/i;

/**
 * "Deactivate product PRD-012", "remove the Spare Parts category", "delete UOM-027",
 * "reactivate warehouse WH-008", "disable the Box unit". Undefined otherwise.
 */
export function matchInventoryStatusRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  // "Remove item 2" is a line of a document being drafted, not a product.
  if (/\b(?:items?|lines?|products?) \d{1,3}[.!?]?$/i.test(text)) return undefined;
  for (const [verbs, mode] of [
    [removingWords, "deactivate"],
    [restoringWords, "activate"],
  ] as const) {
    for (const [record, nouns, prefix] of kindWords) {
      const definition = inventoryStatusActions.find((entry) => entry.id === `${record}.${mode}`)!;
      const code = new RegExp(
        String.raw`${lead}(?:${verbs}) (?:the )?(?:(?:${nouns}) )?(${prefix}-\d{3,10})[.!?]?$`,
        "i",
      ).exec(text);
      if (code) return { definition, request: { identifier: code[1]!.toUpperCase() } };
      const first = new RegExp(String.raw`${lead}(?:${verbs}) (?:the |our )?(?:${nouns}):? ${quoted}[.!?]?$`, "i").exec(
        text,
      );
      if (first && !notTheRecord.test(first[1]!)) return { definition, request: { identifier: first[1]! } };
      const last = new RegExp(String.raw`${lead}(?:${verbs}) (?:the |our )?(.+?) (?:${nouns})[.!?]?$`, "i").exec(text);
      if (
        last &&
        !/^(?:a|an|this|that|new|my|our|all|every|the)$/i.test(last[1]!) &&
        !/\b(?:of|from|to|in|for|on)\b/i.test(last[1]!)
      )
        return { definition, request: { identifier: last[1]! } };
    }
  }
  return undefined;
}
