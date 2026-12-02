import { randomUUID } from "node:crypto";
import { S3Client, CreateBucketCommand, DeleteBucketCommand } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  stockTransferInputSchema,
  warehouseInputSchema,
  productInputSchema,
  productLookupQuerySchema,
} from "@nexora/contracts";
import { S3ObjectStorage } from "../../packages/domain/src/storage/s3-object-storage.js";
import {
  SourceInventoryRepository,
  type InventoryContext,
} from "../../server/api/src/modules/inventory/source-repository.js";
import { SourceHrRepository } from "../../server/api/src/modules/hr/source-repository.js";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import {
  ensureSourceAuthorizationFixture,
  ensureCompanyCurrencyFixture,
  sourceTestTenantId as tenant,
  sourceTestCompanyId as company,
} from "./source-security-fixture.js";

const bootstrap = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL;
const run = bootstrap ? describe : describe.skip;
const key = () => randomUUID();
const permissions = [
  "inventory.item.read",
  "inventory.item.create",
  "inventory.bin.read",
  "inventory.bin.create",
  "inventory.stock.read",
  "hr.organization.update",
];
const context: InventoryContext = {
  tenantId: tenant,
  actor: {
    tenantId: tenant,
    userId: "r06.maker",
    organizationName: "Transfer tests",
    displayName: "Transfer maker",
    email: "transfer@example.invalid",
    roles: ["inventory_maker"],
    permissions,
    sessionVersion: 1,
  },
};

