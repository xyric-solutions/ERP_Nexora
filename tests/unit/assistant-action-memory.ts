import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import type {
  ActionChange,
  PendingAction,
  SourceAssistantActionRepository,
} from "../../server/api/src/modules/assistant/actions/store.js";

/** The pending-action table in memory, with the same version and state rules. */
export class MemoryActions implements Pick<
  SourceAssistantActionRepository,
  "open" | "get" | "create" | "update" | "claim" | "attachMessage"
> {
  rows = new Map<string, PendingAction>();
  async open(_owner: unknown, conversation: string) {
    return [...this.rows.values()].find(
      (row) =>
        row.conversationId === conversation && ["collecting", "awaiting_confirmation", "executing"].includes(row.state),
    );
  }
  async get(_owner: unknown, id: string) {
    return this.rows.get(id);
  }
  async create(_owner: unknown, conversation: string, input: Parameters<SourceAssistantActionRepository["create"]>[2]) {
    const row: PendingAction = {
      id: randomUUID(),
      conversationId: conversation,
      action: input.action,
      state: input.state,
      values: input.values,
      ...(input.target ? { target: input.target } : {}),
      asking: input.asking,
      result: null,
      messageSequence: null,
      version: 1,
      expiresAt: "",
      updatedAt: "",
    };
    this.rows.set(row.id, row);
    return row;
  }
  async update(_owner: unknown, current: PendingAction, change: ActionChange) {
    const row = this.rows.get(current.id);
    if (!row || row.version !== current.version) return undefined;
    const next = {
      ...row,
      state: change.state ?? row.state,
      values: change.values ?? row.values,
      asking: change.asking === undefined ? row.asking : change.asking,
      result: change.result === undefined ? row.result : change.result,
      version: row.version + 1,
    };
    this.rows.set(row.id, next);
    return next;
  }
  async claim(_owner: unknown, id: string, version: number) {
    const row = this.rows.get(id);
    if (!row || row.version !== version || row.state !== "awaiting_confirmation") return undefined;
    const next = { ...row, state: "executing" as const, version: row.version + 1 };
    this.rows.set(id, next);
    return next;
  }
  attachMessage = vi.fn(async (_owner: unknown, id: string, sequence: number) => {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, messageSequence: sequence });
    return undefined as never;
  });
}
