import { randomUUID } from "node:crypto";
import {
  bomInputSchema,
  convertProductionPlanInputSchema,
  manufacturingDirectoryQuerySchema,
  manufacturingLookupQuerySchema,
  manufacturingOrderActionSchema,
  manufacturingOrderInputSchema,
  productionPlanInputSchema,
  type Bom,
  type ManufacturingOrder,
  type ProductionPlan,
} from "@nexora/contracts";
import { z } from "zod";
import { quantityText } from "../inventory-questions.js";
import { readDetails } from "./details.js";
import type { ActionRequest } from "./engine.js";
import {
  dateField,
  linesOf,
  readableDate,
  recordField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ActionTarget,
  type FieldChoice,
  type FieldValues,
  type RecordChoice,
} from "./fields.js";

/**
 * Manufacturing forms (assistant plan, Phase M, M2): bills of materials (create; change the
 * output, its default warehouse, template name, notes or one component at a time), production
 * plans (create, change, convert into a manufacturing order) and manufacturing orders (create,
 * change while a draft, approve). Every save is Manufacturing's own repository method with the
 * record's version and a fresh request key; its permissions and rules decide.
 *
 * Approving an order is Manufacturing's one-step "Confirm & Approve": it needs
 * manufacturing.order.approve (Module Admin level), and whoever confirms is recorded as its
 * approver; Manufacturing has no separate maker-checker rule for orders.
 */

type Surface = "boms" | "plans" | "orders";
const has = (action: ActionContext, permission: string) => action.context.actor.permissions.includes(permission);
const repo = (action: ActionContext) => action.sources.manufacturing!;
const positive = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,4})?$/)
  .refine((value) => Number(value) > 0);
const notesSchema = z.string().trim().max(4000);
const productLabel = (record: { product_code: string; product_name: string }) =>
  `${record.product_code} ${record.product_name}`;
const amount = (value: string, unit?: string | null) => `${quantityText(value)}${unit ? ` ${unit}` : ""}`;
const nameOf = (display: string | undefined) => display?.split(" · ").at(-1) ?? "";

// ——— Lookups ———

type LookupKind = "finished_product" | "component" | "warehouse" | "project" | "location";
async function lookup(
  action: ActionContext,
  kind: LookupKind,
  surface: Surface,
  search: string,
): Promise<RecordChoice[]> {
  const { items } = await repo(action).lookups(
    action.context,
    manufacturingLookupQuerySchema.parse({ company_id: action.company, surface, kind, search, limit: 25 }),
  );
  return items.map((item) => ({
    value: item.id,
    code: item.code,
    name: item.name,
    label: `${item.code} · ${item.name}`,
    meta: { unit: item.unit ?? "" },
  }));
}

/** Said for a warehouse left to the bill of materials; the summary names the actual one below it. */
const fromBom = "As set in the bill of materials";
const bomCode = /\bBOM-\d{3,10}\b/i;

const productField = (surface: Surface, prompt: string): ActionField => {
  const base = recordField(
    "product_id",
    "Product",
    prompt,
    (action, search) => lookup(action, "finished_product", surface, search),
    {
      noun: "product marked for manufacture",
    },
  );
  if (surface === "boms") return base;
  return {
    ...base,
    // "using BOM-016": the product that bill of materials makes.
    async parse(text, action, scope) {
      const code = bomCode.exec(text)?.[0];
      if (!code) return base.parse(text, action, scope);
      const bom = await findBom(action, code);
      return bom
        ? base.parse(bom.product_code, action, scope)
        : { error: `I couldn't find a bill of materials "${code.toUpperCase()}".` };
    },
  };
};
const warehouseField = (
  surface: Surface,
  key: string,
  label: string,
  prompt: string,
  skipped: string,
  applies?: ActionField["applies"],
) =>
  recordField(key, label, prompt, (action, search) => lookup(action, "warehouse", surface, search), {
    noun: "active warehouse",
    required: false,
    skipped,
    ...(applies ? { applies } : {}),
  });
const optionalRecord = (kind: "project" | "location", label: string, prompt: string) =>
  recordField(`${kind}_id`, label, prompt, (action, search) => lookup(action, kind, "orders", search), {
    noun: `active ${kind === "location" ? "site location" : "project"}`,
    required: false,
    skipped: "None",
  });

/** A quantity greater than zero (up to four decimals), shown in the product's unit. */
function quantityField(
  key: string,
  label: string,
  prompt: string,
  unitOf: (values: FieldValues) => string | undefined,
): ActionField {
  return {
    key,
    label,
    prompt,
    required: true,
    input: "amount",
    async parse(text, _action, scope) {
      const cleaned = text
        .trim()
        .replace(/(?<=\d),(?=\d{3}\b)/g, "")
        .replace(/\s*(?:units?|pcs|pieces|each)$/i, "");
      if (!positive.safeParse(cleaned).success)
        return { error: "Enter a quantity greater than zero, such as 10 or 2.5 (up to 4 decimal places)." };
      const unit = unitOf(scope.line?.values ?? scope.values);
      return { value: cleaned, display: unit ? `${quantityText(cleaned)} ${unit}` : quantityText(cleaned) };
    },
  };
}
const productUnit = (values: FieldValues) => values.product_id?.meta?.unit || undefined;
const notesField = { ...textField("notes", "Notes", "Any notes? Skip if none.", notesSchema), skipped: "None" };

// ——— Bills of materials ———

