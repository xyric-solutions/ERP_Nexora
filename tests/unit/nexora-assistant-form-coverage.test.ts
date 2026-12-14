import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assistantActionFormFieldLimit } from "@nexora/contracts";
import {
  actionDefinitions,
  type ActionDefinition,
} from "../../server/api/src/modules/assistant/actions/definitions.js";
import { formCoverage, schemaKeys } from "../../server/api/src/modules/assistant/actions/coverage.js";
import { textField } from "../../server/api/src/modules/assistant/actions/fields.js";

/**
 * Plan F8: every create definition asks each key of its module's create schema, or
 * documents it as filled without asking (with how) or as not asked yet (with the plan
 * phase that adds it). A schema key that is none of these fails here.
 */
const creates = actionDefinitions.filter((definition) => definition.mode === "create");
const phase = /^(?:Phase (?:B|H|S|P|I|M|A|FA|BU|FL|MD|N)\b|F\d+\b)/;

/** The most details one request can hold: every field, with every line filled. */
const largestForm = (definition: ActionDefinition) =>
  definition.fields.reduce(
    (count, field) => count + (field.lines ? field.lines.max * field.lines.fields.length : 1),
    0,
  );

describe("assistant create forms (F8)", () => {
  it.each(creates.map((definition) => [definition.id, definition] as const))(
    "%s covers every key of its create schema",
    (_id, definition) => {
      const coverage = formCoverage(definition);
      expect(coverage, "no form declared").toBeDefined();
      expect(coverage!.missing).toEqual([]);
      expect(coverage!.unknown).toEqual([]);
      for (const [key, why] of Object.entries(definition.form!.set)) expect(why.trim(), key).not.toBe("");
      for (const [key, why] of Object.entries(coverage!.later)) expect(why, key).toMatch(phase);
    },
  );

  it("asks every bank payment, expense and bank receipt field, deferring none (U2)", () => {
    for (const id of ["bank-payment.create", "expense.create", "bank-receipt.create"]) {
      const definition = creates.find((entry) => entry.id === id)!;
      expect(formCoverage(definition)!.later).toEqual({});
      const keys = definition.fields.flatMap((field) =>
        field.lines ? field.lines.fields.map((sub) => `lines.${sub.key}`) : [field.key],
      );
      expect(keys).toEqual(
        expect.arrayContaining([
          "value_date",
          "project_id",
          "location_id",
          "lines.document_reference",
          "lines.document_date",
        ]),
      );
      // Optional details are skippable; a skipped line date is the posting date.
      const lineDate = definition.fields
        .find((field) => field.lines)!
        .lines!.fields.find((field) => field.key === "document_date")!;
      expect(lineDate).toMatchObject({ required: false, skipped: "Same as the posting date" });
    }
  });

  it("fits every request, with all its lines, in one edit form", () => {
    for (const definition of creates)
      expect(largestForm(definition), definition.id).toBeLessThanOrEqual(assistantActionFormFieldLimit);
  });

  it("fails a definition that leaves a schema key unasked and undocumented, or names one the schema lacks", () => {
    const schema = z.strictObject({
      company_id: z.string(),
      name: z.string(),
      notes: z.string().optional(),
      address: z.strictObject({ city: z.string(), country: z.string() }),
    });
    expect(schemaKeys(schema)).toEqual(["company_id", "name", "notes", "address.city", "address.country"]);
    const base = creates[0]!;
    const definition: ActionDefinition = {
      ...base,
      fields: [
        textField("name", "Name", "Name?", z.string()),
        { ...textField("city", "City", "City?", z.string()), sends: "address.city" },
        textField("colour", "Colour", "Colour?", z.string()),
      ],
      form: { schema, set: { company_id: "The company in use." } },
    };
    expect(formCoverage(definition)).toEqual({
      missing: ["notes", "address.country"],
      unknown: ["colour"],
      later: {},
    });
  });
});
