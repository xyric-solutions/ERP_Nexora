import { describe, expect, it, vi } from "vitest";
import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { actionDefinition, type ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRequest,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase MD (MD1): Finance's reporting projects and locations renamed, deactivated and reactivated through the
 * master-data repository, at the version read. HR's projects and work locations stay HR's (D13).
 */
const company = "company-a";
const conversationId = "1f2e3d4c-5b6a-4789-8a9b-0c1d2e3f4a5b";
const allowed = [
  "master_data.project.read",
  "master_data.project.manage",
  "master_data.location.read",
  "master_data.location.manage",
];
const actor = (permissions = allowed) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

type Master = { id: string; code: string; name: string; status: "active" | "inactive"; version: number };
function fakes() {
  const records: Record<string, Master[]> = {
    projects: [
      { id: "p1", code: "PRJ-001", name: "Peshawar Lighting Programme 1", status: "active", version: 1 },
      { id: "p2", code: "PRJ-002", name: "Faisalabad Lighting Programme 2", status: "inactive", version: 2 },
    ],
    locations: [{ id: "l1", code: "LOC-001", name: "Lahore Site 1", status: "active", version: 1 }],
  };
  const full = (kind: string, record: Master) => ({
    ...record,
    company_id: company,
    created_by: "u",
    updated_by: "u",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    kind,
  });
  const find = (kind: string, id: string) => records[kind]!.find((record) => record.id === id)!;
  return {
    list: vi.fn(async (_c: unknown, kind: string, query: { search?: string }) => ({
      items: records[kind]!.filter((record) =>
        [record.code, record.name].some((entry) => entry.toLowerCase().includes((query.search ?? "").toLowerCase())),
      ).map((record) => full(kind, record)),
      next_cursor: null,
    })),
    get: vi.fn(async (_c: unknown, kind: string, _company: string, id: string) => full(kind, find(kind, id))),
    create: vi.fn(),
    update: vi.fn(async (_c: unknown, kind: string, id: string, input: { name: string; expected_version: number }) => {
      const record = find(kind, id);
      if (input.expected_version !== record.version) throw new Error("version");
      Object.assign(record, { name: input.name, version: record.version + 1 });
      return { record: full(kind, record), audit_event_id: "audit-1" };
    }),
    status: vi.fn(
      async (_c: unknown, kind: string, id: string, input: { status: Master["status"]; expected_version: number }) => {
        const record = find(kind, id);
        if (input.expected_version !== record.version) throw new Error("version");
        Object.assign(record, { status: input.status, version: record.version + 1 });
        return { record: full(kind, record), audit_event_id: "audit-2" };
      },
    ),
  };
}
type Fake = ReturnType<typeof fakes>;

async function run(fake: Fake, id: string, request: ActionRequest, replies: string[] = [], permissions = allowed) {
  const store = new MemoryActions();
  const runtime: ActionRuntime = {
    action: {
      sources: { masters: fake } as unknown as ActionSources,
      context: actor(permissions),
      company,
      today: async () => "2026-12-10",
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: "user-a" },
    conversationId,
    store,
  };
  const definition = actionDefinition(id)!;
  let answer: AssistantAnswer = await startAction(runtime, definition, request);
  for (const text of replies) {
    const pending = (await store.open(runtime.owner, conversationId))!;
    answer = await continueAction(runtime, actionDefinition(pending.action)!, pending, text);
  }
  if (answer.status !== "action" || answer.action.state !== "awaiting_confirmation") return { answer };
  return { answer, done: await confirmAction(runtime, definition, answer.action.id, answer.action.version) };
}
const messageOf = (answer: AssistantAnswer | undefined) =>
  answer?.status === "action"
    ? (answer.action.message ?? "")
    : answer && "message" in answer
      ? String(answer.message)
      : "";
const step = (text: string) => {
  const matched = matchStepRequest(text);
  return matched && "definition" in matched ? [matched.definition.id, matched.request] : matched;
};

describe("what people ask to change in projects and locations (MD1)", () => {
  it("reads rename, deactivate and reactivate requests; HR's own stay HR's", () => {
    expect(step("rename project PRJ-011 to Audit Programme")).toEqual([
      "project.update",
      { identifier: "PRJ-011", fields: { name: "Audit Programme" } },
    ]);
    expect(step("change the name of location LOC-010 to Gwadar Site 1")).toEqual([
      "location.update",
      { identifier: "LOC-010", fields: { name: "Gwadar Site 1" } },
    ]);
    expect(step("update the Lahore Site 1 location")).toEqual(["location.update", { identifier: "Lahore Site 1" }]);
    expect(step("deactivate PRJ-011")).toEqual(["project.deactivate", { identifier: "PRJ-011" }]);
    expect(step("close project PRJ-001")).toEqual(["project.deactivate", { identifier: "PRJ-001" }]);
    expect(step("reactivate location LOC-009")).toEqual(["location.reactivate", { identifier: "LOC-009" }]);
    expect(step("deactivate work location LOC-001")).toEqual([
      "hr-work-location.deactivate",
      { identifier: "LOC-001" },
    ]);
    expect(step("deactivate HR location LCN-001")).toEqual(["hr-location.deactivate", { identifier: "LCN-001" }]);
    expect(step("deactivate warehouse WH-001")).toEqual(["warehouse.deactivate", { identifier: "WH-001" }]);
  });
});

describe("projects and locations changed (MD1)", () => {
  it("renames a project at the version read; the code stays", async () => {
    const fake = fakes();
    const { answer, done } = await run(fake, "project.update", {
      identifier: "PRJ-001",
      fields: { name: "Peshawar Street Lighting" },
    });
    expect(JSON.stringify(answer)).toMatch(/Peshawar Lighting Programme 1.*Peshawar Street Lighting/);
    expect(fake.update).toHaveBeenCalledWith(
      expect.anything(),
      "projects",
      "p1",
      { company_id: company, expected_version: 1, name: "Peshawar Street Lighting" },
      expect.any(String),
      expect.any(String),
    );
    expect(done?.state).toBe("completed");
  });

  it("finds a location by its exact name and asks for the new one", async () => {
    const fake = fakes();
    const { done } = await run(fake, "location.update", { identifier: "lahore site 1" }, ["Name", "Lahore Site One"]);
    expect(fake.update).toHaveBeenCalledWith(
      expect.anything(),
      "locations",
      "l1",
      expect.objectContaining({ name: "Lahore Site One", expected_version: 1 }),
      expect.any(String),
      expect.any(String),
    );
    expect(done?.state).toBe("completed");
  });

  it("deactivates an active project and reactivates an inactive one, never the other way round", async () => {
    const fake = fakes();
    const off = await run(fake, "project.deactivate", { identifier: "PRJ-001" });
    expect(JSON.stringify(off.answer)).toMatch(/stops it being chosen on new entries/);
    expect(fake.status).toHaveBeenCalledWith(
      expect.anything(),
      "projects",
      "p1",
      { company_id: company, expected_version: 1, status: "inactive" },
      expect.any(String),
      expect.any(String),
    );
    expect(off.done?.state).toBe("completed");
    const on = await run(fake, "project.reactivate", { identifier: "PRJ-002" });
    expect(fake.status).toHaveBeenLastCalledWith(
      expect.anything(),
      "projects",
      "p2",
      expect.objectContaining({ status: "active", expected_version: 2 }),
      expect.any(String),
      expect.any(String),
    );
    expect(on.done?.state).toBe("completed");
    expect(messageOf((await run(fakes(), "project.reactivate", { identifier: "PRJ-001" })).answer)).toMatch(
      /^PRJ-001 is active, so I can't reactivate it/,
    );
  });

  it("says when a project isn't found, pointing HR's elsewhere", async () => {
    expect(messageOf((await run(fakes(), "project.deactivate", { identifier: "PRJ-999" })).answer)).toBe(
      `I couldn't find exactly one project "PRJ-999". Name it by its code, such as PRJ-001, or its exact name; ask "list projects" to see them. HR's projects are changed with "rename HR project <code> to <name>".`,
    );
  });

  it("needs the manage permission", async () => {
    const fake = fakes();
    const { answer } = await run(
      fake,
      "location.deactivate",
      { identifier: "LOC-001" },
      [],
      ["master_data.location.read"],
    );
    expect(JSON.stringify(answer)).toMatch(/You don't have permission to deactivate locations in this company/);
    expect(fake.status).not.toHaveBeenCalled();
  });
});