run("Stock transfer context, details and private supporting files", () => {
  let database: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let inventory: SourceInventoryRepository;
  let from: string,
    to: string,
    product: string,
    location: string,
    project: string,
    otherLocation: string,
    transfer: string;
  const bucket = `nexora-transfer-files-${key()}`;
  const configuration = {
    endpoint: process.env.TEST_S3_ENDPOINT ?? "http://127.0.0.1:59000",
    region: "us-east-1",
    forcePathStyle: true,
  };
  // Existing disposable MinIO test credentials, also used by storage.test.ts.
  const credentials = { accessKeyId: "nexora-test", secretAccessKey: "nexora-test-secret" };
  const s3 = new S3Client({ ...configuration, credentials });
  const storage = new S3ObjectStorage({ ...configuration, bucket, ...credentials });
  let bucketCreated = false;
  const input = () =>
    stockTransferInputSchema.parse({
      company_id: company,
      from_warehouse_id: from,
      to_warehouse_id: to,
      from_location_id: location,
      from_project_id: project,
      to_location_id: otherLocation,
      transfer_date: "2026-12-01",
      reference: "Transfer slip",
      notes: "Project movement",
      lines: [{ product_id: product, quantity: "1.1250", details: "Deliver to stores" }],
    });
  beforeAll(async () => {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    bucketCreated = true;
    database = await createDisposableSourceDatabase(bootstrap!);
    await ensureSourceAuthorizationFixture(database.pool);
    await ensureCompanyCurrencyFixture(database.pool, company, "USD", []);
    for (const permission of permissions.filter((permission) => permission.startsWith("inventory."))) {
      await database.pool.query(
        "insert into security_role_permission_grant(tenant_id,role_policy_id,permission_key,field_allow_mode) values($1,'r06-uat-policy-maker',$2,'all') on conflict do nothing",
        [tenant, permission],
      );
      await database.pool.query(
        "insert into security_role_scope_grant(tenant_id,role_policy_id,permission_key,scope_kind,scope_value) values($1,'r06-uat-policy-maker',$2,'company',$3) on conflict do nothing",
        [tenant, permission, company],
      );
    }
    inventory = new SourceInventoryRepository(database.pool, storage);
    from = (
      await inventory.saveWarehouse(
        context,
        null,
        warehouseInputSchema.parse({ company_id: company, name: "Main warehouse" }),
        key(),
        key(),
      )
    ).record.id;
    to = (
      await inventory.saveWarehouse(
        context,
        null,
        warehouseInputSchema.parse({ company_id: company, name: "Site warehouse" }),
        key(),
        key(),
      )
    ).record.id;
    product = (
      await inventory.save(
        context,
        null,
        productInputSchema.parse({
          company_id: company,
          category_id: `category-fixture-${company}`,
          name: "Transfer goods",
          currency: "USD",
          opening_quantity: "0",
        }),
        key(),
        key(),
      )
    ).record.id;
    const hr = new SourceHrRepository(database.pool);
    const createUnit = async (type: "division" | "branch", parent_id: string, name: string) =>
      (
        await hr.createOrganizationUnit(
          context,
          { company_id: company, parent_id, type, name, code: "AUTO" },
          key(),
          key(),
        )
      ).id;
    location = await createUnit("division", company, "Main location");
    otherLocation = await createUnit("division", company, "Site location");
    project = await createUnit("branch", location, "Construction project");
  }, 180_000);
  afterAll(async () => {
    try {
      if (bucketCreated) {
        for (const object of (await storage.list("inventory/transfers/", { limit: 1000 })).objects)
          await storage.remove(object.objectKey);
        await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
      }
    } finally {
      storage.close();
      s3.destroy();
      await database?.close();
    }
  });
  it("filters projects by location and saves/reloads all source and destination context and details without posting stock", async () => {
    const lookup = (parent_id: string) =>
      inventory.lookups(
        context,
        productLookupQuerySchema.parse({
          company_id: company,
          surface: "transfers",
          kind: "organization_project",
          parent_id,
        }),
      );
    expect((await lookup(location)).items.map((item) => item.id)).toContain(project);
    expect((await lookup(otherLocation)).items.map((item) => item.id)).not.toContain(project);
    const body = input();
    const requestKey = key();
    const saved = await inventory.saveTransfer(context, null, body, requestKey, key());
    transfer = saved.record.id;
    expect(await inventory.saveTransfer(context, null, body, requestKey, key())).toEqual(saved);
    const reloaded = await inventory.getTransfer(context, company, transfer);
    expect(reloaded).toMatchObject({
      from_location_id: location,
      from_project_id: project,
      to_location_id: otherLocation,
      from_project_name: "Construction project",
      posted: false,
      state: "draft",
    });
    expect(reloaded.lines[0]).toMatchObject({ details: "Deliver to stores", quantity: "1.1250" });
    expect((await database.pool.query("select count(*)::int as n from inventory_stock_entry")).rows[0].n).toBe(0);
    expect(
      (
        await inventory.transferAvailability(context, {
          company_id: company,
          warehouse_id: from,
          as_of: "2026-12-01",
          product_ids: [product],
        })
      ).items,
    ).toContainEqual(expect.objectContaining({ product_id: product, quantity: "0" }));
  });
  it("rejects cross-company and mismatched project/location context on both service and database writes", async () => {
    await expect(
      inventory.saveTransfer(context, null, { ...input(), from_location_id: otherLocation }, key(), key()),
    ).rejects.toMatchObject({ code: "PRODUCT_VALIDATION_FAILED" });
    await expect(
      inventory.saveTransfer(context, null, { ...input(), from_project_id: "nexora-r06-uat-branch-two" }, key(), key()),
    ).rejects.toMatchObject({ code: "PRODUCT_VALIDATION_FAILED" });
    await expect(
      database.pool.query(
        "update inventory_transfer set from_location_id=$3,row_version=row_version+1 where tenant_id=$1 and id=$2",
        [tenant, transfer, otherLocation],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      inventory.transferAvailability(
        { ...context, actor: { ...context.actor, permissions: [] } },
        { company_id: company, warehouse_id: from, as_of: "2026-12-01", product_ids: [product] },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("uploads, replays, lists and downloads actual bytes with immutable checksums and audit metadata", async () => {
    const file = { fileName: "../transfer-slip.pdf", body: Buffer.from("%PDF-1.7\nTransfer slip\n%%EOF") };
    const requestKey = key();
    const saved = await inventory.attachments.upload(context, company, transfer, file, requestKey, key());
    expect(saved.file_name).toBe(".._transfer-slip.pdf");
    expect(await inventory.attachments.upload(context, company, transfer, file, requestKey, key())).toEqual(saved);
    expect((await inventory.attachments.list(context, company, transfer)).items).toEqual([saved]);
    const content = await inventory.attachments.content(context, company, transfer, saved.id);
    const chunks: Buffer[] = [];
    for await (const chunk of content.body) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(file.body);
    expect(
      (
        await database.pool.query(
          "select count(*)::int as n from platform_admin_audit_event where tenant_id=$1 and entity_id=$2 and action='inventory.transfer.file_attached'",
          [tenant, saved.id],
        )
      ).rows[0].n,
    ).toBe(1);
    await expect(
      database.pool.query("delete from inventory_transfer_attachment where tenant_id=$1 and id=$2", [tenant, saved.id]),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      inventory.attachments.upload(
        context,
        company,
        transfer,
        { ...file, body: Buffer.from("%PDF-another") },
        requestKey,
        key(),
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
  it("denies invalid files, missing permissions, impersonation and other-company download access", async () => {
    const file = { fileName: "transfer.pdf", body: Buffer.from("%PDF-1.7\n%%EOF") };
    await expect(
      inventory.attachments.upload(
        context,
        company,
        transfer,
        { ...file, body: Buffer.from("<script>") },
        key(),
        key(),
      ),
    ).rejects.toMatchObject({ code: "TRANSFER_FILE_TYPE_INVALID" });
    await expect(
      inventory.attachments.upload(
        { ...context, actor: { ...context.actor, permissions: [] } },
        company,
        transfer,
        file,
        key(),
        key(),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inventory.attachments.upload({ ...context, realActorId: "real-actor" }, company, transfer, file, key(), key()),
    ).rejects.toMatchObject({ code: "IMPERSONATION_RESTRICTED" });
    await expect(inventory.attachments.list(context, "nexora-r06-uat-company-two", transfer)).rejects.toMatchObject({
      status: 403,
    });
    expect((await storage.list("inventory/transfers/", { limit: 1000 })).objects).toHaveLength(1);
  });
  it("removes a newly written object when the database transaction rejects its metadata", async () => {
    await database.pool.query(
      "create function reject_transfer_file_fixture() returns trigger language plpgsql as $$ begin if new.file_name='reject.pdf' then raise exception 'Fixture rollback' using errcode='23514'; end if; return new; end $$",
    );
    await database.pool.query(
      "create trigger reject_transfer_file_fixture before insert on inventory_transfer_attachment for each row execute function reject_transfer_file_fixture()",
    );
    await expect(
      inventory.attachments.upload(
        context,
        company,
        transfer,
        { fileName: "reject.pdf", body: Buffer.from("%PDF-1.7\nRollback\n%%EOF") },
        key(),
        key(),
      ),
    ).rejects.toMatchObject({ code: "PRODUCT_INTEGRITY_CONFLICT" });
    expect((await storage.list("inventory/transfers/", { limit: 1000 })).objects).toHaveLength(1);
    expect((await inventory.attachments.list(context, company, transfer)).items).toHaveLength(1);
  });
});