/** Units a component can be measured in ("[{id,name}]", its own unit first). */
const unitsOf = (line?: FieldValues): FieldChoice[] => {
  try {
    return (JSON.parse(line?.product_id?.meta?.units ?? "[]") as { id: string; name: string }[]).map((unit) => ({
      label: unit.name,
      value: unit.id,
    }));
  } catch {
    return [];
  }
};
const componentBase = recordField(
  "product_id",
  "Component",
  "Which component does it use? Type its code or name.",
  (action, search) => lookup(action, "component", "boms", search),
  { noun: "active stock product" },
);
const componentField: ActionField = {
  ...componentBase,
  async parse(text, action, scope) {
    const picked = await componentBase.parse(text, action, scope);
    if ("error" in picked || !repo(action).productUnits) return picked;
    try {
      const choices = await repo(action).productUnits(action.context, action.company, picked.value, "boms");
      return {
        ...picked,
        meta: {
          ...picked.meta,
          units: JSON.stringify(choices.items.map((item) => ({ id: item.unit.id, name: item.unit.name }))),
        },
      };
    } catch {
      return picked;
    }
  },
};
const componentUnit: ActionField = {
  key: "unit_id",
  label: "Unit",
  prompt: "Which unit is that quantity in?",
  required: false,
  input: "choice",
  skipped: "The component's own unit",
  applies: (scope) => unitsOf(scope.line?.values).length > 1,
  choices: async (_action, scope) => unitsOf(scope.line?.values),
  async parse(text, _action, scope) {
    const units = unitsOf(scope.line?.values);
    const wanted = text.trim().toLowerCase();
    const match = units.find((unit) => unit.value.toLowerCase() === wanted || unit.label.toLowerCase() === wanted);
    return match
      ? { value: match.value, display: match.label }
      : { error: `Choose one of: ${units.map((unit) => unit.label).join(", ")}.` };
  },
};
const componentLines: ActionField = {
  key: "lines",
  label: "Components",
  prompt: "",
  required: true,
  lines: {
    noun: "component",
    min: 1,
    // Up to 50 components, so the whole request fits one edit form (the BOM screen takes up to 200).
    max: 50,
    fields: [
      componentField,
      quantityField(
        "quantity",
        "Quantity",
        "How much of it goes into the output quantity?",
        (line) => line.product_id?.meta?.unit,
      ),
      componentUnit,
      warehouseField(
        "boms",
        "warehouse_id",
        "Warehouse",
        "Which warehouse is it taken from? Skip to leave it to the order.",
        "Not set",
        // Asked per component only when the BOM has no warehouse of its own.
        (scope) => !scope.values.warehouse_id,
      ),
    ],
    describe: (line) =>
      `${line.product_id?.display ?? "?"} × ${line.quantity?.value ?? "?"} ${line.unit_id?.display ?? line.product_id?.meta?.unit ?? ""}`.trim(),
  },
  async parse() {
    return { error: "" };
  },
};

function componentProblem(values: FieldValues) {
  const finished = valueOf(values, "product_id");
  const components = linesOf(values, "lines").map((line) => line.product_id?.value);
  if (finished && components.includes(finished)) return "A component can't be the finished product itself.";
  if (new Set(components).size !== components.length) return "Use each component once.";
  return undefined;
}

async function existingBom(action: ActionContext, product: string): Promise<Bom | undefined> {
  try {
    return await repo(action).bomByProduct(action.context, action.company, product, "boms");
  } catch {
    return undefined;
  }
}

async function bomReadBack(action: ActionContext, id: string) {
  const bom = await repo(action).getBom(action.context, action.company, id);
  return {
    name: productLabel(bom),
    evidence: {
      source: "bill-of-materials" as const,
      record_id: bom.id,
      label: bom.code,
      detail: `${productLabel(bom)} · ${amount(bom.output_quantity, bom.unit)} from ${bom.lines.length} component${bom.lines.length === 1 ? "" : "s"}: ${bom.lines
        .slice(0, 5)
        .map((line) => `${line.product_code} × ${amount(line.quantity, line.unit)}`)
        .join(", ")}${bom.lines.length > 5 ? "…" : ""}`,
    },
    facts: { output: quantityText(bom.output_quantity), components: String(bom.lines.length) },
  };
}

