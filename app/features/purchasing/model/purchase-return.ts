import { scaled, type PurchaseDocument, type PurchaseLine } from "@nexora/contracts";

const quantityText = (units: bigint) => {
  const fraction = (units % 10000n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${units / 10000n}${fraction ? `.${fraction}` : ""}`;
};

/** Billed quantity not yet on an approved return of the same bill. */
export function returnableQuantity(bill: PurchaseDocument, line: PurchaseLine): string {
  const returned = (bill.source_consumption?.return?.lines ?? [])
    .filter((item) => item.source_line_id === line.id)
    .reduce((sum, item) => sum + scaled(item.quantity, 4), 0n);
  const remaining = scaled(line.quantity, 4) - returned;
  return quantityText(remaining > 0n ? remaining : 0n);
}

/** Fixed assets go back through Asset Returns, which also retires the asset record. */
export const returnableLines = (bill: PurchaseDocument) =>
  bill.lines.filter((line) => line.id && !line.asset_category_id && returnableQuantity(bill, line) !== "0");

/** A return line keeps the bill's product, price, tax and unit; only the quantity is the user's. */
export function returnLine(bill: PurchaseDocument, line: PurchaseLine): PurchaseLine {
  return {
    id: `line-${crypto.randomUUID()}`,
    source_line_id: line.id ?? null,
    item_code: line.item_code,
    product_id: line.product_id,
    product_name: line.product_name,
    description: line.description,
    quantity: returnableQuantity(bill, line),
    uom: line.uom,
    unit_price: line.unit_price,
    tax_percent: line.tax_percent,
    ...(line.unit_id ? { unit_id: line.unit_id } : {}),
    ...(line.tax_definition_id ? { tax_definition_id: line.tax_definition_id } : {}),
    ...(line.nominal_account_id ? { nominal_account_id: line.nominal_account_id } : {}),
    ...(line.dimensions ? { dimensions: line.dimensions } : {}),
    ...(line.budget_period_id ? { budget_period_id: line.budget_period_id } : {}),
  };
}

const separator = "::";
/** Products of the chosen bill, or of every loaded vendor bill until one is chosen. */
export function returnProductOptions(
  bills: readonly PurchaseDocument[],
  sourceId: string | null,
  lines: readonly PurchaseLine[],
) {
  return bills
    .filter((bill) => bill.kind === "bill" && (!sourceId || bill.id === sourceId))
    .flatMap((bill) =>
      returnableLines(bill)
        .filter((line) => !lines.some((item) => item.source_line_id === line.id))
        .map((line) => ({
          value: `${bill.id}${separator}${line.id}`,
          label: `${[line.item_code, line.product_name || line.description].filter(Boolean).join(" · ")} — ${bill.code} · ${returnableQuantity(bill, line)} ${line.uom}`,
        })),
    );
}
export function parseReturnProduct(value: string) {
  const at = value.indexOf(separator);
  return at < 0 ? null : { bill: value.slice(0, at), line: value.slice(at + separator.length) };
}
