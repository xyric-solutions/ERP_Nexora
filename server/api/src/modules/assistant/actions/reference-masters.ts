import { randomUUID } from "node:crypto";
import {
  referenceMasterQuerySchema,
  updateReferenceMasterRequestSchema,
  type ReferenceMaster,
} from "@nexora/contracts";
import {
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionTarget,
  type ReadBack,
} from "./fields.js";
import type { ActionRequest } from "./engine.js";

/**
 * Phase MD: Finance's reporting projects and locations (PRJ-, LOC-) renamed, deactivated and reactivated in the
 * chat, through the master-data repository's own update and status methods (permission, company, version and audit
 * are checked there). A project or location has no approval step and no usage rule: deactivating one only stops it
 * being chosen on new entries. HR's projects and work locations are HR's (hr-masters.ts, D13).
 */
type Kind = "projects" | "locations";
const nounOf = (kind: Kind) => (kind === "projects" ? "project" : "location");
const prefixOf = (kind: Kind) => (kind === "projects" ? "PRJ" : "LOC");
const permissionOf = (kind: Kind) => `master_data.${nounOf(kind)}`;

function masters(action: ActionContext) {
  const source = action.sources.masters;
  if (!source?.list || !source.update || !source.status)
    throw new Error("Projects and locations aren't connected to the assistant.");
  return source as Required<NonNullable<ActionContext["sources"]["masters"]>>;
}

/** A project or location by its code or exact name (case ignored); a unique partial name also counts. */
async function findMaster(action: ActionContext, kind: Kind, identifier: string) {
  const wanted = identifier
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .toLowerCase();
  if (!wanted) return undefined;
  const { items } = await masters(action).list(
    action.context,
    kind,
    referenceMasterQuerySchema.parse({ company_id: action.company, search: wanted, limit: 50 }),
  );
  const exact = items.filter((item) => item.code.toLowerCase() === wanted || item.name.toLowerCase() === wanted);
  if (exact.length === 1) return exact[0];
  return exact.length === 0 && items.length === 1 ? items[0] : undefined;
}

function target(kind: Kind, record: ReferenceMaster): ActionTarget {
  const noun = nounOf(kind);
  return {
    id: record.id,
    code: record.code,
    name: record.name,
    version: record.version,
    state: record.status,
    record,
    values: { name: { value: record.name, display: record.name } },
    facts: [
      { field: noun === "project" ? "Project" : "Location", value: `${record.code} · ${record.name}` },
      { field: "Status", value: record.status === "active" ? "Active" : "Inactive" },
    ],
  };
}

function readBack(kind: Kind) {
  const noun = nounOf(kind);
  return async (action: ActionContext, id: string): Promise<ReadBack> => {
    const record = await masters(action).get(action.context, kind, action.company, id);
    return {
      name: record.name,
      evidence: {
        source: noun,
        record_id: record.id,
        label: record.code,
        detail: `${record.status === "active" ? "Active" : "Inactive"} · ${record.name}`,
      },
      facts: { name: record.name, state: record.status, status: record.status },
    };
  };
}

const missing = (kind: Kind) => (identifier: string) =>
  `I couldn't find exactly one ${nounOf(kind)} "${identifier.trim()}". Name it by its code, such as ${prefixOf(kind)}-001, or its exact name; ask "list ${kind}" to see them.${
    kind === "locations"
      ? ` HR's work locations are changed with "change work location <code>".`
      : ` HR's projects are changed with "rename HR project <code> to <name>".`
  }`;

function update(kind: Kind): ActionDefinition {
  const noun = nounOf(kind);
  return {
    id: `${noun}.update`,
    mode: "update",
    record: noun,
    noun,
    label: `Change ${noun}`,
    permissions: [`${permissionOf(kind)}.read`, `${permissionOf(kind)}.manage`],
    available: (sources) => Boolean(sources.masters?.update && sources.masters.list),
    fields: [
      textField("name", "Name", `What is the ${noun}'s new name?`, updateReferenceMasterRequestSchema.shape.name, {
        hint: "Give it a name of up to 200 characters.",
      }),
    ],
    async load(action, identifier) {
      const record = await findMaster(action, kind, identifier);
      return record ? target(kind, record) : undefined;
    },
    missing: missing(kind),
    async execute(action, values, key, current) {
      const record = current!.record as ReferenceMaster;
      const input = updateReferenceMasterRequestSchema.parse({
        company_id: action.company,
        expected_version: record.version,
        name: valueOf(values, "name"),
      });
      return (await masters(action).update(action.context, kind, record.id, input, key, randomUUID())).record;
    },
    readBack: readBack(kind),
    expect: (values) => ({ name: valueOf(values, "name")! }),
    notice: `There is no approval step: the new name applies as soon as it is saved. The code stays the same, and entries that already use it show the new name.`,
  };
}