export const bomCreate: ActionDefinition = {
  id: "bill-of-materials.create",
  mode: "create",
  noun: "bill of materials",
  label: "New bill of materials",
  record: "bill-of-materials",
  permissions: ["manufacturing.bom.create", "manufacturing.bom.read"],
  available: (sources) => Boolean(sources.manufacturing?.saveBom),
  fields: [
    productField("boms", "Which product is it the bill of materials for? Type its code or name."),
    quantityField(
      "output_quantity",
      "Output quantity",
      "How much of the product do these components make? Usually 1.",
      productUnit,
    ),
    warehouseField(
      "boms",
      "warehouse_id",
      "Warehouse",
      "Which warehouse are its components taken from? Skip to set one per component.",
      "Set per component",
    ),
    componentLines,
    {
      ...textField(
        "template_name",
        "Template name",
        "A template name for it? Skip if none.",
        z.string().trim().max(120),
      ),
      skipped: "None",
    },
    notesField,
  ],
  form: {
    schema: bomInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing BOM.",
      output_unit_id: "The product's own unit.",
      "lines.description": "Left empty: the component's own name is shown.",
    },
    later: {
      currency:
        "Phase M: a BOM's currency only prices its estimated charges, which are kept on the BOM screen for now.",
      charges:
        "Phase M: estimated charges (non-stock items and expenses) are kept on the Bills of Materials screen for now.",
    },
  },
  problem: componentProblem,
  async preview(action, values) {
    const product = valueOf(values, "product_id");
    if (!product) return {};
    const bom = await existingBom(action, product);
    return bom
      ? {
          problem: `${productLabel(bom)} already has a bill of materials, ${bom.code}. Ask "change ${bom.code}" to change it.`,
        }
      : {};
  },
  async execute(action, values, key) {
    return (
      await repo(action).saveBom(
        action.context,
        null,
        bomInputSchema.parse({
          company_id: action.company,
          product_id: valueOf(values, "product_id"),
          output_quantity: valueOf(values, "output_quantity"),
          warehouse_id: valueOf(values, "warehouse_id") ?? null,
          template_name: valueOf(values, "template_name") ?? "",
          notes: valueOf(values, "notes") ?? "",
          lines: linesOf(values, "lines").map((line) => ({
            product_id: line.product_id!.value,
            quantity: line.quantity!.value,
            ...(line.unit_id ? { unit_id: line.unit_id.value } : {}),
            ...(line.warehouse_id ? { warehouse_id: line.warehouse_id.value } : {}),
          })),
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: bomReadBack,
  expect: (values) => ({
    output: quantityText(valueOf(values, "output_quantity") ?? ""),
    components: String(linesOf(values, "lines").length),
  }),
  nextStep:
    'Production plans and manufacturing orders for the product now use it. Ask "what are the components of" the product to see it.',
};

/** "PRD-005 3", "3 PRD-005", "PRD-005 to 2.5", "remove PRD-005", "PRD-005 0": one component added, changed or removed. */
const componentChange: ActionField = {
  key: "component",
  label: "Component",
  prompt:
    'Which component changes, and its new quantity? For example "PRD-005 3" (added or changed) or "remove PRD-005".',
  required: false,
  async parse(text, action) {
    const cleaned = text.trim().replace(/\s+/g, " ").replace(/[.!]$/, "");
    const removing = /^(?:remove|delete|drop|take out)\s+(.+)$/i.exec(cleaned);
    const trailing = /^(.+?)\s+(?:to |=|x |× )?(\d[\d,]*(?:\.\d{1,4})?)(?:\s*(?:units?|each|pcs))?$/i.exec(cleaned);
    const leading = /^(\d[\d,]*(?:\.\d{1,4})?)\s*(?:units?\s+|each\s+|pcs\s+|x\s+|×\s+)?(?:of\s+)?(.+)$/i.exec(cleaned);
    const [who, quantity] = removing
      ? [removing[1]!, "0"]
      : trailing
        ? [trailing[1]!, trailing[2]!.replace(/,/g, "")]
        : leading
          ? [leading[2]!, leading[1]!.replace(/,/g, "")]
          : [undefined, undefined];
    if (!who || quantity === undefined || !/^\d{1,12}(\.\d{1,4})?$/.test(quantity))
      return { error: 'Name the component and its new quantity, such as "PRD-005 3", or say "remove PRD-005".' };
    const picked = await componentBase.parse(who, action, { values: {} });
    if ("error" in picked) return picked;
    const removed = Number(quantity) === 0;
    return {
      value: JSON.stringify({ product_id: picked.value, quantity }),
      display: `${picked.display}: ${removed ? "removed" : quantityText(quantity)}`,
      meta: { code: picked.display.split(" · ")[0]! },
    };
  },
};
const changeOf = (values: FieldValues) =>
  values.component ? (JSON.parse(values.component.value) as { product_id: string; quantity: string }) : undefined;

async function warehouseName(action: ActionContext, id: string | null | undefined) {
  if (!id) return undefined;
  const found = (await lookup(action, "warehouse", "boms", "")).find((item) => item.value === id);
  return found?.label;
}

async function findBom(action: ActionContext, identifier: string): Promise<Bom | undefined> {
  const wanted = identifier.trim().replace(/^(?:the )?(?:bom|bill of materials) (?:for |of )?/i, "");
  const code = /\bBOM-\d{3,10}\b/i.exec(wanted)?.[0];
  if (code) {
    const { items } = await repo(action).boms(
      action.context,
      manufacturingDirectoryQuerySchema.parse({ company_id: action.company, search: code, limit: 10 }),
    );
    return items.find((item) => item.code.toUpperCase() === code.toUpperCase());
  }
  const products = await lookup(action, "finished_product", "boms", wanted.replace(/^(?:the )?(?:product )?/i, ""));
  const lower = wanted.toLowerCase();
  const product =
    products.find((item) => item.code.toLowerCase() === lower || item.name.toLowerCase() === lower) ??
    (products.length === 1 ? products[0] : undefined);
  return product ? existingBom(action, product.value) : undefined;
}

async function loadBom(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const bom = await findBom(action, identifier);
  if (!bom) return undefined;
  const warehouse = await warehouseName(action, bom.warehouse_id);
  return {
    id: bom.id,
    code: bom.code,
    name: productLabel(bom),
    version: bom.version,
    record: bom,
    values: {
      output_quantity: { value: bom.output_quantity, display: amount(bom.output_quantity, bom.unit) },
      warehouse_id: bom.warehouse_id ? { value: bom.warehouse_id, display: warehouse ?? bom.warehouse_id } : null,
      template_name: bom.template_name ? { value: bom.template_name, display: bom.template_name } : null,
      notes: bom.notes ? { value: bom.notes, display: bom.notes } : null,
      component: {
        value: "",
        display: bom.lines.map((line) => `${line.product_code} × ${amount(line.quantity, line.unit)}`).join("; "),
      },
    },
  };
}

export const bomUpdate: ActionDefinition = {
  id: "bill-of-materials.update",
  mode: "update",
  noun: "bill of materials",
  label: "Change bill of materials",
  record: "bill-of-materials",
  permissions: ["manufacturing.bom.update", "manufacturing.bom.read"],
  available: (sources) => Boolean(sources.manufacturing?.saveBom),
  fields: [
    quantityField(
      "output_quantity",
      "Output quantity",
      "How much of the product do its components make?",
      () => undefined,
    ),
    componentChange,
    warehouseField(
      "boms",
      "warehouse_id",
      "Warehouse",
      "Which warehouse are its components taken from?",
      "Set per component",
    ),
    {
      ...textField("template_name", "Template name", "What template name should it have?", z.string().trim().max(120)),
      skipped: "None",
    },
    notesField,
  ],
  load: loadBom,
  missing: (identifier) =>
    `I couldn't find a bill of materials for "${identifier.trim()}". Name it by its code, such as BOM-001, or by its product's code; ask "list BOMs" to see them.`,
  problem(values, target) {
    const change = changeOf(values);
    const bom = target?.record as Bom | undefined;
    if (!change || !bom) return undefined;
    if (change.product_id === bom.product_id) return "A component can't be the finished product itself.";
    const present = bom.lines.some((line) => line.product_id === change.product_id);
    if (Number(change.quantity) === 0) {
      if (!present) return `${values.component!.meta?.code ?? "That product"} isn't a component of ${bom.code}.`;
      if (bom.lines.length === 1)
        return `${bom.code} needs at least one component; add another before removing this one.`;
    }
    return undefined;
  },
  async execute(action, values, key, target) {
    const bom = target!.record as Bom;
    const change = changeOf(values);
    const changed = (field: string) => field in values;
    const lines = bom.lines.flatMap((line) => {
      const snapshot = line.unit_snapshot;
      const quantity =
        change?.product_id === line.product_id ? change.quantity : (snapshot?.entered_quantity ?? line.quantity);
      if (Number(quantity) === 0) return [];
      return [
        {
          product_id: line.product_id,
          quantity,
          // A component keeps the unit it was entered in.
          ...(snapshot ? { unit_id: snapshot.unit_id } : {}),
          warehouse_id: line.warehouse_id ?? null,
          ...(line.description ? { description: line.description } : {}),
        },
      ];
    });
    if (change && Number(change.quantity) > 0 && !bom.lines.some((line) => line.product_id === change.product_id))
      lines.push({ product_id: change.product_id, quantity: change.quantity, warehouse_id: null });
    return (
      await repo(action).saveBom(
        action.context,
        bom.id,
        bomInputSchema.parse({
          company_id: action.company,
          product_id: bom.product_id,
          output_quantity: changed("output_quantity")
            ? valueOf(values, "output_quantity")
            : (bom.output_snapshot?.entered_quantity ?? bom.output_quantity),
          ...(bom.output_snapshot ? { output_unit_id: bom.output_snapshot.unit_id } : {}),
          warehouse_id: changed("warehouse_id")
            ? (valueOf(values, "warehouse_id") ?? null)
            : (bom.warehouse_id ?? null),
          template_name: changed("template_name")
            ? (valueOf(values, "template_name") ?? "")
            : (bom.template_name ?? ""),
          notes: changed("notes") ? (valueOf(values, "notes") ?? "") : bom.notes,
          ...(bom.currency ? { currency: bom.currency } : {}),
          ...(bom.charges
            ? {
                charges: bom.charges.map((charge) => ({
                  kind: charge.kind,
                  product_id: charge.product_id ?? null,
                  expense_account_id: charge.expense_account_id ?? null,
                  description: charge.description,
                  quantity: charge.quantity,
                  rate: charge.rate,
                })),
              }
            : {}),
          lines,
          expected_version: bom.version,
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: bomReadBack,
  expect(values, target) {
    const bom = target!.record as Bom;
    const change = changeOf(values);
    const added = change && !bom.lines.some((line) => line.product_id === change.product_id) ? 1 : 0;
    const removed = change && Number(change.quantity) === 0 ? 1 : 0;
    return {
      components: String(bom.lines.length + added - removed),
      ...("output_quantity" in values ? { output: quantityText(valueOf(values, "output_quantity") ?? "") } : {}),
    };
  },
  notice:
    "Production plans and manufacturing orders made from now on use the changed BOM; orders already made keep the recipe they were made with.",
};

// ——— Production plans ———

/** Plans and orders need the product's BOM: said at the summary, before anything is saved. */
async function needsBom(action: ActionContext, values: FieldValues) {
  const product = valueOf(values, "product_id");
  if (!product) return {};
  const bom = await existingBom(action, product);
  if (!bom)
    return {
      problem: `${nameOf(values.product_id?.display)} has no bill of materials yet, so Manufacturing can't work out its materials. Create one first: ask "create a BOM for ${values.product_id!.display.split(" · ")[0]}".`,
    };
  const named = await Promise.all(
    [...new Set([bom.warehouse_id, ...bom.lines.map((line) => line.warehouse_id)].filter(Boolean))].map((id) =>
      warehouseName(action, id),
    ),
  );
  const warehouses = named.filter(Boolean).join(", ");
  return {
    rows: [
      // The actual warehouse, when the bill of materials decides it.
      ...(values.warehouse_id
        ? []
        : [
            {
              field: "Materials come from",
              value: warehouses || "No warehouse is set on the bill of materials: choose one with Edit",
            },
          ]),
      {
        field: "Bill of materials",
        value: `${bom.code}: ${bom.lines
          .slice(0, 5)
          .map((line) => `${line.product_code} × ${amount(line.quantity, line.unit)}`)
          .join(", ")}${bom.lines.length > 5 ? "…" : ""} per ${amount(bom.output_quantity, bom.unit)}`,
      },
    ],
  };
}

async function planReadBack(action: ActionContext, id: string) {
  const plan = await repo(action).getPlan(action.context, action.company, id);
  return {
    name: productLabel(plan),
    evidence: {
      source: "production-plan" as const,
      record_id: plan.id,
      label: plan.code,
      detail: `${productLabel(plan)} · ${amount(plan.planned_quantity, plan.unit)} planned · ${plan.state === "converted" ? `converted to ${plan.manufacturing_order_code}` : "draft"}`,
    },
    facts: { state: plan.state, quantity: quantityText(plan.planned_quantity) },
    ...(plan.manufacturing_order_code
      ? {
          note: `It made ${plan.manufacturing_order_code}, a draft manufacturing order for ${amount(plan.planned_quantity, plan.unit)}. Ask "approve ${plan.manufacturing_order_code}" to confirm it.`,
        }
      : {}),
  };
}

export const planCreate: ActionDefinition = {
  id: "production-plan.create",
  mode: "create",
  noun: "production plan",
  label: "New production plan",
  record: "production-plan",
  permissions: ["manufacturing.plan.create", "manufacturing.plan.read"],
  available: (sources) => Boolean(sources.manufacturing?.savePlan),
  fields: [
    productField("plans", "Which product is planned? Type its code or name."),
    quantityField("planned_quantity", "Planned quantity", "How much of it is planned?", productUnit),
    warehouseField(
      "plans",
      "warehouse_id",
      "Materials warehouse",
      "Which warehouse are the materials taken from? Skip to use the BOM's.",
      fromBom,
    ),
    notesField,
  ],
  form: {
    schema: productionPlanInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing plan.",
      bom_version: "The product's current BOM, read when it is saved.",
    },
  },
  preview: needsBom,
  async execute(action, values, key) {
    return (
      await repo(action).savePlan(
        action.context,
        null,
        productionPlanInputSchema.parse({
          company_id: action.company,
          product_id: valueOf(values, "product_id"),
          planned_quantity: valueOf(values, "planned_quantity"),
          ...(valueOf(values, "warehouse_id") ? { warehouse_id: valueOf(values, "warehouse_id") } : {}),
          notes: valueOf(values, "notes") ?? "",
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: planReadBack,
  expect: (values) => ({ state: "draft", quantity: quantityText(valueOf(values, "planned_quantity") ?? "") }),
  nextStep: "It is a draft plan; converting it makes a draft manufacturing order for the same quantity.",
};

async function findPlan(action: ActionContext, identifier: string): Promise<ProductionPlan | undefined> {
  const code = /\bPP-\d{3,10}\b/i.exec(identifier)?.[0];
  if (!code) return undefined;
  const { items } = await repo(action).plans(
    action.context,
    manufacturingDirectoryQuerySchema.parse({ company_id: action.company, search: code, limit: 10 }),
  );
  const found = items.find((item) => item.code.toUpperCase() === code.toUpperCase());
  return found && repo(action).getPlan(action.context, action.company, found.id);
}

async function loadPlan(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const plan = await findPlan(action, identifier);
  if (!plan) return undefined;
  const warehouse = await warehouseName(action, plan.recipe?.warehouse_id);
  return {
    id: plan.id,
    code: plan.code,
    name: productLabel(plan),
    version: plan.version,
    record: plan,
    state: plan.state,
    values: {
      planned_quantity: { value: plan.planned_quantity, display: amount(plan.planned_quantity, plan.unit) },
      warehouse_id: plan.recipe?.warehouse_id
        ? { value: plan.recipe.warehouse_id, display: warehouse ?? plan.recipe.warehouse_id }
        : null,
      notes: plan.notes ? { value: plan.notes, display: plan.notes } : null,
    },
    facts: [
      { field: "Plan", value: plan.code },
      { field: "Product", value: productLabel(plan) },
      { field: "Planned", value: amount(plan.planned_quantity, plan.unit) },
      ...(plan.recipe ? [{ field: "Bill of materials", value: plan.recipe.bom_code }] : []),
    ],
  };
}

const planMissing = (identifier: string) =>
  `I couldn't find a production plan "${identifier.trim()}". Name it by its code, such as PP-001; ask "open production plans" to see them.`;
const convertedRefusal = (plan: ProductionPlan) =>
  `${plan.code} is already converted to ${plan.manufacturing_order_code ?? "a manufacturing order"}, so it can't be changed or converted again.`;

export const planUpdate: ActionDefinition = {
  id: "production-plan.update",
  mode: "update",
  noun: "production plan",
  label: "Change production plan",
  record: "production-plan",
  permissions: ["manufacturing.plan.create", "manufacturing.plan.read"],
  available: (sources) => Boolean(sources.manufacturing?.savePlan),
  fields: [
    quantityField("planned_quantity", "Planned quantity", "How much of it is planned?", () => undefined),
    warehouseField(
      "plans",
      "warehouse_id",
      "Materials warehouse",
      "Which warehouse are the materials taken from?",
      fromBom,
    ),
    notesField,
  ],
  load: loadPlan,
  missing: planMissing,
  async ready(_action, target) {
    const plan = target.record as ProductionPlan;
    return plan.state === "draft" ? undefined : convertedRefusal(plan);
  },
  async execute(action, values, key, target) {
    const plan = target!.record as ProductionPlan;
    const warehouse = "warehouse_id" in values ? valueOf(values, "warehouse_id") : plan.recipe?.warehouse_id;
    return (
      await repo(action).savePlan(
        action.context,
        plan.id,
        productionPlanInputSchema.parse({
          company_id: action.company,
          product_id: plan.product_id,
          planned_quantity: valueOf(values, "planned_quantity") ?? plan.planned_quantity,
          ...(warehouse ? { warehouse_id: warehouse } : {}),
          notes: "notes" in values ? (valueOf(values, "notes") ?? "") : plan.notes,
          expected_version: plan.version,
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: planReadBack,
  expect: (values, target) => ({
    state: "draft",
    quantity: quantityText(valueOf(values, "planned_quantity") ?? (target!.record as ProductionPlan).planned_quantity),
  }),
};

export const planConvert: ActionDefinition = {
  id: "production-plan.convert",
  mode: "step",
  record: "production-plan",
  noun: "production plan",
  label: "Convert production plan to a manufacturing order",
  done: "Converted",
  verbs: ["convert"],
  from: ["draft"],
  example: "PP-001",
  permissions: ["manufacturing.plan.convert", "manufacturing.order.create", "manufacturing.plan.read"],
  available: (sources) => Boolean(sources.manufacturing?.convertPlan),
  fields: [
    {
      ...dateField("order_date", "Order date", "What date should the manufacturing order have?", { required: false }),
      skipped: "Today",
    },
  ],
  notice:
    "Converting makes a draft manufacturing order for the plan's product and quantity, with the plan's materials, and marks the plan converted; the plan can't be changed after that. The order still needs approving before materials are issued.",
  load: loadPlan,
  missing: planMissing,
  stateLabel: (state) => (state === "converted" ? "is already converted to a manufacturing order" : "is a draft plan"),
  async execute(action, values, key, target) {
    const plan = target!.record as ProductionPlan;
    await repo(action).convertPlan(
      action.context,
      plan.id,
      convertProductionPlanInputSchema.parse({
        company_id: action.company,
        expected_version: plan.version,
        ...(valueOf(values, "order_date") ? { order_date: valueOf(values, "order_date") } : {}),
      }),
      key,
      randomUUID(),
    );
    return { id: plan.id };
  },
  readBack: planReadBack,
  expect: () => ({ state: "converted" }),
};

// ——— Manufacturing orders ———

const stateWords: Record<string, string> = {
  draft: "a draft",
  submitted: "submitted (made before one-step approval)",
  returned: "returned for changes",
  approved: "approved",
};

async function orderReadBack(action: ActionContext, id: string) {
  const order = await repo(action).getOrder(action.context, action.company, id);
  return {
    name: productLabel(order),
    evidence: {
      source: "manufacturing-order" as const,
      record_id: order.id,
      label: order.code,
      detail: `${productLabel(order)} · ${amount(order.quantity, order.unit)} · ${readableDate(order.order_date)} · ${stateWords[order.state] ?? order.state}${order.approved_by_name ? ` by ${order.approved_by_name}` : ""}`,
    },
    facts: { state: order.state, quantity: quantityText(order.quantity) },
  };
}

export const orderCreate: ActionDefinition = {
  id: "manufacturing-order.create",
  mode: "create",
  noun: "manufacturing order",
  label: "New manufacturing order",
  record: "manufacturing-order",
  permissions: ["manufacturing.order.create", "manufacturing.order.read"],
  available: (sources) => Boolean(sources.manufacturing?.saveOrder),
  fields: [
    productField("orders", "Which product is made? Type its code or name."),
    quantityField("quantity", "Quantity", "How much of it should be made?", productUnit),
    dateField("order_date", "Order date", "What is the order date?"),
    warehouseField(
      "orders",
      "warehouse_id",
      "Materials warehouse",
      "Which warehouse are the materials taken from? Skip to use the BOM's.",
      fromBom,
    ),
    optionalRecord("project", "Project", "Which project is it for? Skip if none."),
    optionalRecord("location", "Site location", "Which site location? Skip if none."),
    notesField,
  ],
  form: {
    schema: manufacturingOrderInputSchema,
    set: {
      company_id: "The company in use.",
      expected_version: "Only for changes to an existing order.",
      bom_version: "The product's current BOM, read when it is saved.",
      lines: "The BOM's materials scaled to the order quantity (the screen's default).",
    },
  },
  preview: needsBom,
  async execute(action, values, key) {
    return (
      await repo(action).saveOrder(
        action.context,
        null,
        manufacturingOrderInputSchema.parse({
          company_id: action.company,
          product_id: valueOf(values, "product_id"),
          quantity: valueOf(values, "quantity"),
          order_date: valueOf(values, "order_date"),
          ...(valueOf(values, "warehouse_id") ? { warehouse_id: valueOf(values, "warehouse_id") } : {}),
          project_id: valueOf(values, "project_id") ?? null,
          location_id: valueOf(values, "location_id") ?? null,
          notes: valueOf(values, "notes") ?? "",
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: orderReadBack,
  expect: (values) => ({ state: "draft", quantity: quantityText(valueOf(values, "quantity") ?? "") }),
  nextStep: "It is a draft. Approving it (manufacturing.order.approve) lets materials be issued for it through Stock.",
};

async function findOrder(action: ActionContext, identifier: string): Promise<ManufacturingOrder | undefined> {
  const code = /\bMO-\d{3,10}\b/i.exec(identifier)?.[0];
  if (!code) return undefined;
  const { items } = await repo(action).orders(
    action.context,
    manufacturingDirectoryQuerySchema.parse({ company_id: action.company, search: code, limit: 10 }),
  );
  const found = items.find((item) => item.code.toUpperCase() === code.toUpperCase());
  return found && repo(action).getOrder(action.context, action.company, found.id);
}

export async function loadOrder(action: ActionContext, identifier: string): Promise<ActionTarget | undefined> {
  const order = await findOrder(action, identifier);
  if (!order) return undefined;
  const choice = (id: string | null, name: string | null) => (id ? { value: id, display: name ?? id } : null);
  return {
    id: order.id,
    code: order.code,
    name: productLabel(order),
    version: order.version,
    record: order,
    state: order.state,
    values: {
      quantity: { value: order.quantity, display: amount(order.quantity, order.unit) },
      order_date: { value: order.order_date, display: readableDate(order.order_date) },
      project_id: choice(order.project_id, order.project_name),
      location_id: choice(order.location_id, order.location_name),
      notes: order.notes ? { value: order.notes, display: order.notes } : null,
    },
    facts: [
      { field: "Order", value: order.code },
      { field: "Product", value: productLabel(order) },
      { field: "Quantity", value: amount(order.quantity, order.unit) },
      { field: "Order date", value: readableDate(order.order_date) },
      ...(order.plan_code ? [{ field: "From plan", value: order.plan_code }] : []),
      ...(order.recipe
        ? [
            {
              field: "Materials",
              value: order.recipe.lines
                .slice(0, 5)
                .map((line) => `${line.product_code} × ${amount(line.quantity, line.unit)}`)
                .join(", "),
            },
          ]
        : []),
    ],
  };
}

export const orderMissing = (identifier: string) =>
  `I couldn't find a manufacturing order "${identifier.trim()}". Name it by its code, such as MO-001; ask "open manufacturing orders" to see them.`;

export const orderUpdate: ActionDefinition = {
  id: "manufacturing-order.update",
  mode: "update",
  noun: "manufacturing order",
  label: "Change manufacturing order",
  record: "manufacturing-order",
  permissions: ["manufacturing.order.create", "manufacturing.order.read"],
  available: (sources) => Boolean(sources.manufacturing?.saveOrder),
  fields: [
    quantityField("quantity", "Quantity", "How much of it should be made?", () => undefined),
    dateField("order_date", "Order date", "What is the order date?"),
    optionalRecord("project", "Project", "Which project is it for?"),
    optionalRecord("location", "Site location", "Which site location?"),
    notesField,
  ],
  load: loadOrder,
  missing: orderMissing,
  async ready(_action, target) {
    const order = target.record as ManufacturingOrder;
    return ["draft", "returned"].includes(order.state)
      ? undefined
      : `${order.code} is ${stateWords[order.state] ?? order.state}, so it can't be changed: only a draft manufacturing order can.`;
  },
  async execute(action, values, key, target) {
    const order = target!.record as ManufacturingOrder;
    const kept = (field: "project_id" | "location_id") =>
      field in values ? (valueOf(values, field) ?? null) : order[field];
    return (
      await repo(action).saveOrder(
        action.context,
        order.id,
        manufacturingOrderInputSchema.parse({
          company_id: action.company,
          product_id: order.product_id,
          quantity: valueOf(values, "quantity") ?? order.quantity,
          order_date: valueOf(values, "order_date") ?? order.order_date,
          ...(order.recipe?.warehouse_id ? { warehouse_id: order.recipe.warehouse_id } : {}),
          project_id: kept("project_id"),
          location_id: kept("location_id"),
          notes: "notes" in values ? (valueOf(values, "notes") ?? "") : order.notes,
          expected_version: order.version,
        }),
        key,
        randomUUID(),
      )
    ).record;
  },
  readBack: orderReadBack,
  expect: (values, target) => ({
    state: (target!.record as ManufacturingOrder).state,
    quantity: quantityText(valueOf(values, "quantity") ?? (target!.record as ManufacturingOrder).quantity),
  }),
  notice:
    "A changed quantity rescales the materials from the BOM; material quantities adjusted by hand on the screen are kept only while the quantity stays the same.",
};

export const orderApprove: ActionDefinition = {
  id: "manufacturing-order.approve",
  mode: "step",
  record: "manufacturing-order",
  noun: "manufacturing order",
  label: "Approve manufacturing order",
  done: "Approved",
  verbs: ["approve", "confirm"],
  from: ["draft", "submitted", "returned"],
  example: "MO-001",
  permissions: ["manufacturing.order.approve", "manufacturing.order.read"],
  available: (sources) => Boolean(sources.manufacturing?.action),
  fields: [],
  notice:
    "Approving is Manufacturing's one-step Confirm & Approve: you are recorded as its approver, and it needs manufacturing.order.approve (Module Admin level). It can't be changed afterwards; materials are then issued for it through Stock.",
  offer: (_facts, action) => has(action, "manufacturing.order.approve"),
  load: loadOrder,
  missing: orderMissing,
  stateLabel: (state) => `is ${stateWords[state] ?? state}`,
  async execute(action, _values, key, target) {
    const order = target!.record as ManufacturingOrder;
    await repo(action).action(
      action.context,
      order.id,
      manufacturingOrderActionSchema.parse({
        company_id: action.company,
        expected_version: order.version,
        action: "approve",
      }),
      key,
      randomUUID(),
    );
    return { id: order.id };
  },
  readBack: orderReadBack,
  expect: () => ({ state: "approved" }),
};

export const manufacturingActions: readonly ActionDefinition[] = [
  bomCreate,
  bomUpdate,
  planCreate,
  planUpdate,
  planConvert,
  orderCreate,
  orderUpdate,
  orderApprove,
];

// ——— What people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const creating = String.raw`(?:create|add|make|set up|define|new|draft|prepare|raise|open|start|enter|record)`;
const changing = String.raw`(?:edit|change|update|modify|correct|fix|amend)`;
const amountWords = String.raw`(\d[\d,]*(?:\.\d{1,4})?) (?:units? |each |pcs |pieces )?(?:of )?`;
const end = String.raw`[.!?]?$`;
const bomNoun = String.raw`(?:bom|bill of materials|recipe)`;
const planNoun = String.raw`production plan`;
const orderNoun = String.raw`(?:manufacturing|production|work) order`;

const patterns: readonly (readonly [
  RegExp,
  (match: RegExpExecArray) => { definition: ActionDefinition; request: ActionRequest },
])[] = [
  // "Create a BOM for PRD-023", "new bill of materials".
  [
    new RegExp(
      String.raw`${lead}${creating} (?:a |an |the )?(?:new )?${bomNoun}(?: (?:for|of) (?:the )?(.+?))?${end}`,
      "i",
    ),
    (match) => ({ definition: bomCreate, request: match[1] ? { fields: { product_id: match[1] } } : {} }),
  ],
  // "Change BOM-001", "edit the BOM for PRD-023".
  [
    new RegExp(
      String.raw`${lead}${changing} (?:the )?(?:${bomNoun} (?:for |of )?(?:the )?)?(BOM-\d{3,10}|.+?)${end}`,
      "i",
    ),
    (match) => ({ definition: bomUpdate, request: { identifier: match[1]! } }),
  ],
  // "Create a production plan for 20 PRD-023".
  [
    new RegExp(
      String.raw`${lead}${creating} (?:a |an |the )?(?:new )?${planNoun}(?: (?:for|to make|to produce) (?:${amountWords})?(?:the )?(.+?))?${end}`,
      "i",
    ),
    (match) => ({
      definition: planCreate,
      request: match[2]
        ? { fields: { product_id: match[2], ...(match[1] ? { planned_quantity: match[1].replace(/,/g, "") } : {}) } }
        : {},
    }),
  ],
  // "Convert PP-001 to a manufacturing order", "create a manufacturing order from PP-001".
  [
    new RegExp(
      String.raw`${lead}(?:(?:convert|turn) (?:the )?(?:${planNoun} )?(PP-\d{3,10})(?: (?:in)?to (?:a |an )?(?:${orderNoun}|order))?|${creating} (?:a |an )?${orderNoun} (?:from|for) (?:the )?(?:${planNoun} )?(PP-\d{3,10}))${end}`,
      "i",
    ),
    (match) => ({ definition: planConvert, request: { identifier: (match[1] ?? match[2])!.toUpperCase() } }),
  ],
  [
    new RegExp(String.raw`${lead}${changing} (?:the )?(?:${planNoun} )?(PP-\d{3,10})${end}`, "i"),
    (match) => ({ definition: planUpdate, request: { identifier: match[1]!.toUpperCase() } }),
  ],
  // "Create a manufacturing order for 10 PRD-023".
  [
    new RegExp(
      String.raw`${lead}${creating} (?:a |an |the )?(?:new )?${orderNoun}(?: (?:for|to make|to produce) (?:${amountWords})?(?:the )?(.+?))?${end}`,
      "i",
    ),
    (match) => {
      if (!match[2]) return { definition: orderCreate, request: {} };
      // "for Compact Driver Module quantity 10", "for PRD-293 with quantity 10" (test report 2026-12-10, issue 10):
      // the quantity is its own field, never part of the product searched for.
      const stated =
        /(?:\s*[,;]\s*|\s+(?:with|and|of)\s+(?:a\s+)?|\s+)(?:quantity|qty)(?:\s+(?:of|is)\b|\s*[:=])?\s+([\d,]+(?:\.\d+)?)(?:\s+(?:units?|pcs|pieces|each|nos?))?\s*$/i.exec(
          match[2],
        );
      const product = stated ? match[2].slice(0, stated.index).trim() : match[2];
      const amount = stated?.[1] ?? match[1];
      return {
        definition: orderCreate,
        request: { fields: { product_id: product, ...(amount ? { quantity: amount.replace(/,/g, "") } : {}) } },
      };
    },
  ],
  [
    new RegExp(String.raw`${lead}${changing} (?:the )?(?:${orderNoun} )?(MO-\d{3,10})${end}`, "i"),
    (match) => ({ definition: orderUpdate, request: { identifier: match[1]!.toUpperCase() } }),
  ],
  // "Approve MO-003", "confirm and approve manufacturing order MO-003".
  [
    new RegExp(
      String.raw`${lead}(?:approve|confirm)(?: (?:and|&) approve)? (?:the )?(?:${orderNoun} )?(MO-\d{3,10})${end}`,
      "i",
    ),
    (match) => ({ definition: orderApprove, request: { identifier: match[1]!.toUpperCase() } }),
  ],
];

/**
 * Manufacturing requests: "create a BOM for PRD-023", "change BOM-001", "create a production plan
 * for 20 PRD-023", "edit PP-001", "convert PP-001", "create a manufacturing order for 10 PRD-023",
 * "edit MO-003", "approve MO-003". Undefined for anything else.
 */
export function matchManufacturingRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  // "Create a manufacturing order using BOM-016 for 10 units from warehouse WH-002".
  const using = new RegExp(
    String.raw`${lead}${creating} (?:a |an |the )?(?:new )?${orderNoun}\b(.*?),? (?:using|with|from|for|based on|of) (?:the )?(?:${bomNoun} )?(BOM-\d{3,10})\b(.*)$`,
    "i",
  ).exec(text);
  if (using) {
    const { fields, unused } = readDetails(
      orderCreate,
      `${using[1]}, ${using[3]}`.replace(/\b(?:make|produce)\b/gi, ""),
    );
    return {
      definition: orderCreate,
      request: {
        fields: { ...fields, product_id: using[2]!.toUpperCase() },
        ...(fields.quantity ? { quick: true } : {}),
        ...(unused.length ? { unused } : {}),
      },
    };
  }
  for (const [pattern, read] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    // "Change BOM" with nothing named, or a BOM change that names something else entirely.
    if (pattern === patterns[1]![0] && !/\b(?:bom|bill of materials|recipe)\b|BOM-\d/i.test(text)) continue;
    return read(match);
  }
  return undefined;
}
