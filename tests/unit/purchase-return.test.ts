import { describe, expect, it } from "vitest";
import type { PurchaseDocument, PurchaseLine } from "../../packages/contracts/src/index.js";
import { nextPurchaseStep } from "../../app/features/purchasing/model/purchase-workflow.js";
import {
  parseReturnProduct,
  returnableLines,
  returnableQuantity,
  returnLine,
  returnProductOptions,
} from "../../app/features/purchasing/model/purchase-return.js";

const line = (id: string, patch: Partial<PurchaseLine> = {}): PurchaseLine => ({
  id,
  source_line_id: `po-${id}`,
  item_code: id.toUpperCase(),
  product_name: `Product ${id}`,
  description: `Product ${id}`,
  quantity: "5",
  uom: "Each",
  unit_price: "10.00",
  tax_percent: "5",
  ...patch,
});
const bill = {
  id: "bill-1",
  code: "BILL-001",
  kind: "bill",
  lines: [line("a"), line("b", { quantity: "2" }), line("asset", { asset_category_id: "vehicles" })],
  source_consumption: {
    return: {
      lines: [
        { source_line_id: "a", quantity: "1.2500", line_discount: "0", document_discount: "0" },
        { source_line_id: "b", quantity: "2", line_discount: "0", document_discount: "0" },
      ],
      charges: [],
    },
  },
} as unknown as PurchaseDocument;

describe("Purchase return products", () => {
  it("offers only what is billed, not yet returned and not a fixed asset", () => {
    expect(returnableQuantity(bill, bill.lines[0]!)).toBe("3.75");
    expect(returnableLines(bill).map((item) => item.id)).toEqual(["a"]);
    const options = returnProductOptions([bill], null, []);
    expect(options).toEqual([{ value: "bill-1::a", label: "A · Product a — BILL-001 · 3.75 Each" }]);
    expect(parseReturnProduct(options[0]!.value)).toEqual({ bill: "bill-1", line: "a" });
    expect(returnProductOptions([bill], null, [returnLine(bill, bill.lines[0]!)])).toEqual([]);
    expect(returnProductOptions([bill], "another-bill", [])).toEqual([]);
  });
  it("keeps the bill's price and tax and points at the bill line", () => {
    expect(returnLine(bill, bill.lines[0]!)).toMatchObject({
      source_line_id: "a",
      quantity: "3.75",
      unit_price: "10.00",
      tax_percent: "5",
    });
  });
  it("ends the flow at a return without hijacking Bill to Payment", () => {
    expect(nextPurchaseStep("bill")?.kind).toBe("payment");
    expect(nextPurchaseStep("multi_payment")).toBeUndefined();
    expect(nextPurchaseStep("return")).toBeUndefined();
  });
});
