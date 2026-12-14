import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import { setupSubledgerFixture, subledgerActor, subledgerPermissions } from "./subledger-fixture.js";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { SourceProcurementRepository } from "../../server/api/src/modules/procurement/source-repository.js";
import { SourceInventoryRepository } from "../../server/api/src/modules/inventory/source-repository.js";
import { SourceStockRepository } from "../../server/api/src/modules/inventory/stock-repository.js";
import { SourceReferenceMasterRepository } from "../../server/api/src/modules/master-data/source-repository.js";
import {
  salesDocumentInputSchema,
  salesQuerySchema,
  savePurchaseRequestSchema,
  productInputSchema,
  warehouseInputSchema,
  stockTransferInputSchema,
  stockMovementInputSchema,
  stockQuerySchema,
  purchaseQuerySchema,
  inventoryDirectoryQuerySchema,
  stockLookupQuerySchema,
} from "../../packages/contracts/src/index.js";

const key = () => randomUUID();
const permissions = [
  ...subledgerPermissions,
  "sales.document.read",
  "sales.document.create",
  "sales.document.approve",
  "procurement.document.read",
  "procurement.document.create",
  "procurement.document.action",
  "procurement.document.submit",
  "procurement.document.approve",
  "inventory.item.read",
  "inventory.item.create",
  "inventory.bin.create",
  "inventory.bin.read",
  "inventory.stock.read",
  "inventory.stock.manage",
  "master_data.project.manage",
  "master_data.location.manage",
];
const actor = (user = "r06.maker") => {
  const context = subledgerActor(user);
  return { ...context, actor: { ...context.actor, permissions } };
};
describe("Retained operational draft deletion", () => {
  let db: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let fixture: Awaited<ReturnType<typeof setupSubledgerFixture>>;
  let sales: SourceSalesRepository,
    purchases: SourceProcurementRepository,
    inventory: SourceInventoryRepository,
    stock: SourceStockRepository;
  let product: string, project: string, location: string, customer: string, from: string, to: string;
  beforeAll(async () => {
    db = await createDisposableSourceDatabase(
      process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL ?? "postgresql://nexora@127.0.0.1:55433/nexora_source_test",
    );
    fixture = await setupSubledgerFixture(db.pool, undefined, "USD");
    for (const policy of ["r06-uat-policy-maker", "r06-uat-policy-checker"]) {
      await db.pool.query(
        "insert into security_role_permission_grant(tenant_id,role_policy_id,permission_key,field_allow_mode) select $1,$2,p,'all' from unnest($3::text[])p on conflict do nothing",
        [fixture.tenant, policy, permissions],
      );
      await db.pool.query(
        "insert into security_role_scope_grant(tenant_id,role_policy_id,permission_key,scope_kind,scope_value) select $1,$2,p,'company',$4 from unnest($3::text[])p on conflict do nothing",
        [fixture.tenant, policy, permissions, fixture.company],
      );
    }
    sales = new SourceSalesRepository(db.pool);
    purchases = new SourceProcurementRepository(db.pool);
    inventory = new SourceInventoryRepository(db.pool);
    stock = new SourceStockRepository(db.pool);
    const masters = new SourceReferenceMasterRepository(db.pool);
    project = (
      await masters.create(
        actor(),
        "projects",
        { company_id: fixture.company, name: "Delete test project" },
        key(),
        key(),
      )
    ).record.id;
    location = (
      await masters.create(
        actor(),
        "locations",
        { company_id: fixture.company, name: "Delete test location" },
        key(),
        key(),
      )
    ).record.id;
    customer = (
      await fixture.repository.createParty(
        actor(),
        { company_id: fixture.company, kind: "customer", name: "Delete test customer", default_currency: "USD" },
        key(),
      )
    ).id;
    product = (
      await inventory.save(
        actor(),
        null,
        productInputSchema.parse({
          company_id: fixture.company,
          category_id: "category-fixture-" + fixture.company,
          name: "Delete test product",
          currency: "USD",
          unit: "Each",
        }),
        key(),
        key(),
      )
    ).record.id;
    from = (
      await inventory.saveWarehouse(
        actor(),
        null,
        warehouseInputSchema.parse({ company_id: fixture.company, name: "Delete source warehouse" }),
        key(),
        key(),
      )
    ).record.id;
    to = (
      await inventory.saveWarehouse(
        actor(),
        null,
        warehouseInputSchema.parse({ company_id: fixture.company, name: "Delete destination warehouse" }),
        key(),
        key(),
      )
    ).record.id;
  }, 180000);
  afterAll(async () => {
    await db?.close();
  });
  const deletion = (version: number) => ({
    company_id: fixture.company,
    expected_version: version,
    action: "delete" as const,
    reason: "Explicit isolated draft deletion",
  });
  const salesInput = () =>
    salesDocumentInputSchema.parse({
      company_id: fixture.company,
      kind: "quotation",
      customer_id: customer,
      currency: "USD",
      document_date: "2026-12-01",
      project_id: project,
      location_id: location,
      lines: [{ product_id: product, description: "Draft units", quantity: "1", unit_price: "10" }],
    });
  it("deletes Sales drafts with owner, live authority, version, idempotency and immutable audit", async () => {
    const saved = await sales.save(actor(), null, salesInput(), key(), key());
    const id = saved.record.id;
    await expect(sales.action(actor("r06.checker"), id, deletion(1), key(), key())).rejects.toMatchObject({
      code: "SALES_ACTOR_REQUIRED",
    });
    await expect(sales.action(actor(), id, deletion(2), key(), key())).rejects.toMatchObject({ code: "STALE_VERSION" });
    await expect(
      sales.action({ ...actor(), tenantId: "other-tenant" }, id, deletion(1), key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      sales.action(
        { ...actor(), actor: { ...actor().actor, permissions: ["sales.document.read"] } },
        id,
        deletion(1),
        key(),
        key(),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      sales.action(actor(), id, { ...deletion(1), company_id: "wrong-company" }, key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    const requestKey = key();
    const removed = await sales.action(actor(), id, deletion(1), requestKey, key());
    expect(removed.record.state).toBe("cancelled");
    expect(await sales.action(actor(), id, deletion(1), requestKey, key())).toEqual(removed);
    expect(
      (
        await sales.list(actor(), salesQuerySchema.parse({ company_id: fixture.company, kind: "quotation" }))
      ).items.some((row) => row.id === id),
    ).toBe(false);
    await expect(sales.get(actor(), fixture.company, id)).rejects.toMatchObject({ status: 404 });
    await expect(sales.save(actor(), id, { ...salesInput(), expected_version: 2 }, key(), key())).rejects.toMatchObject(
      { status: 403 },
    );
    expect(
      (
        await db.pool.query("select action from sales_document_audit where document_id=$1 order by version", [id])
      ).rows.map((row) => row.action),
    ).toEqual(["created", "delete"]);
    const approved = await sales.save(actor(), null, salesInput(), key(), key());
    const review = await sales.action(actor(), approved.record.id, { ...deletion(1), action: "approve" }, key(), key());
    await expect(
      sales.action(actor(), review.record.id, deletion(review.record.version), key(), key()),
    ).rejects.toMatchObject({ code: "SALES_STATE_CONFLICT" });
  });
  it("removes Purchase drafts from directories without changing their evidence or cancelling reviewed documents", async () => {
    const input = savePurchaseRequestSchema.parse({
      company_id: fixture.company,
      kind: "request",
      document_date: "2026-12-01",
      currency: "USD",
      lines: [
        {
          product_id: product,
          item_code: "ITEM",
          description: "Requested units",
          uom: "Each",
          quantity: "1",
          unit_price: "0",
          tax_percent: "0",
        },
      ],
    });
    const saved = await purchases.save(actor(), null, input, key(), key());
    const id = saved.record.id;
    await expect(purchases.action(actor(), id, deletion(2), key(), key())).rejects.toMatchObject({
      code: "PURCHASE_VERSION_CONFLICT",
    });
    await expect(
      purchases.action(actor(), id, { ...deletion(1), company_id: "wrong-company" }, key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      purchases.action({ ...actor(), realActorId: "r06.checker" }, id, deletion(1), key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    const requestKey = key();
    const removed = await purchases.action(actor(), id, deletion(1), requestKey, key());
    expect(removed.record.state).toBe("cancelled");
    expect(await purchases.action(actor(), id, deletion(1), requestKey, key())).toEqual(removed);
    expect(
      (await purchases.list(actor(), purchaseQuerySchema.parse({ company_id: fixture.company }))).items.some(
        (row) => row.id === id,
      ),
    ).toBe(false);
    await expect(purchases.get(actor(), fixture.company, id)).rejects.toMatchObject({ status: 404 });
    await expect(
      purchases.action(actor(), id, { ...deletion(2), action: "submit" }, key(), key()),
    ).rejects.toMatchObject({ code: "PURCHASE_STATE_CONFLICT" });
    await expect(purchases.save(actor(), id, { ...input, expected_version: 2 }, key(), key())).rejects.toMatchObject({
      code: "PURCHASE_NOT_EDITABLE",
    });
    expect(
      (
        await db.pool.query("select action from procurement_change where entity_id=$1 order by record_version", [id])
      ).rows.map((row) => row.action),
    ).toEqual(["created", "delete"]);
  });
  it("releases a deleted Stock draft source so its retained transfer can then be deleted safely", async () => {
    const input = stockTransferInputSchema.parse({
      company_id: fixture.company,
      from_warehouse_id: from,
      to_warehouse_id: to,
      transfer_date: "2026-12-01",
      lines: [{ product_id: product, quantity: "1" }],
    });
    const transfer = (await inventory.saveTransfer(actor(), null, input, key(), key())).record;
    const movementInput = stockMovementInputSchema.parse({
      company_id: fixture.company,
      kind: "transfer",
      source_id: transfer.id,
      date: "2026-12-01",
      reason: "Isolated transfer draft",
    });
    const movement = await stock.create(actor(), movementInput, key(), key());
    const deleteInput = { company_id: fixture.company, expected_version: 1, reason: "Remove unused transfer draft" };
    await expect(inventory.deleteTransfer(actor(), transfer.id, deleteInput, key(), key())).rejects.toMatchObject({
      code: "TRANSFER_DOCUMENT_LINKED",
    });
    await expect(stock.action(actor("r06.checker"), movement.id, deletion(1), key(), key())).rejects.toMatchObject({
      code: "STOCK_MAKER_REQUIRED",
    });
    await expect(stock.action(actor(), movement.id, deletion(2), key(), key())).rejects.toMatchObject({
      code: "STALE_VERSION",
    });
    await expect(
      stock.action(actor(), movement.id, { ...deletion(1), company_id: "wrong-company" }, key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    const requestKey = key();
    const removed = await stock.action(actor(), movement.id, deletion(1), requestKey, key());
    expect(removed.state).toBe("cancelled");
    expect(await stock.action(actor(), movement.id, deletion(1), requestKey, key())).toEqual(removed);
    expect(
      (
        await stock.workspace(actor(), stockQuerySchema.parse({ company_id: fixture.company, as_of: "2026-12-04" }))
      ).operations.some((row) => row.id === movement.id),
    ).toBe(false);
    await expect(stock.get(actor(), fixture.company, movement.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      stock.action(actor(), movement.id, { ...deletion(2), action: "submit" }, key(), key()),
    ).rejects.toMatchObject({ code: "STOCK_STATE_CONFLICT" });
    const replacement = await stock.create(actor(), movementInput, key(), key());
    expect(replacement.id).not.toBe(movement.id);
    await stock.action(actor(), replacement.id, deletion(1), key(), key());
    await expect(
      inventory.deleteTransfer(actor("r06.checker"), transfer.id, deleteInput, key(), key()),
    ).rejects.toMatchObject({ code: "TRANSFER_MAKER_REQUIRED" });
    await expect(
      inventory.deleteTransfer(actor(), transfer.id, { ...deleteInput, expected_version: 2 }, key(), key()),
    ).rejects.toMatchObject({ code: "TRANSFER_VERSION_CONFLICT" });
    const transferKey = key();
    const direct = await db.pool.connect();
    try {
      await direct.query("begin");
      await direct.query("select set_config('nexora.user_id', 'r06.maker', true)");
      await direct.query(
        "update inventory_transfer set deleted_at=now(),deleted_by='r06.maker',delete_reason=$2,row_version=row_version+1,updated_by='r06.maker' where id=$1",
        [transfer.id, deleteInput.reason],
      );
      await expect(direct.query("set constraints inventory_transfer_deletion_evidence immediate")).rejects.toThrow(
        "Draft deletion requires its matching audit evidence",
      );
    } finally {
      await direct.query("rollback");
      direct.release();
    }
    await expect(
      inventory.deleteTransfer({ ...actor(), realActorId: "r06.checker" }, transfer.id, deleteInput, key(), key()),
    ).rejects.toMatchObject({ status: 403 });
    const deleted = await inventory.deleteTransfer(actor(), transfer.id, deleteInput, transferKey, key());
    expect(await inventory.deleteTransfer(actor(), transfer.id, deleteInput, transferKey, key())).toEqual(deleted);
    await expect(
      inventory.deleteTransfer(
        actor(),
        transfer.id,
        { ...deleteInput, reason: "Changed retry reason" },
        transferKey,
        key(),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(
      (
        await inventory.transfers(actor(), inventoryDirectoryQuerySchema.parse({ company_id: fixture.company }))
      ).items.some((row) => row.id === transfer.id),
    ).toBe(false);
    expect(
      (
        await stock.lookups(actor(), stockLookupQuerySchema.parse({ company_id: fixture.company, kind: "transfer" }))
      ).items.some((row) => row.id === transfer.id),
    ).toBe(false);
    await expect(inventory.getTransfer(actor(), fixture.company, transfer.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      inventory.saveTransfer(actor(), transfer.id, { ...input, expected_version: 2 }, key(), key()),
    ).rejects.toMatchObject({ status: 404 });
    await expect(stock.create(actor(), movementInput, key(), key())).rejects.toThrow();
    expect(
      (await db.pool.query("select count(*)::int n from inventory_transfer_line where transfer_id=$1", [transfer.id]))
        .rows[0].n,
    ).toBe(1);
    await expect(
      db.pool.query("update inventory_transfer set deleted_at=null,row_version=row_version+1 where id=$1", [
        transfer.id,
      ]),
    ).rejects.toThrow();
    expect(
      (
        await db.pool.query("select count(*)::int n from journal_entry where tenant_id=$1 and company_id=$2", [
          fixture.tenant,
          fixture.company,
        ])
      ).rows[0].n,
    ).toBe(0);
  });
});
