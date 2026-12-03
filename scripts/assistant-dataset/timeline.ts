import assert from "node:assert/strict";
import { progress as report, type Checkpoint } from "./checkpoint.js";

/**
 * Many ERP rules depend on chronology: bank settlements cannot precede later
 * bank activity, stock movements must be in date order per product and
 * warehouse, open items cannot receive events dated before existing ones, and
 * supplier payments check the bank balance. Running every module's dated steps
 * in one global date order satisfies all of them.
 *
 * Within a date, lower stages run first (e.g. approve an order before deriving
 * its invoice); ties keep insertion order.
 */
export interface TimelineStep {
  date: string;
  stage: number;
  /** Checkpoint key; also the base of the step's idempotency keys. */
  key: string;
  run: () => Promise<unknown>;
}

export class Timeline {
  readonly #steps: (TimelineStep & { order: number })[] = [];

  add(step: TimelineStep) {
    this.#steps.push({ ...step, order: this.#steps.length });
  }

  get size() {
    return this.#steps.length;
  }

  async run(progress: Checkpoint) {
    const ordered = [...this.#steps].sort(
      (a, b) => a.date.localeCompare(b.date) || a.stage - b.stage || a.order - b.order,
    );
    const keys = new Set(ordered.map((step) => step.key));
    assert.equal(keys.size, ordered.length, "Timeline step keys must be unique");
    const tick = report("timeline", ordered.length);
    for (const [index, step] of ordered.entries()) {
      try {
        await progress.step(`timeline:${step.key}`, step.run);
      } catch (error) {
        console.error(`Timeline step failed on ${step.date}: ${step.key}`);
        throw error;
      }
      tick(index + 1);
    }
  }
}

/** Result of an earlier timeline step, which must already have run. */
export function earlier<T>(progress: Checkpoint, key: string): T {
  const value = progress.get<T>(`timeline:${key}`);
  assert(value !== undefined, `Timeline dependency ${key} has not run yet`);
  return value;
}

/** Stages within a day. */
export const stage = {
  document: 10,
  derived: 20,
  stock: 30,
  posting: 40,
  settlement: 50,
  adjustment: 60,
} as const;
