"use client";

import { Button } from "@/components/ui/button";
import { FixedAssetsWorkspace } from "@/features/fixed-assets/views/fixed-assets-workspace";
import { PurchaseReturnTabs } from "../components/purchase-return-tabs";

export const isPurchaseAssetReturnPage = (page: string) =>
  ["purchase-asset-returns", "purchase-refunds", "purchase-bill-returns"].includes(page);

export function PurchaseAssetReturnsWorkspace({
  page,
  recordRef,
  onNavigate,
  onDirtyChange,
}: {
  page: string;
  recordRef?: string;
  onNavigate: (module: string, page: string, reference?: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const refund = page === "purchase-refunds";
  const billId = page === "purchase-bill-returns" ? recordRef : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PurchaseReturnTabs
          page={refund ? "purchase-refunds" : "purchase-asset-returns"}
          onNavigate={(target) => onNavigate("purchases", target)}
        />
        {billId && (
          <Button variant="outline" onClick={() => onNavigate("purchases", "add-purchase-bill", billId)}>
            Back to Purchase Bill
          </Button>
        )}
      </div>
      <FixedAssetsWorkspace
        page={refund ? "asset-refund" : "asset-return"}
        recordRef={billId ? undefined : recordRef}
        purchaseContext
        purchaseBillId={billId}
        onNavigate={onNavigate}
        onDirtyChange={onDirtyChange}
      />
    </div>
  );
}
