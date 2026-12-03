import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Append-only progress log. Each completed step is one JSON line, so an
 * interrupted run resumes where it stopped and a crash can lose at most the
 * line being written (a torn final line is ignored on reload).
 *
 * Idempotency keys make every repository write safe to replay; the checkpoint
 * only avoids repeating thousands of calls whose results are already known.
 */
export class Checkpoint {
  readonly #file: string;
  readonly #done = new Map<string, unknown>();

  constructor(file: URL) {
    this.#file = fileURLToPath(file);
    mkdirSync(dirname(this.#file), { recursive: true });
    if (!existsSync(this.#file)) return;
    for (const line of readFileSync(this.#file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { key: string; value: unknown };
        this.#done.set(entry.key, entry.value);
      } catch {
        // A partially written final line from a crash; the step simply runs again.
      }
    }
  }

  get size() {
    return this.#done.size;
  }

  has(key: string) {
    return this.#done.has(key);
  }

  get<T>(key: string) {
    return this.#done.get(key) as T | undefined;
  }

  /** Runs `work` once per key across runs and returns its (JSON-serialisable) result. */
  async step<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.#done.has(key)) return this.#done.get(key) as T;
    const value = await work();
    this.#done.set(key, value);
    appendFileSync(this.#file, JSON.stringify({ key, value: value ?? null }) + "\n");
    return value;
  }
}

/**
 * A full run seeds "Juniper Lantern Works — Scale Test"; a reduced `--scale`
 * trial seeds a separate "Scale Trial" company so trial records never mix into
 * the real dataset. The two runs also use different idempotency key prefixes.
 */
export type RunKind = "full" | "trial";

/**
 * Steps run in one global date order, so a trial that adds a new module needs a
 * fresh company: `--trial=N` gives each trial its own company, keys and log.
 * Trial 1 keeps the original unnumbered name.
 */
export function runFor(kind: RunKind, trial = 1) {
  if (kind === "full") return { kind, label: "full", companyName: "Juniper Lantern Works — Scale Test", keyPrefix: "asst-scale" };
  const suffix = trial === 1 ? "" : ` ${trial}`;
  return {
    kind,
    label: trial === 1 ? "trial" : `trial-${trial}`,
    companyName: `Juniper Lantern Works — Scale Trial${suffix}`,
    keyPrefix: trial === 1 ? "asst-trial" : `asst-trial${trial}`,
  };
}
export type Run = ReturnType<typeof runFor>;

let keyPrefix = "asst-scale";
export function selectRun(run: Run) {
  keyPrefix = run.keyPrefix;
  return run;
}

/** Idempotency key used for every write: `asst-scale-<entity>-<n>[-<action>]`. */
export const scaleKey = (entity: string, index: number | string, action?: string) =>
  `${keyPrefix}-${entity}-${index}${action ? `-${action}` : ""}`;

/** Simple progress reporter that prints at most once every two seconds per label. */
export function progress(label: string, total: number) {
  let last = 0;
  const started = Date.now();
  return (done: number) => {
    const now = Date.now();
    if (done !== total && now - last < 2000) return;
    last = now;
    const seconds = Math.round((now - started) / 1000);
    console.log(`${label}: ${done}/${total} (${seconds}s)`);
  };
}
