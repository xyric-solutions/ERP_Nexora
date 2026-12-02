import { scheduleAssetPurchases, seedAssets } from "./assets.js";
import { scheduleBanking } from "./banking.js";
import { Checkpoint, runFor, selectRun } from "./checkpoint.js";
import { setUpScaleCompany } from "./company.js";
import { expectedFromPlan } from "./expected.js";
import { assertSyntheticTenant, closePools } from "./guard.js";
import { createRepositories, seedMasters, seedOpeningCapital, seedOpeningStock } from "./masters.js";
import { scheduleManufacturing, seedBudgets, seedOperationMasters } from "./operations.js";
import { seedPeople } from "./people.js";
import { assetPlan } from "./plan-assets.js";
import { bankingPlan } from "./plan-banking.js";
import { planMasters } from "./plan-masters.js";
import { operationsPlan } from "./plan-operations.js";
import { peoplePlan } from "./plan-people.js";
import { purchasePlan } from "./plan-purchases.js";
import { salesPlan } from "./plan-sales.js";
import { schedulePurchases } from "./purchases.js";
import { Random } from "./random.js";
import { writeRunRecord } from "./run-record.js";
import { scheduleSales } from "./sales.js";
import { Timeline } from "./timeline.js";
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
const started = Date.now();

try {
  console.log(`Tenant: ${await assertSyntheticTenant()} · ${run.companyName} · scale ${scale} · ${progress.size} completed steps on record`);
  const { companyId, actors } = await setUpScaleCompany(progress, run.companyName);
  console.log(`Company ready: ${companyId}`);

  // 1. The whole plan, from the seed alone (expected.json is computed from this).
  const seedValue = Number(option("seed") ?? defaultSeed);
  const seed = new Random(seedValue);
  const masters = planMasters(seed, volumes);
  const sales = salesPlan(seed, volumes, masters);
  const purchases = purchasePlan(seed, volumes, masters);
  const banking = bankingPlan(seed, volumes, masters);
  const assets = assetPlan(seed, volumes, masters);
  const operations = operationsPlan(seed, volumes, masters, purchases, banking);
  const people = peoplePlan(seed, volumes);

  // 2. Undated masters and opening balances.
  const repos = createRepositories();
  const { ids, account } = await seedMasters(progress, actors, companyId, masters, repos);
  await seedOpeningCapital(progress, actors, companyId, masters, ids, account, repos);
  await seedOpeningStock(progress, actors, companyId, masters, ids, repos);
  const context = { progress, actors, company_id: companyId, masters, ids, repos, account };
  await seedOperationMasters(context, operations);
  console.log(`Masters and opening balances ready (${progress.size} steps on record).`);

  // 3. Everything that touches banks, stock or open items, in one global date order.
  const timeline = new Timeline();
  scheduleSales(timeline, sales, context);
  schedulePurchases(timeline, purchases, context);
  scheduleBanking(timeline, banking, context);
  scheduleAssetPurchases(timeline, assets, context);
  scheduleManufacturing(timeline, operations, context);
  console.log(`Running ${timeline.size} dated steps in date order…`);
  await timeline.run(progress);

  // 4. Work that posts nothing out of order: assets (capitalise, depreciate, dispose), budgets, HR and fleet.
  await seedAssets(context, assets);
  await seedBudgets(context, operations);
  await seedPeople(progress, actors, companyId, people);

  const expected = expectedFromPlan({ masters, sales, purchases, banking, assets, operations, people });
  await writeRunRecord(run.label, { kind, companyName: run.companyName, companyId, scale, seed: seedValue, ids, expected });
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)}s. Verify with: verify-dataset.ts${run.label === "full" ? "" : ` --run=${run.label}`}`);
} finally {
  await closePools();
}
