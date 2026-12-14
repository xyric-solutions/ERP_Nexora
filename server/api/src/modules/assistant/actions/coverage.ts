import type { z } from "zod";
import type { ActionDefinition, ActionField } from "./fields.js";

/**
 * Plan F8: every key of a module's create schema is either asked by the assistant or
 * documented as filled without asking. Keys are dotted for nested objects and line
 * items ("lines.document_date", "profile.contact_name", "units.details.name").
 */
interface Definition {
  type: string;
  innerType?: z.ZodType;
  in?: z.ZodType;
  element?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  options?: z.ZodType[];
}
const definitionOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Definition } })._zod.def;

/** The schema with optional, nullable, default and pipe wrappers removed, and arrays opened to their element. */
function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (;;) {
    const def = definitionOf(current);
    const inner = def.innerType ?? (def.type === "pipe" ? def.in : def.type === "array" ? def.element : undefined);
    if (!inner) return current;
    current = inner;
  }
}

/** The object a schema describes; for a discriminated union, the option whose discriminator is `variant`. */
function objectOf(schema: z.ZodType, variant?: string): Record<string, z.ZodType> | undefined {
  const def = definitionOf(unwrap(schema));
  if (def.type === "object") return def.shape;
  if (def.type === "union" && variant)
    for (const option of def.options ?? []) {
      const shape = objectOf(option);
      if (
        shape &&
        Object.values(shape).some((value) => {
          const discriminator = value as unknown as { value?: unknown; options?: unknown };
          // A literal discriminator, or an enum one (HR's shift kinds: fixed, night, flexible…).
          return (
            discriminator.value === variant ||
            (Array.isArray(discriminator.options) && discriminator.options.includes(variant))
          );
        })
      )
        return shape;
    }
  return undefined;
}

/** Every leaf key of the schema, dotted, with nested objects (and arrays of objects) opened. */
export function schemaKeys(schema: z.ZodType, variant?: string, prefix = ""): string[] {
  const shape = objectOf(schema, variant);
  if (!shape) return [];
  return Object.entries(shape).flatMap(([key, value]) => {
    // A nested object is opened; so is a nested discriminated union, at the variant saved
    // (Budget's request: a transfer or a closure).
    const type = definitionOf(unwrap(value)).type;
    const nested =
      type === "object" || (type === "union" && variant) ? schemaKeys(value, variant, `${prefix}${key}.`) : [];
    return nested.length ? nested : [`${prefix}${key}`];
  });
}

/** The schema keys the definition's questions fill. */
export function askedKeys(fields: readonly ActionField[], prefix = ""): string[] {
  return fields.flatMap((field) => {
    if (field.under) return [];
    const path = `${prefix}${field.sends ?? field.key}`;
    if (field.lines) return askedKeys(field.lines.fields, `${path}.`);
    return [path, ...(field.alsoSends ?? []).map((key) => `${prefix}${key}`)];
  });
}

export interface Coverage {
  /** Schema keys neither asked nor documented. */
  missing: string[];
  /** Keys asked or documented that the schema doesn't have (a typo, or a schema that changed). */
  unknown: string[];
  /** Keys not asked yet, with the phase that adds them. */
  later: Record<string, string>;
}

const coveredBy = (key: string, documented: readonly string[]) =>
  documented.some((entry) => key === entry || key.startsWith(`${entry}.`));

export function formCoverage(definition: ActionDefinition): Coverage | undefined {
  const form = definition.form;
  if (!form) return undefined;
  const keys = schemaKeys(form.schema, form.variant);
  const asked = askedKeys(definition.fields);
  const documented = [...Object.keys(form.set), ...Object.keys(form.later ?? {})];
  const known = (entry: string) => keys.some((key) => key === entry || key.startsWith(`${entry}.`));
  return {
    missing: keys.filter((key) => !asked.includes(key) && !coveredBy(key, documented)),
    unknown: [...asked, ...documented].filter((entry) => !known(entry)),
    later: { ...form.later },
  };
}
