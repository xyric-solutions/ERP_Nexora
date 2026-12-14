"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const pages = [
  ["purchase-returns", "Product Returns"],
  ["purchase-asset-returns", "Asset Returns"],
  ["purchase-refunds", "Vendor Refunds"],
] as const;

export function PurchaseReturnTabs({ page, onNavigate }: { page: string; onNavigate: (page: string) => void }) {
  return (
    <Tabs value={page} onValueChange={onNavigate}>
      <TabsList className="h-auto overflow-visible" aria-label="Purchase returns and refunds">
        {pages.map(([value, label]) => (
          <TabsTrigger key={value} value={value}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
