import { Checkpoint, runFor, selectRun } from "./checkpoint.js";
import { setUpScaleCompany } from "./company.js";
import { assertSyntheticTenant, closePools } from "./guard.js";
import { expectedFromPlan } from "./expected.js";
import { createRepositories, seedMasters, seedOpeningCapital, seedOpeningStock } from "./masters.js";
import { writeRunRecord } from "./run-record.js";
import { salesPlan } from "./plan-sales.js";
import { scheduleSales } from "./sales.js";
import { Timeline } from "./timeline.js";
import { planMasters } from "./plan-masters.js";
import { Random } from "./random.js";
import { defaultSeed, volumesFor } from "./volumes.js";

function option(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

const scale = Number(option("scale") ?? "1");
const volumes = volumesFor(scale);
const kind = scale === 1 ? "full" : "trial";
const run = selectRun(runFor(kind, Number(option("trial") ?? "1")));
// One progress log per company.
const progress = new Checkpoint(new URL(`../../tmp/assistant-dataset/progress-${run.label}.jsonl`, import.meta.url));

try {
  console.log(`Tenant: ${await assertSyntheticTenant()} · ${run.companyName} · scale ${scale} · ${progress.size} completed steps on record`);
  const { companyId, actors } = await setUpScaleCompany(progress, run.companyName);
  console.log(`Company ready: ${companyId}`);
  const seedValue = Number(option("seed") ?? defaultSeed);
  const seed = new Random(seedValue);
  const masterPlan = planMasters(seed, volumes);
  const repos = createRepositories();
  const { ids, account } = await seedMasters(progress, actors, companyId, masterPlan, repos);
  await seedOpeningCapital(progress, actors, companyId, masterPlan, ids, account, repos);
  await seedOpeningStock(progress, actors, companyId, masterPlan, ids, repos);
  console.log(`Master data and opening balances ready (${progress.size} steps on record).`);

  const sales = salesPlan(seed, volumes, masterPlan);
  const timeline = new Timeline();
  scheduleSales(timeline, sales, { progress, actors, company_id: companyId, masters: masterPlan, ids, repos });
  console.log(`Running ${timeline.size} dated steps in date order…`);
  await timeline.run(progress);
  await writeRunRecord(run.label, { kind, companyName: run.companyName, companyId, scale, seed: seedValue, ids, expected: expectedFromPlan(masterPlan, sales) });
  console.log(`Wrote the run record; check it with: verify-dataset.ts${run.label === "full" ? "" : ` --run=${run.label}`}`);
} finally {
  await closePools();
}
