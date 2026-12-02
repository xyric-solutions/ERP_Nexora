import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { SourceManufacturingRepository } from "../../server/api/src/modules/manufacturing/source-repository.js";
import { SourceTaxRepository } from "../../server/api/src/modules/finance/taxes/source-repository.js";
import { SourceBudgetRepository } from "../../server/api/src/modules/budget/source-repository.js";
import { BudgetService } from "../../server/api/src/modules/budget/service.js";
import type { AccountLookup } from "./accounts.js";
import { corr, type Actors } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import { pool, tenant, tenantQuery } from "./guard.js";
import { eachStep, type MasterIds, type Repositories } from "./masters.js";
import type { MasterPlan } from "./plan-masters.js";
import type { OperationsPlan } from "./plan-operations.js";
import { toMoney } from "./random.js";
import { earlier, stage, type Timeline } from "./timeline.js";
import { calendar } from "./volumes.js";

const reason = "Assistant Scale Test operations";

interface Context {
  progress: Checkpoint;
  actors: Actors;
  company_id: string;
  masters: MasterPlan;
  ids: MasterIds;
  repos: Repositories;
  account: AccountLookup;
}

/** Tax definitions and bills of materials: undated masters, created before the timeline. */
export async function seedOperationMasters(ctx: Context, plan: OperationsPlan) {
  const taxes = new SourceTaxRepository(pool);
  const manufacturing = new SourceManufacturingRepository(pool);
  const { maker } = ctx.actors;
  const { company_id } = ctx;
  await eachStep(ctx.progress, "operations:tax", plan.taxes, async (tax, index) =>
    (
      await taxes.save(
        maker,
        {
          company_id,
          name: tax.name,
          tax_type: tax.type,
          rate: tax.rate,
          description: "Scale Test tax definition",
          module: tax.module,
          treatment: tax.treatment,
          trigger: tax.trigger,
          account_id: ctx.account(tax.account).id,
          effective_date: calendar.firstDate,
          status: "active",
          reason,
        } as Parameters<SourceTaxRepository["save"]>[1],
        scaleKey("tax", index),
      )
    ).id,
  );
  await eachStep(ctx.progress, "operations:bom", plan.boms, async (bom, index) =>
    (
      await manufacturing.saveBom(
        maker,
        null,
        contract.bomInputSchema.parse({
          company_id,
          product_id: ctx.ids.products[bom.product],
          output_quantity: "1",
          // Each material is issued from its own warehouse, which the approved recipe preserves.
          lines: bom.components.map((component) => ({
            product_id: ctx.ids.products[component.product],
            quantity: String(component.quantity),
            warehouse_id: ctx.ids.warehouses[ctx.masters.products[component.product]!.warehouse],
          })),
        }),
        scaleKey("bom", index),
        corr(),
      )
    ).record.id,
  );
}

