import type { AssetEvent, AssetOptions, AssetSources, AssetWorkspace, FixedAsset } from "@nexora/contracts";

/** Assets bought by direct bank payment can have no vendor on record. */
export const NO_VENDOR = "none";
export const DIRECT_PURCHASE = "direct";

/** Minor units for a company-precision amount, or null while the text is not a valid amount. */
export function minorUnits(value: string, places: number): bigint | null {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > places) return null;
  return BigInt(match[1]! + fraction.padEnd(places, "0"));
}
export function amountText(value: bigint, places: number) {
  const digits = (value < 0n ? -value : value).toString().padStart(places + 1, "0"),
    whole = places ? digits.slice(0, -places) : digits;
  return `${value < 0n ? "-" : ""}${whole}${places ? `.${digits.slice(-places)}` : ""}`;
}
/** Null when any amount is invalid, so a total is never shown for a half-typed value. */
export function sumAmounts(values: string[], places: number): bigint | null {
  let sum = 0n;
  for (const value of values) {
    const amount = minorUnits(value, places);
    if (amount === null) return null;
    sum += amount;
  }
  return sum;
}

export const purchaseKey = (asset: Pick<FixedAsset, "purchase_reference">) =>
  asset.purchase_reference ?? DIRECT_PURCHASE;
export const returnable = (asset: Pick<FixedAsset, "status">) => !["returned", "disposed"].includes(asset.status);

export interface ReturnCredit {
  event_id: string;
  code: string;
  date: string;
  asset: FixedAsset;
  credit_reference: string;
  amount: bigint;
  open: bigint;
}
/** One row per posted asset return, less the refunds already posted against it. */
export function returnCredits(
  assets: FixedAsset[],
  returns: AssetEvent[],
  refunds: AssetEvent[],
  places: number,
): ReturnCredit[] {
  return returns.flatMap((event) => {
    const asset = assets.find((item) => item.id === event.asset_id);
    if (!asset || event.state !== "posted" || event.input.type !== "return") return [];
    const amount = minorUnits(event.preview.amount, places) ?? 0n,
      refunded = refunds.reduce(
        (sum, refund) =>
          refund.state === "posted" && refund.input.type === "refund" && refund.input.return_event_id === event.id
            ? sum + (minorUnits(refund.input.amount, places) ?? 0n)
            : sum,
        0n,
      );
    return [
      {
        event_id: event.id,
        code: event.code,
        date: event.date,
        asset,
        credit_reference: event.input.credit_note_reference,
        amount,
        open: amount > refunded ? amount - refunded : 0n,
      },
    ];
  });
}

export interface VendorReturnApi {
  getFixedAssetWorkspace(query: string): Promise<AssetWorkspace>;
  getFixedAssetSources(query: string): Promise<AssetSources>;
}
const PAGE = 100;
/** Every asset (and matching event) of one vendor, across all register pages. */
export async function loadVendorAssets(
  api: Pick<VendorReturnApi, "getFixedAssetWorkspace">,
  company: string,
  vendor: string,
  filters: Record<string, string> = {},
) {
  const assets: FixedAsset[] = [],
    events: AssetEvent[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await api.getFixedAssetWorkspace(
      "?" +
        new URLSearchParams({
          company_id: company,
          limit: String(PAGE),
          offset: String(offset),
          ...(vendor === NO_VENDOR ? {} : { supplier_id: vendor }),
          ...filters,
        }),
    );
    assets.push(...page.assets.items);
    if (filters.event_type) events.push(...page.events);
    if (page.assets.next_offset === null && (!filters.event_type || page.events.length < PAGE)) break;
  }
  // The register has no "no vendor" filter, so those assets are picked out here.
  const own = vendor === NO_VENDOR ? assets.filter((asset) => !asset.supplier_id) : assets;
  return { assets: own, events };
}

/** Active vendors plus any vendor that already owns an asset, plus "no vendor". */
export function vendorChoices(options: Pick<AssetOptions, "suppliers">, assets: FixedAsset[]) {
  const choices = new Map(options.suppliers.map((row) => [row.id, `${row.code} · ${row.name}`]));
  for (const asset of assets)
    if (asset.supplier_id && !choices.has(asset.supplier_id))
      choices.set(asset.supplier_id, asset.supplier_name ?? "Saved vendor");
  return [
    ...[...choices].map(([value, label]) => ({ value, label })),
    { value: NO_VENDOR, label: "No vendor recorded (direct bank purchase)" },
  ];
}
