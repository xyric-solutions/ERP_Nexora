import { readFile, writeFile } from "node:fs/promises";
import type { RunKind } from "./checkpoint.js";
import type { Expected } from "./expected.js";
import type { MasterIds } from "./masters.js";

/** Written by seed.ts at the end of each run; read by verify-dataset.ts. */
export interface RunRecord {
  kind: RunKind;
  companyName: string;
  companyId: string;
  scale: number;
  seed: number;
  ids: MasterIds;
  expected: Expected;
}

/** `label` is "full", "trial" or "trial-N", matching the progress log name. */
const file = (label: string) => new URL(`../../tmp/assistant-dataset/run-${label}.json`, import.meta.url);

export async function writeRunRecord(label: string, record: RunRecord) {
  await writeFile(file(label), JSON.stringify(record, null, 2));
}

export async function readRunRecord(label: string): Promise<RunRecord> {
  return JSON.parse(await readFile(file(label), "utf8")) as RunRecord;
}
