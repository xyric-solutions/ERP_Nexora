import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format, resolveConfig } from "prettier";
import { z } from "zod";
import * as contracts from "@nexora/contracts";
import { prototypeModules } from "../app/shell/config/prototype-data.js";

/**
 * Regenerates the assistant's knowledge catalogue from code:
 * - every module and every navigation page (menu path, ids), from the app's page catalogue;
 * - the fields each create operation takes, from the contract zod schemas.
 * Usage: npx tsx scripts/generate-assistant-knowledge.ts [--check]
 * With --check it fails when the committed file is out of date (CI).
 */
const createOperations: { entity: string; schema: keyof typeof contracts }[] = [
  { entity: "customer", schema: "customerMasterInputSchema" },
  { entity: "supplier", schema: "supplierInputSchema" },
  { entity: "product", schema: "productInputSchema" },
  { entity: "warehouse", schema: "warehouseInputSchema" },
  { entity: "stock movement", schema: "stockMovementInputSchema" },
  { entity: "sales document (quotation, order, delivery, invoice, return, credit note)", schema: "salesDocumentInputSchema" },
  { entity: "purchase document (request, RFQ, order, receipt, bill, payment)", schema: "savePurchaseInputSchema" },
  { entity: "bank payment", schema: "createBankPaymentRequestSchema" },
  { entity: "bank receipt", schema: "createBankReceiptRequestSchema" },
  { entity: "bank transfer", schema: "createBankTransferRequestSchema" },
  { entity: "manual journal", schema: "createJournalRequestSchema" },
  { entity: "tax definition", schema: "taxInputSchema" },
  { entity: "employee (draft profile)", schema: "createHrEmployeeDraftRequestSchema" },
  { entity: "fixed asset", schema: "assetCreateSchema" },
  { entity: "budget plan", schema: "budgetPlanInputSchema" },
  { entity: "fleet vehicle", schema: "fleetVehicleInputSchema" },
  { entity: "fleet driver", schema: "fleetDriverInputSchema" },
  { entity: "fleet fuel entry", schema: "fleetFuelEntryInputSchema" },
  { entity: "fleet maintenance entry", schema: "fleetMaintenanceInputSchema" },
  { entity: "vehicle tool", schema: "fleetToolInputSchema" },
  { entity: "bill of materials", schema: "bomInputSchema" },
  { entity: "manufacturing order", schema: "manufacturingOrderInputSchema" },
];
/** Plumbing every request carries; not something a person fills in. */
const technical = new Set(["company_id", "expected_version", "id", "idempotency_key", "request_id", "tenant_id"]);

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  minLength?: number;
  pattern?: string;
  format?: string;
  enum?: unknown[];
  const?: unknown;
};

/** A field whose key must be sent but which may be left blank ("" or an empty object) is optional to a person. */
function acceptsBlank(schema: JsonSchema): boolean {
  if (schema.anyOf || schema.oneOf) return (schema.anyOf ?? schema.oneOf)!.some(acceptsBlank);
  if (schema.const === "" || schema.enum?.includes("")) return true;
  if (schema.type === "string") return !(schema.minLength && schema.minLength > 0) && !schema.pattern && !schema.format && !schema.enum;
  if (schema.type === "object") return objectShape(schema).required.size === 0;
  return false;
}

/** The object shape of a (possibly union or refined) schema: properties and which are required in every variant. */
function objectShape(schema: JsonSchema): { properties: Record<string, JsonSchema>; required: Set<string> } {
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants?.length) {
    const shapes = variants.map(objectShape);
    const properties = Object.assign({}, ...shapes.map((shape) => shape.properties));
    const required = new Set([...shapes[0]!.required].filter((name) => shapes.every((shape) => shape.required.has(name))));
    return { properties, required };
  }
  if (schema.allOf?.length) {
    const shapes = schema.allOf.map(objectShape);
    return {
      properties: Object.assign({}, ...shapes.map((shape) => shape.properties)),
      required: new Set(shapes.flatMap((shape) => [...shape.required])),
    };
  }
  return { properties: schema.properties ?? {}, required: new Set(schema.required ?? []) };
}

const operations = createOperations.map(({ entity, schema }) => {
  const zodSchema = contracts[schema] as unknown as z.ZodType;
  const json = z.toJSONSchema(zodSchema, { io: "input", unrepresentable: "any" }) as JsonSchema;
  const { properties, required } = objectShape(json);
  const fields = Object.keys(properties).filter((name) => !technical.has(name));
  const lines = Object.entries(properties)
    .filter(([, value]) => value.type === "array" && value.items && objectShape(value.items).properties)
    .map(([name, value]) => ({
      field: name,
      fields: Object.keys(objectShape(value.items!).properties).filter((item) => !technical.has(item)),
    }))
    .filter((line) => line.fields.length);
  return {
    entity,
    schema,
    required: fields.filter((name) => required.has(name) && !acceptsBlank(properties[name]!)),
    optional: fields.filter((name) => !required.has(name) || acceptsBlank(properties[name]!)),
    ...(lines.length ? { lines } : {}),
  };
});

const modules = prototypeModules.map((module) => ({
  id: module.id,
  label: module.label,
  description: module.description,
  pages: module.groups
    .filter((group) => !group.hiddenFromNavigation)
    .flatMap((group) =>
      group.pages
        .filter((page) => !page.hiddenFromNavigation)
        .map((page) => ({ id: page.id, label: page.label, group: group.inline ? null : group.label })),
    ),
}));

const output = `// Generated by scripts/generate-assistant-knowledge.ts. Do not edit; run the script after changing
// the page catalogue (app/shell/config/prototype-data.ts) or a create schema.

export interface KnowledgeModule {
  id: string;
  label: string;
  description: string;
  pages: { id: string; label: string; group: string | null }[];
}
export interface CreateOperation {
  entity: string;
  schema: string;
  required: string[];
  optional: string[];
  lines?: { field: string; fields: string[] }[];
}

export const knowledgeModules: readonly KnowledgeModule[] = ${JSON.stringify(modules)};

export const createOperations: readonly CreateOperation[] = ${JSON.stringify(operations)};
`;
const target = resolve(import.meta.dirname, "../server/api/src/modules/assistant/knowledge/catalogue.generated.ts");
const formatted = await format(output, { ...(await resolveConfig(target)), filepath: target });
if (process.argv.includes("--check")) {
  const { readFileSync } = await import("node:fs");
  if (readFileSync(target, "utf8") !== formatted) {
    console.error("The assistant knowledge catalogue is out of date: run scripts/generate-assistant-knowledge.ts.");
    process.exit(1);
  }
  console.log("Assistant knowledge catalogue is up to date.");
} else {
  writeFileSync(target, formatted);
  console.log(`Wrote ${modules.length} modules, ${modules.reduce((sum, module) => sum + module.pages.length, 0)} pages, ${operations.length} create operations.`);
}
