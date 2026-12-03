import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { loadConfig } from "../../server/api/src/config.js";
import { SourceReferenceMasterRepository } from "../../server/api/src/modules/master-data/source-repository.js";
import { SourceInventoryRepository } from "../../server/api/src/modules/inventory/source-repository.js";
import { SourceStockRepository } from "../../server/api/src/modules/inventory/stock-repository.js";
import { SourceSubledgerRepository } from "../../server/api/src/modules/finance/subledger/source-repository.js";
import { SourceProcurementRepository } from "../../server/api/src/modules/procurement/source-repository.js";
import { SupplierProfileCrypto } from "../../server/api/src/modules/procurement/supplier-profile-crypto.js";
import { SourceFinanceNominalRepository } from "../../server/api/src/modules/finance/nominals/source-repository.js";
import { SourceFinanceJournalRepository } from "../../server/api/src/modules/finance/journals/source-repository.js";
import { accountCodes, loadAccounts, type AccountLookup } from "./accounts.js";
import { corr, type Actors } from "./actors.js";
import { progress as report, scaleKey, type Checkpoint } from "./checkpoint.js";
import { pool, tenant, tenantQuery } from "./guard.js";
import { firstDataDate, type MasterPlan, type PlannedProduct } from "./plan-masters.js";
import { toMoney } from "./random.js";

const reason = "Assistant Scale Test dataset";

export interface MasterIds {
  projects: string[];
  locations: string[];
  warehouses: string[];
  categories: string[];
  customers: string[];
  suppliers: string[];
  products: string[];
  banks: { bankAccountId: string; ledgerAccountId: string; currency: string }[];
}

export interface Repositories {
  masters: SourceReferenceMasterRepository;
  inventory: SourceInventoryRepository;
  stock: SourceStockRepository;
  subledger: SourceSubledgerRepository;
  procurement: SourceProcurementRepository;
  nominals: SourceFinanceNominalRepository;
  journals: SourceFinanceJournalRepository;
}

export function createRepositories(): Repositories {
  const config = loadConfig();
  const crypto = new SupplierProfileCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion);
  return {
    masters: new SourceReferenceMasterRepository(pool),
    inventory: new SourceInventoryRepository(pool),
    stock: new SourceStockRepository(pool),
    subledger: new SourceSubledgerRepository(pool, undefined, crypto),
    procurement: new SourceProcurementRepository(pool, crypto),
    nominals: new SourceFinanceNominalRepository(pool),
    journals: new SourceFinanceJournalRepository(pool),
  };
}

/** Runs `work` for each item through the checkpoint, reporting progress. */
export async function eachStep<T, R>(
  progress: Checkpoint,
  label: string,
  items: readonly T[],
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const tick = report(label, items.length);
  const results: R[] = [];
  for (const [index, item] of items.entries()) {
    results.push(await progress.step(`${label}:${index}`, () => work(item, index)));
    tick(index + 1);
  }
  return results;
}

async function cashAndBankSection(companyId: string) {
  const rows = await tenantQuery<{ section_id: string; category_id: string }>(
    "select section_id,category_id from finance_nominal_section_policy where tenant_id=$1 and company_id=$2 and section_role='cash_and_bank' and status='active'",
    [tenant, companyId],
  );
  assert.equal(rows.length, 1, "The company has no Cash & Bank section policy");
  return rows[0]!;
}