function statusStep(kind: Kind, step: "deactivate" | "reactivate"): ActionDefinition {
  const noun = nounOf(kind);
  const active = step === "reactivate";
  return {
    id: `${noun}.${step}`,
    mode: "step",
    record: noun,
    noun,
    label: active ? "Reactivate" : "Deactivate",
    done: active ? "Reactivated" : "Deactivated",
    verbs: [step],
    from: [active ? "inactive" : "active"],
    example: `${prefixOf(kind)}-001`,
    permissions: [`${permissionOf(kind)}.read`, `${permissionOf(kind)}.manage`],
    available: (sources) => Boolean(sources.masters?.status && sources.masters.list),
    fields: [],
    fresh: true,
    async load(action, identifier) {
      const record = await findMaster(action, kind, identifier);
      return record ? target(kind, record) : undefined;
    },
    missing: missing(kind),
    stateLabel: (state) => `is ${state}`,
    async execute(action, _values, key, current) {
      const record = current!.record as ReferenceMaster;
      return (
        await masters(action).status(
          action.context,
          kind,
          record.id,
          { company_id: action.company, expected_version: record.version, status: active ? "active" : "inactive" },
          key,
          randomUUID(),
        )
      ).record;
    },
    readBack: readBack(kind),
    expect: () => ({ state: active ? "active" : "inactive" }),
    notice: active
      ? `Reactivating lets it be chosen on new entries again.`
      : `Deactivating stops it being chosen on new entries. Entries that already use it keep it, with their history; it keeps its code and can be reactivated.`,
  };
}

export const referenceMasterActions: readonly ActionDefinition[] = (["projects", "locations"] as const).flatMap(
  (kind) => [update(kind), statusStep(kind, "deactivate"), statusStep(kind, "reactivate")],
);
const definitionOf = (id: string) => referenceMasterActions.find((definition) => definition.id === id)!;

// ——— what people ask ———

const lead = String.raw`^(?:please |can you |could you |i want to |i need to |i'd like to |let'?s )?`;
const quoted = String.raw`["“']?(.+?)["”']?`;
/** Finance's nouns; "HR project", "work location" and "HR location" are HR's (D13). */
const nouns = String.raw`(?:(?:reporting |finance )?(project|location))`;
/** "project PRJ-001", "the Lahore Site 1 location", "PRJ-001", "location Karachi Site 1". */
const named = String.raw`(?:(?:the )?(?:${nouns} )?((?:PRJ|LOC)-\d{1,10})|(?:the )?${nouns} ${quoted}|(?:the )?${quoted} ${nouns})`;
const removing = String.raw`deactivate|inactivate|disable|archive|remove|delete|close`;
const restoring = String.raw`reactivate|re-activate|activate|enable|restore|reopen|re-open`;
const statusPattern = new RegExp(String.raw`${lead}(${removing}|${restoring}) ${named}[.!?]?$`, "i");
const renamePattern = new RegExp(
  String.raw`${lead}(?:rename ${named} (?:to|as) ${quoted}|change the name of ${named} to ${quoted})[.!?]?$`,
  "i",
);
const editPattern = new RegExp(String.raw`${lead}(?:edit|change|update|modify|amend) ${named}[.!?]?$`, "i");

/** The kind and identifier from the six groups of `named`, starting at `from`. */
function pick(match: RegExpExecArray, from: number): { kind: Kind; identifier: string } | undefined {
  const [nounA, code, nounB, nameB, nameC, nounC] = match.slice(from, from + 6);
  const noun = (nounA ?? nounB ?? nounC)?.toLowerCase();
  const identifier = (code ?? nameB ?? nameC)?.trim();
  if (!identifier) return undefined;
  // HR's own nouns never reach here ("work location", "HR project"): a name ending in "work" or "HR" is theirs.
  if (/\b(?:work|hr)$/i.test(identifier)) return undefined;
  const kind: Kind | undefined = code
    ? /^PRJ/i.test(code)
      ? "projects"
      : "locations"
    : noun === "project"
      ? "projects"
      : noun === "location"
        ? "locations"
        : undefined;
  return kind ? { kind, identifier: code ? code.toUpperCase() : identifier } : undefined;
}

/**
 * "Rename project PRJ-011 to Audit Programme", "deactivate location LOC-009", "reactivate PRJ-011", "edit the
 * Lahore Site 1 location". Undefined for anything else, HR's projects and work locations included.
 */
export function matchReferenceMasterRequest(
  question: string,
): { definition: ActionDefinition; request: ActionRequest } | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  if (/\b(?:hr|work)[- ](?:projects?|locations?)\b|\b(?:projects?|locations?) in hr\b/i.test(text)) return undefined;
  const status = statusPattern.exec(text);
  if (status) {
    const found = pick(status, 2);
    if (!found) return undefined;
    const step = new RegExp(`^(?:${restoring})$`, "i").test(status[1]!) ? "reactivate" : "deactivate";
    return { definition: definitionOf(`${nounOf(found.kind)}.${step}`), request: { identifier: found.identifier } };
  }
  const renamed = renamePattern.exec(text);
  if (renamed) {
    const found = pick(renamed, 1) ?? pick(renamed, 8);
    const name = renamed[7] ?? renamed[14];
    if (!found || !name) return undefined;
    return {
      definition: definitionOf(`${nounOf(found.kind)}.update`),
      request: { identifier: found.identifier, fields: { name: name.trim() } },
    };
  }
  const edit = editPattern.exec(text);
  if (edit) {
    const found = pick(edit, 1);
    return found
      ? { definition: definitionOf(`${nounOf(found.kind)}.update`), request: { identifier: found.identifier } }
      : undefined;
  }
  return undefined;
}
