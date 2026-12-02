import { describe, expect, it } from "vitest";
import { stockTransferInputSchema, transferAvailabilityQuerySchema, productLookupQuerySchema } from "@nexora/contracts";
import { transferQuantityTotal } from "../../app/features/inventory/model/stock-transfer.js";
import {
  transferFileMediaType,
  transferFileMaxBytes,
} from "../../server/api/src/modules/inventory/transfer-attachments.js";
import { transferSourceEvidence } from "../../server/api/src/modules/inventory/stock-preview.js";

describe("Stock transfer entry", () => {
  it("preserves pre-migration approval evidence while retaining meaningful new context and details", () => {
    const original = {
      id: "transfer",
      notes: "",
      legacy_nullable_field: null,
      lines: [{ product_id: "product", quantity: "1.0000", unit_snapshot: null }],
    };
    const upgraded = {
      ...original,
      from_location_id: null,
      from_project_id: null,
      to_location_id: null,
      to_project_id: null,
      lines: [{ ...original.lines[0], details: "" }],
    };
    expect(transferSourceEvidence(upgraded)).toEqual(original);
    expect(
      transferSourceEvidence({
        ...upgraded,
        from_project_id: "project",
        lines: [{ ...upgraded.lines[0], details: "Handle carefully" }],
      }),
    ).toMatchObject({
      from_project_id: "project",
      lines: [{ details: "Handle carefully" }],
    });
    expect(upgraded.lines[0]!.details).toBe("");
  });
  it("totals fractional quantities exactly and does not display invalid totals as zero", () => {
    expect(transferQuantityTotal(["0.1", "0.2", "1.1250"])).toBe("1.425");
    expect(transferQuantityTotal(["999999999999.9999", "0.0001"])).toBe("1000000000000");
    for (const invalid of ["", "-1", "1e3", "1.00001", "NaN"]) expect(transferQuantityTotal([invalid])).toBe("—");
  });
  it("preserves optional organisation context and details without changing the warehouse requirement", () => {
    const transfer = {
      company_id: "company",
      from_warehouse_id: "from",
      to_warehouse_id: "to",
      transfer_date: "2026-12-01",
      from_location_id: "location",
      from_project_id: "project",
      lines: [{ product_id: "product", quantity: "1", details: "Handle carefully" }],
    };
    expect(stockTransferInputSchema.parse(transfer)).toMatchObject(transfer);
    expect(stockTransferInputSchema.safeParse({ ...transfer, to_warehouse_id: "from" }).success).toBe(false);
    expect(
      stockTransferInputSchema.safeParse({ ...transfer, lines: [{ ...transfer.lines[0], details: "x".repeat(1001) }] })
        .success,
    ).toBe(false);
  });
  it("bounds availability to 100 products and validates the date", () => {
    const query = { company_id: "company", warehouse_id: "warehouse", as_of: "2026-12-01", product_ids: "product" };
    expect(transferAvailabilityQuerySchema.parse(query).product_ids).toEqual(["product"]);
    expect(
      transferAvailabilityQuerySchema.safeParse({
        ...query,
        product_ids: Array.from({ length: 101 }, (_, n) => `p${n}`),
      }).success,
    ).toBe(false);
    expect(transferAvailabilityQuerySchema.safeParse({ ...query, as_of: "2026-02-30" }).success).toBe(false);
    expect(
      productLookupQuerySchema.parse({
        company_id: "company",
        kind: "organization_project",
        surface: "transfers",
        parent_id: "location",
      }).parent_id,
    ).toBe("location");
  });
  it("checks supporting file signatures, content types and sizes", () => {
    expect(transferFileMediaType("slip.pdf", Buffer.from("%PDF-1.7\n%%EOF"))).toBe("application/pdf");
    expect(transferFileMediaType("photo.png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe("image/png");
    expect(transferFileMediaType("photo.jpeg", Buffer.from([255, 216, 255, 224]))).toBe("image/jpeg");
    for (const file of [Buffer.alloc(0), Buffer.from("<script>"), Buffer.alloc(transferFileMaxBytes + 1)]) {
      expect(() => transferFileMediaType("slip.pdf", file)).toThrow();
    }
  });
});