/** Production plans, manufacturing orders and their stock movements run in date order. */
export function scheduleManufacturing(timeline: Timeline, plan: OperationsPlan, ctx: Context) {
  const manufacturing = new SourceManufacturingRepository(pool);
  const { maker } = ctx.actors;
  const { company_id } = ctx;
  const warehouse = (product: number) => ctx.ids.warehouses[ctx.masters.products[product]!.warehouse]!;

  for (const production of plan.productionPlans)
    timeline.add({
      date: production.date,
      stage: stage.document,
      key: `mfg:plan:${production.index}`,
      run: async () => {
        const saved = await manufacturing.savePlan(
          maker,
          null,
          contract.productionPlanInputSchema.parse({ company_id, product_id: ctx.ids.products[production.product], planned_quantity: String(production.quantity) }),
          scaleKey("production-plan", production.index),
          corr(),
        );
        return { id: saved.record.id, version: saved.record.version };
      },
    });

  for (const order of plan.orders) {
    timeline.add({
      date: order.date,
      stage: stage.derived,
      key: `mfg:order:${order.index}`,
      run: async () => {
        const key = (step: string) => scaleKey(`mfg-order-${order.index}`, step);
        let saved: { id: string; version: number };
        if (order.plan !== null) {
          const source = earlier<{ id: string; version: number }>(ctx.progress, `mfg:plan:${order.plan}`);
          const converted = await manufacturing.convertPlan(maker, source.id, { company_id, expected_version: source.version, order_date: order.date }, key("convert"), corr());
          saved = { id: converted.order.id, version: converted.order.version };
        } else {
          const created = await manufacturing.saveOrder(
            maker,
            null,
            contract.manufacturingOrderInputSchema.parse({ company_id, product_id: ctx.ids.products[order.product], quantity: String(order.quantity), order_date: order.date }),
            key("create"),
            corr(),
          );
          saved = { id: created.record.id, version: created.record.version };
        }
        if (!order.approved) return saved;
        const approved = await manufacturing.action(maker, saved.id, { company_id, expected_version: saved.version, action: "approve" }, key("approve"), corr());
        assert.equal(approved.record.state, "approved");
        return { id: approved.record.id, version: approved.record.version };
      },
    });

    const production = order.production;
    if (!production) continue;
    const bom = plan.boms.find((row) => row.product === order.product)!;
    const runStock = async (input: Record<string, unknown>, key: (step: string) => string) => {
      let movement = await ctx.repos.stock.create(maker, contract.stockMovementInputSchema.parse({ company_id, reason, ...input }), key("create"), corr());
      for (const [role, action] of [["maker", "submit"], ["checker", "approve"], ["poster", "post"]] as const)
        movement = await ctx.repos.stock.action(ctx.actors[role], movement.id, { company_id, expected_version: movement.version, action, reason }, key(action), corr());
      assert.equal(movement.state, "posted");
      return movement.id;
    };
    timeline.add({
      date: production.issueDate,
      stage: stage.stock,
      key: `mfg:issue:${order.index}`,
      run: () =>
        runStock(
          {
            kind: "manufacturing_issue",
            date: production.issueDate,
            source_id: earlier<{ id: string }>(ctx.progress, `mfg:order:${order.index}`).id,
            quantity: String(order.quantity),
            lines: bom.components.map((component) => ({
              product_id: ctx.ids.products[component.product],
              warehouse_id: warehouse(component.product),
              quantity: String(component.quantity * order.quantity),
            })),
          },
          (step) => scaleKey(`mfg-issue-${order.index}`, step),
        ),
    });
    timeline.add({
      date: production.completionDate,
      stage: stage.stock,
      key: `mfg:completion:${order.index}`,
      run: () =>
        runStock(
          {
            kind: "manufacturing_completion",
            date: production.completionDate,
            source_id: earlier<string>(ctx.progress, `mfg:issue:${order.index}`),
            quantity: String(order.quantity),
            warehouse_id: warehouse(order.product),
          },
          (step) => scaleKey(`mfg-completion-${order.index}`, step),
        ),
    });
  }
}

/** Budget plans with approved baseline versions (after the timeline; budgets post nothing). */
export async function seedBudgets(ctx: Context, plan: OperationsPlan) {
  const repository = new SourceBudgetRepository(pool);
  const service = new BudgetService(repository);
  const { maker, checker } = ctx.actors;
  const { company_id } = ctx;
  const calendars = await tenantQuery<{ id: string; year: number }>("select id, year from fiscal_calendar where tenant_id=$1 and company_id=$2", [tenant, company_id]);
  const periods = await tenantQuery<{ id: string; month: string }>(
    "select id, to_char(period_start,'YYYY-MM') as month from financial_period where tenant_id=$1 and company_id=$2",
    [tenant, company_id],
  );
  const periodId = new Map(periods.map((period) => [period.month, period.id]));
  return eachStep(ctx.progress, "operations:budget", plan.budgets, async (budget) => {
    const key = (step: string) => scaleKey(`budget-${budget.index}`, step);
    const calendarId = calendars.find((row) => Number(row.year) === budget.fiscalYear)?.id;
    assert(calendarId, `No fiscal calendar for ${budget.fiscalYear}`);
    const created = await repository.createPlan(maker, contract.budgetPlanInputSchema.parse({ company_id, fiscal_calendar_id: calendarId, name: budget.name, reason }), key("plan"), corr());
    const version = await repository.createVersion(
      maker,
      contract.budgetVersionInputSchema.parse({
        company_id,
        plan_id: created.id,
        name: `${budget.name} — Baseline`,
        kind: "baseline",
        reason,
        lines: budget.lines
          .filter((line) => line.allocations.length)
          .map((line) => ({
            account_id: ctx.account(line.account).id,
            allocations: line.allocations.map((allocation) => ({ period_id: periodId.get(allocation.month)!, amount: toMoney(allocation.amount) })),
          })),
      }),
      key("version"),
      corr(),
    );
    const submitted = await service.governance.action(
      maker,
      version.record.id,
      contract.budgetActionSchema.parse({ company_id, expected_version: version.record.version, action: "submit", reason, approver_id: ctx.actors.userIds.checker }),
      key("submit"),
      corr(),
    );
    await service.governance.action(
      checker,
      version.record.id,
      contract.budgetActionSchema.parse({ company_id, expected_version: submitted.record.version, action: "approve", reason }),
      key("approve"),
      corr(),
    );
    return version.record.id;
  });
}
