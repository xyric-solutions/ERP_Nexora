import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { PoolClient } from "pg";
import type { ObjectStorage } from "@nexora/domain";
import { transferAttachmentSchema, transferAttachmentDirectorySchema } from "@nexora/contracts";
import type { InventoryContext } from "./source-repository.js";
import { InventoryError } from "./errors.js";
import { companyAuthoritySql } from "../security/company-authority.js";
import { operationalAudit } from "../shared/operational-transaction.js";

export const transferFileMaxBytes = 10 * 1024 * 1024;
const projection = "id,transfer_id,file_name,content_type,size_bytes,checksum_sha256,created_by,created_at::text";
type Transaction = <T>(
  context: InventoryContext,
  company: string,
  write: boolean,
  work: (client: PoolClient) => Promise<T>,
  permission?: string,
) => Promise<T>;
function reject(message: string, code: string, status = 409): never {
  throw new InventoryError(status, code, message);
}
export function transferFileMediaType(name: string, body: Buffer) {
  if (!body.length || body.length > transferFileMaxBytes)
    reject("Choose a non-empty document of at most 10 MB.", "TRANSFER_FILE_SIZE_INVALID", 413);
  const extension = name.split(".").at(-1)?.toLowerCase();
  if (extension === "pdf" && body.subarray(0, 5).equals(Buffer.from("%PDF-"))) return "application/pdf" as const;
  if (extension === "png" && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png" as const;
  if ((extension === "jpg" || extension === "jpeg") && body.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return "image/jpeg" as const;
  reject("Choose a PDF, PNG or JPEG whose contents match its file type.", "TRANSFER_FILE_TYPE_INVALID", 415);
}
export class TransferAttachmentService {
  constructor(
    private readonly transaction: Transaction,
    private readonly storage?: ObjectStorage,
  ) {}
  private async requireTransfer(
    client: PoolClient,
    context: InventoryContext,
    company: string,
    transfer: string,
    write = false,
  ) {
    const row = await client.query(
      "select id from inventory_transfer where tenant_id=$1 and company_id=$2 and id=$3 and deleted_at is null" +
        (write ? " for update" : ""),
      [context.tenantId, company, transfer],
    );
    if (!row.rowCount) reject("The stock transfer is unavailable in this company.", "TRANSFER_NOT_FOUND", 404);
    if (write) {
      if (
        !context.actor.permissions.includes("inventory.stock.read") ||
        !(
          await client.query(companyAuthoritySql, [
            context.tenantId,
            context.actor.userId,
            company,
            "inventory.stock.read",
          ])
        ).rowCount
      )
        reject("Stock access is required to attach transfer documents.", "PERMISSION_DENIED", 403);
      const state = await client.query(
        "select 1 from inventory_stock_operation where tenant_id=$1 and company_id=$2 and kind='transfer' and payload->>'source_id'=$3 and state in ('submitted','approved','posted','reversed') limit 1",
        [context.tenantId, company, transfer],
      );
      if (state.rowCount)
        reject("Supporting documents can be added while the transfer is a draft.", "TRANSFER_NOT_EDITABLE");
    }
  }
  list(context: InventoryContext, company: string, transfer: string) {
    return this.transaction(
      context,
      company,
      false,
      async (client) => {
        await this.requireTransfer(client, context, company, transfer);
        const rows = await client.query(
          `select ${projection} from inventory_transfer_attachment where tenant_id=$1 and company_id=$2 and transfer_id=$3 order by created_at,id limit 20`,
          [context.tenantId, company, transfer],
        );
        return transferAttachmentDirectorySchema.parse({ items: rows.rows });
      },
      "inventory.stock.read",
    );
  }
  async upload(
    context: InventoryContext,
    company: string,
    transfer: string,
    file: { fileName: string; body: Buffer },
    key: string,
    correlation: string,
  ) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/.test(key))
      reject("A valid request key is required.", "INVALID_IDEMPOTENCY_KEY", 400);
    const storage = this.storage;
    if (!storage) reject("Transfer document storage is not configured.", "TRANSFER_STORAGE_UNAVAILABLE", 503);
    const contentType = transferFileMediaType(file.fileName, file.body);
    const checksum = createHash("sha256").update(file.body).digest("hex");
    const fileName = [...file.fileName]
      .map((character) =>
        /[\\/]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "_" : character,
      )
      .join("")
      .slice(-255);
    if (!fileName) reject("The file name is required.", "TRANSFER_FILE_NAME_INVALID", 400);
    let objectKey: string | null = null;
    try {
      return await this.transaction(
        context,
        company,
        true,
        async (client) => {
          await this.requireTransfer(client, context, company, transfer, true);
          const replay = await client.query(
            `select ${projection} from inventory_transfer_attachment where tenant_id=$1 and company_id=$2 and created_by=$3 and idempotency_key=$4`,
            [context.tenantId, company, context.actor.userId, key],
          );
          if (replay.rows[0]) {
            const existing = transferAttachmentSchema.parse(replay.rows[0]);
            if (
              existing.transfer_id !== transfer ||
              existing.checksum_sha256 !== checksum ||
              existing.file_name !== fileName
            )
              reject("This request key was used for another document.", "IDEMPOTENCY_CONFLICT");
            return existing;
          }
          const count = await client.query<{ count: number }>(
            "select count(*)::int as count from inventory_transfer_attachment where tenant_id=$1 and company_id=$2 and transfer_id=$3",
            [context.tenantId, company, transfer],
          );
          if (count.rows[0]!.count >= 20)
            reject("A transfer can have at most 20 supporting documents.", "TRANSFER_FILE_LIMIT");
          const id = `transfer-file-${randomUUID()}`;
          objectKey = `inventory/transfers/${encodeURIComponent(context.tenantId)}/${encodeURIComponent(company)}/${id}`;
          await storage.writeBounded(
            {
              objectKey,
              contentType,
              sizeBytes: file.body.length,
              maxBytes: transferFileMaxBytes,
              checksumSha256: checksum,
              timeoutMs: 30000,
            },
            Readable.from(file.body),
          );
          const metadata = {
            id,
            transfer_id: transfer,
            file_name: fileName,
            content_type: contentType,
            size_bytes: file.body.length,
            checksum_sha256: checksum,
            created_by: context.actor.userId,
          };
          const audit = await operationalAudit(client, context, {
            company,
            entity: "inventory_transfer_attachment",
            id,
            action: "inventory.transfer.file_attached",
            before: null,
            after: metadata,
            correlation,
          });
          const row = await client.query(
            `insert into inventory_transfer_attachment(tenant_id,company_id,id,transfer_id,file_name,content_type,size_bytes,checksum_sha256,object_key,created_by,idempotency_key,audit_event_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning ${projection}`,
            [
              context.tenantId,
              company,
              id,
              transfer,
              fileName,
              contentType,
              file.body.length,
              checksum,
              objectKey,
              context.actor.userId,
              key,
              audit,
            ],
          );
          return transferAttachmentSchema.parse(row.rows[0]);
        },
        "inventory.item.create",
      );
    } catch (error) {
      if (objectKey) {
        try {
          await storage.remove(objectKey);
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Transfer document rollback could not clean its object.");
        }
      }
      throw error;
    }
  }
  async content(context: InventoryContext, company: string, transfer: string, id: string) {
    const storage = this.storage;
    if (!storage) reject("Transfer document storage is not configured.", "TRANSFER_STORAGE_UNAVAILABLE", 503);
    const row = await this.transaction(
      context,
      company,
      false,
      async (client) => {
        await this.requireTransfer(client, context, company, transfer);
        const result = await client.query<{
          object_key: string;
          file_name: string;
          content_type: string;
          size_bytes: number;
          checksum_sha256: string;
        }>(
          "select object_key,file_name,content_type,size_bytes,checksum_sha256 from inventory_transfer_attachment where tenant_id=$1 and company_id=$2 and transfer_id=$3 and id=$4",
          [context.tenantId, company, transfer, id],
        );
        if (!result.rows[0]) reject("The supporting document was not found.", "TRANSFER_FILE_NOT_FOUND", 404);
        return result.rows[0];
      },
      "inventory.stock.read",
    );
    const object = await storage.readBounded({
      objectKey: row.object_key,
      maxBytes: transferFileMaxBytes,
      checksumSha256: row.checksum_sha256,
      timeoutMs: 30000,
    });
    return { ...row, body: object.body };
  }
}