export async function seedMasters(
  progress: Checkpoint,
  actors: Actors,
  companyId: string,
  plan: MasterPlan,
  repos: Repositories,
): Promise<{ ids: MasterIds; account: AccountLookup }> {
  const { maker, checker } = actors;
  const company_id = companyId;
  const account = await loadAccounts(companyId);

  const projects = await eachStep(progress, "masters:project", plan.projects, async (name, index) =>
    (await repos.masters.create(maker, "projects", { company_id, name }, scaleKey("project", index), corr())).record.id,
  );
  const locations = await eachStep(progress, "masters:location", plan.locations, async (name, index) =>
    (await repos.masters.create(maker, "locations", { company_id, name }, scaleKey("location", index), corr())).record.id,
  );
  const warehouses = await eachStep(progress, "masters:warehouse", plan.warehouses, async (warehouse, index) =>
    (
      await repos.inventory.saveWarehouse(
        maker,
        null,
        contract.warehouseInputSchema.parse({ company_id, name: warehouse.name, location_id: locations[warehouse.location] }),
        scaleKey("warehouse", index),
        corr(),
      )
    ).record.id,
  );
  const categories = await eachStep(progress, "masters:category", plan.categories, async (name, index) =>
    (
      await repos.inventory.categories.save(
        maker,
        null,
        contract.productCategoryInputSchema.parse({ company_id, name, reason }),
        scaleKey("category", index),
        corr(),
      )
    ).record.id,
  );

  const section = await cashAndBankSection(companyId);
  const banks = await eachStep(progress, "masters:bank", plan.banks, async (bank, index) => {
    const created = await repos.nominals.create(
      maker,
      { nominal_kind: "bank", company_id, category_id: section.category_id, section_id: section.section_id, name: bank.name, currency: bank.currency },
      scaleKey("bank", index),
      corr(),
    );
    // A super administrator's bank nominal is activated on creation; anyone else
    // goes through submit (maker) and approve (checker).
    let current = created;
    if (current.state === "draft")
      current = await repos.nominals.submit(maker, created.id, { expected_version: current.version, reason }, scaleKey("bank", index, "submit"), corr());
    if (current.state === "pending_approval")
      current = await repos.nominals.decide(checker, created.id, { expected_version: current.version, action: "approve", reason }, scaleKey("bank", index, "approve"), corr());
    assert.equal(current.state, "active", `Bank nominal ${bank.name} is ${current.state}, not active`);
    assert(created.bank_account_id, `Bank nominal ${bank.name} has no bank account`);
    return { bankAccountId: created.bank_account_id, ledgerAccountId: created.id, currency: bank.currency };
  });

  const customers = await eachStep(progress, "masters:customer", plan.customers, async (customer, index) => {
    const created = await repos.subledger.createCustomerMaster(
      maker,
      contract.customerMasterInputSchema.parse({
        company_id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        address: customer.address,
        tax_id: "",
        status: customer.status,
        default_currency: customer.currency,
        profile: {},
      }),
      scaleKey("customer", index),
    );
    // Finance terms can only be configured for active customers; inactive ones never transact.
    if (customer.status === "active")
      await repos.subledger.configureParty(
      maker,
      created.id,
      { company_id, expected_version: 0, payment_term: null, credit_limit: toMoney(customer.creditLimit), reason },
      scaleKey("customer", index, "configure"),
    );
    return created.id;
  });

  const suppliers = await eachStep(progress, "masters:supplier", plan.suppliers, async (supplier, index) =>
    (
      await repos.procurement.saveSupplier(
        maker,
        null,
        contract.supplierInputSchema.parse({ company_id, name: supplier.name, email: supplier.email, phone: supplier.phone, address: supplier.address }),
        scaleKey("supplier", index),
        corr(),
      )
    ).record.id,
  );

  const productInput = (product: PlannedProduct) =>
    contract.productInputSchema.parse({
      company_id,
      name: product.name,
      type: product.type,
      track_inventory: product.tracked,
      manufacture_enabled: product.manufactureEnabled,
      category_id: categories[product.category],
      unit: product.unit,
      currency: "PKR",
      sale_price: toMoney(product.salePrice),
      cost: toMoney(product.unitCost),
      low_stock_level: String(product.lowStockLevel),
      income_account_id: account(product.incomeAccount).id,
      ...(product.tracked
        ? {
            stock_account_id: account(accountCodes.stock).id,
            expense_account_id: account(accountCodes.costOfSales).id,
            default_warehouse_id: warehouses[product.warehouse],
          }
        : {}),
    });
  const products = await eachStep(progress, "masters:product", plan.products, async (product, index) =>
    (await repos.inventory.save(maker, null, productInput(product), scaleKey("product", index), corr())).record.id,
  );

  await progress.step("masters:stock-policy", async () => {
    await repos.stock.configure(
      maker,
      {
        company_id,
        expected_version: 0,
        receipt_accrual_account_id: account(accountCodes.receiptAccrual).id,
        opening_account_id: account(accountCodes.capital).id,
        wip_account_id: account(accountCodes.wip).id,
        variance_account_id: account(accountCodes.stockVariance).id,
        reason,
      },
      scaleKey("stock", "policy"),
      corr(),
    );
    return true;
  });
  const tracked = plan.products.filter((product) => product.tracked);
  await eachStep(progress, "masters:valuation", tracked, async (product) => {
    await repos.stock.configureValuation(
      maker,
      { company_id, product_id: products[product.index]!, expected_version: 0, method: "weighted_average", reason },
      scaleKey("valuation", product.index),
      corr(),
    );
    return true;
  });

  return {
    ids: { projects, locations, warehouses, categories, customers, suppliers, products, banks },
    account,
  };
}

