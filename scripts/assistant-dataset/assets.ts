import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { SourceBankPaymentRepository } from "../../server/api/src/modules/banking/payments/source-repository.js";
import { FixedAssetsService } from "../../server/api/src/modules/fixed-assets/service.js";
import type { AccountLookup } from "./accounts.js";
import { corr, type Actors } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import { pool, tenant, tenantQuery } from "./guard.js";
import { eachStep, type MasterIds } from "./masters.js";
import {
  assetCategories,
  assetGainAccount,
  assetImpairmentAccount,
  assetLossAccount,
  disposalDate,
  lastDepreciationMonth,
  type PlannedAssetPurchase,
} from "./plan-assets.js";
import { toMoney } from "./random.js";
import { earlier, stage, type Timeline } from "./timeline.js";

const reason = "Assistant Scale Test fixed assets";

interface Context {
  progress: Checkpoint;
  actors: Actors;
  company_id: string;
  ids: MasterIds;
  account: AccountLookup;
}

/** Asset purchases are bank payments, so they run in the dated timeline. */
export function scheduleAssetPurchases(timeline: Timeline, plan: PlannedAssetPurchase[], ctx: Context) {
  const payments = new SourceBankPaymentRepository(pool);
  const { maker, checker, poster } = ctx.actors;
  for (const purchase of plan)
    timeline.add({
      date: purchase.date,
      stage: stage.document,
      key: `asset:purchase:${purchase.index}`,
      run: async () => {
        const key = (step: string) => scaleKey(`asset-purchase-${purchase.index}`, step);
        const category = assetCategories[purchase.category]!;
        let payment = await payments.create(
          maker,
          contract.createBankPaymentRequestSchema.parse({
            company_id: ctx.company_id,
            bank_account_id: ctx.ids.banks[purchase.bank]!.bankAccountId,
            approver_user_id: ctx.actors.userIds.checker,
            posting_date: purchase.date,
            lines: [
              {
                line_order: 1,
                document_date: purchase.date,
                payment_method: "bank_transfer",
                external_reference: `SCALE-FA-PO-${purchase.index + 1}`,
                nominal_account_id: ctx.account(category.asset).id,
                narration: `${category.name} purchase (${purchase.units.length} item${purchase.units.length === 1 ? "" : "s"})`,
                amount: toMoney(purchase.units.reduce((sum, unit) => sum + unit.cost, 0)),
                dimensions: { project_id: ctx.ids.projects[0]!, location_id: ctx.ids.locations[0]! },
              },
            ],
          }),
          key("create"),
          corr(),
        );
        payment = await payments.submit(maker, payment.id, { expected_version: payment.version }, key("submit"), corr());
        payment = await payments.decide(checker, payment.id, { action: "approve", expected_version: payment.version }, key("approve"), corr());
        payment = await payments.post(poster, payment.id, { expected_version: payment.version }, key("post"), corr());
        assert.equal(payment.state, "posted");
        return payment.id;
      },
    });
}

/**
 * After the timeline: categories, capitalise each purchase line (creator ≠
 * approver ≠ activator), post monthly depreciation in sequence, then scrap the
 * planned disposals.
 */
