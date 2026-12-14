"use client";
import { useEffect, useRef, useState } from "react";
import { supplierMailingAddress, type AssetEventInput, type AssetOptions, type FixedAsset } from "@nexora/contracts";
import { useSession } from "@/lib/session/session-provider";
import { NO_VENDOR } from "../model/vendor-return";

export interface VendorDraft {
  input: AssetEventInput;
  key: string;
}
export interface VendorDocumentProps {
  company: string;
  options: AssetOptions;
  /** Loaded register assets; only used to name vendors that are no longer active. */
  assets: FixedAsset[];
  busy: boolean;
  onCancel: () => void;
  /** Saves one draft per line; `onSaved` reports each stored line so a retry never repeats it. */
  onSave: (drafts: VendorDraft[], onSaved: (assetId: string) => void) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

/** Idempotency keys that stay the same on retry and change when the form changes. */
export function useDraftKeys(onDirtyChange?: (dirty: boolean) => void) {
  const keys = useRef(new Map<string, string>());
  return {
    keyFor(id: string) {
      const key = keys.current.get(id) ?? crypto.randomUUID();
      keys.current.set(id, key);
      return key;
    },
    touch() {
      keys.current.clear();
      onDirtyChange?.(true);
    },
  };
}

export function draftError(error: unknown) {
  if (error instanceof Error && "issues" in error) return "Complete the required fields and check the amounts.";
  return error instanceof Error ? error.message : "The draft could not be saved.";
}

/** Vendor master address, when the user may read vendors. */
export function useVendorAddress(company: string, vendor: string, options: AssetOptions) {
  const { api, session } = useSession();
  const allowed = !!session?.user.permissions.includes("procurement.vendor.read"),
    code = options.suppliers.find((row) => row.id === vendor)?.code;
  const [loaded, setLoaded] = useState<{ vendor: string; address: string } | null>(null);
  useEffect(() => {
    if (!allowed || !vendor || vendor === NO_VENDOR || !code) return;
    let cancelled = false;
    api
      .listPurchaseSuppliers("?" + new URLSearchParams({ company_id: company, search: code, limit: "30" }))
      .then((result) => {
        const supplier = result.items.find((item) => item.id === vendor);
        if (!cancelled && supplier) setLoaded({ vendor, address: supplierMailingAddress(supplier) });
      })
      .catch(() => {
        /* The address is informational; the form works without it. */
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, api, code, company, vendor]);
  return loaded?.vendor === vendor ? loaded.address : "";
}