/** Opening stock (one movement per warehouse, at most 100 lines each) on the first data date. */
export async function seedOpeningStock(progress: Checkpoint, actors: Actors, companyId: string, plan: MasterPlan, ids: MasterIds, repos: Repositories) {
  const opening = plan.products.filter((product) => product.openingQty > 0);
  const batches: PlannedProduct[][] = [];
  for (const warehouse of plan.warehouses.keys()) {
    const lines = opening.filter((product) => product.warehouse === warehouse);
    for (let start = 0; start < lines.length; start += 100) batches.push(lines.slice(start, start + 100));
  }
  await eachStep(progress, "opening:stock", batches, async (lines, index) => {
    let movement = await repos.stock.create(
      actors.maker,
      contract.stockMovementInputSchema.parse({
        company_id: companyId,
        date: firstDataDate,
        reason: "Opening stock for the Scale Test dataset",
        kind: "opening",
        lines: lines.map((product) => ({
          product_id: ids.products[product.index],
          warehouse_id: ids.warehouses[product.warehouse],
          quantity: String(product.openingQty),
          value: toMoney(product.openingQty * product.unitCost),
        })),
      }),
      scaleKey("opening-stock", index),
      corr(),
    );
    for (const [role, action] of [["maker", "submit"], ["checker", "approve"], ["poster", "post"]] as const)
      movement = await repos.stock.action(
        actors[role],
        movement.id,
        { company_id: companyId, expected_version: movement.version, action, reason },
        scaleKey("opening-stock", index, action),
        corr(),
      );
    assert.equal(movement.state, "posted");
    return movement.id;
  });
}

/** Owner capital paid into each base-currency bank on the first data date. */
export async function seedOpeningCapital(progress: Checkpoint, actors: Actors, companyId: string, plan: MasterPlan, ids: MasterIds, account: AccountLookup, repos: Repositories) {
  await progress.step("opening:capital", async () => {
    const funded = plan.banks.filter((bank) => bank.openingCapital > 0);
    const total = funded.reduce((sum, bank) => sum + bank.openingCapital, 0);
    const journal = await repos.journals.create(
      actors.maker,
      contract.createJournalRequestSchema.parse({
        company_id: companyId,
        journal_date: firstDataDate,
        reference_number: "SCALE-OPENING-CAPITAL",
        lines: [
          ...funded.map((bank) => ({
            account_id: ids.banks[bank.index]!.ledgerAccountId,
            description: `Opening capital deposited to ${bank.name}`,
            debit: toMoney(bank.openingCapital),
          })),
          { account_id: account(accountCodes.capital).id, description: "Owner capital introduced", credit: toMoney(total) },
        ],
      }),
      scaleKey("journal", "opening-capital"),
      corr(),
    );
    const submitted = await repos.journals.submit(actors.maker, journal.id, { expected_version: journal.version }, scaleKey("journal", "opening-capital", "submit"), corr());
    await repos.journals.decide(
      actors.checker,
      journal.id,
      contract.decideJournalRequestSchema.parse({ expected_version: submitted.version, action: "post", confirmed: true }),
      scaleKey("journal", "opening-capital", "post"),
      corr(),
    );
    return journal.id;
  });
}