export async function seedAssets(ctx: Context, plan: PlannedAssetPurchase[]) {
  const fa = new FixedAssetsService(pool);
  const { maker, checker, poster } = ctx.actors;
  const { progress, company_id } = ctx;

  const categories = await eachStep(progress, "assets:category", assetCategories, async (category, index) =>
    (
      await fa.repository.saveCategory(
        maker,
        null,
        contract.assetCategoryInputSchema.parse({
          company_id,
          expected_version: 0,
          name: category.name,
          active: true,
          asset_account_id: ctx.account(category.asset).id,
          accumulated_account_id: ctx.account(category.accumulated).id,
          expense_account_id: ctx.account(category.expense).id,
          gain_account_id: ctx.account(assetGainAccount).id,
          loss_account_id: ctx.account(assetLossAccount).id,
          impairment_account_id: ctx.account(assetImpairmentAccount).id,
          useful_life_months: category.life,
          method: "straight_line",
          annual_rate_percent: Math.round((1200 / category.life) * 100) / 100,
          residual_percent: 0,
          convention: "full_month",
          calculation_basis: "legacy_monthly",
          capitalization_threshold: "0",
        }),
        scaleKey("asset-category", index),
      )
    ).id,
  );

  const assetIds = await eachStep(progress, "assets:capitalise", plan, async (purchase) => {
    const paymentId = earlier<string>(progress, `asset:purchase:${purchase.index}`);
    const sources = await fa.repository.sources(maker, contract.assetQuerySchema.parse({ company_id, limit: 100 }));
    const line = sources.items.find((source) => source.source_id === paymentId);
    assert(line, `No capitalisable source line for asset purchase ${purchase.index}`);
    const category = assetCategories[purchase.category]!;
    const created = await fa.repository.create(
      maker,
      contract.assetCreateSchema.parse({
        company_id,
        category_id: categories[purchase.category],
        source_line_id: line.line_id,
        supplier_id: ctx.ids.suppliers[purchase.supplier],
        reason,
        units: purchase.units.map((unit) => ({
          details: { name: unit.name, serial_number: unit.serial, condition: "new" },
          cost: toMoney(unit.cost),
          residual_value: "0",
          useful_life_months: category.life,
          method: "straight_line",
          annual_rate_percent: Math.round((1200 / category.life) * 100) / 100,
          in_service_date: purchase.date,
          depreciation_start: purchase.depreciationStart,
          assignment: {},
        })),
      }),
      scaleKey(`asset-${purchase.index}`, "create"),
    );
    const ids: string[] = [];
    for (const [position, asset] of created.items.entries()) {
      let current = asset;
      for (const [actor, action] of [[maker, "submit"], [checker, "approve"], [poster, "activate"]] as const)
        current = await fa.repository.action(
          actor,
          current.id,
          { company_id, expected_version: current.version, action, reason },
          scaleKey(`asset-${purchase.index}-${position}`, action),
        );
      assert.equal(current.status, "active");
      ids.push(current.id);
    }
    return ids;
  });

  // One depreciation run per month, in sequence, from the first depreciation month.
  const firstMonth = plan.map((purchase) => purchase.depreciationStart).sort()[0];
  if (firstMonth) {
    const periods = await tenantQuery<{ id: string; period_start: string }>(
      "select id, period_start::text from financial_period where tenant_id=$1 and company_id=$2 and period_start between $3 and $4 order by period_start",
      [tenant, company_id, firstMonth, lastDepreciationMonth],
    );
    // Each month is depreciated in small batches of eligible assets. Batching was the
    // workaround for the 4 KB metadata cap fixed in 38f95ad; it is kept so idempotency
    // keys stay stable across runs.
    const batchSize = 8;
    const batches = periods.flatMap((period) => {
      const eligible = plan.flatMap((purchase) =>
        purchase.depreciationStart <= period.period_start ? assetIds[purchase.index]! : [],
      );
      return Array.from({ length: Math.ceil(eligible.length / batchSize) }, (_, batch) => ({
        period,
        batch,
        assets: eligible.slice(batch * batchSize, (batch + 1) * batchSize),
      }));
    });
    await eachStep(progress, "assets:depreciation", batches, async ({ period, batch, assets }) => {
      const key = (action?: string) => scaleKey(`depreciation-${period.period_start}`, batch, action);
      let run = await fa.depreciation.create(maker, { company_id, period_id: period.id, asset_ids: assets, reason }, key());
      for (const [actor, action] of [[maker, "submit"], [checker, "approve"], [poster, "post"]] as const)
        run = await fa.depreciation.action(actor, run.id, { company_id, expected_version: run.version, action, reason }, key(action));
      return run.id;
    });
  }

  const disposals = plan.flatMap((purchase) =>
    purchase.units.flatMap((unit, position) => (unit.disposed ? [{ purchase: purchase.index, position, unit: unit.index }] : [])),
  );
  await eachStep(progress, "assets:disposal", disposals, async (disposal) => {
    const assetId = assetIds[disposal.purchase]![disposal.position]!;
    const { asset } = await fa.detail(maker, company_id, assetId);
    let event = await fa.lifecycle.create(
      maker,
      contract.assetEventInputSchema.parse({
        company_id,
        asset_id: assetId,
        expected_version: asset.version,
        type: "disposal",
        date: disposalDate,
        kind: "scrap",
        proceeds: "0",
        reason: "Scrapped at end of useful service",
        evidence: [],
      }),
      scaleKey("asset-disposal", disposal.unit),
    );
    for (const [actor, action] of [[maker, "submit"], [checker, "approve"], [poster, "post"]] as const)
      event = await fa.lifecycle.action(actor, event.id, { company_id, expected_version: event.version, action, reason }, scaleKey("asset-disposal", disposal.unit, action));
    return event.id;
  });
  return assetIds;
}
