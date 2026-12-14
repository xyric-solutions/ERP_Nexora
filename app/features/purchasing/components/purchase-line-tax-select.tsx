"use client";

import { useState } from "react";
import { purchaseLineSchema, type PurchaseLine, type TaxDefinition } from "@nexora/contracts";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/shared/ui/searchable-select";

type TaxChange = Pick<PurchaseLine, "tax_definition_id" | "tax_snapshot" | "tax_percent">;

export function PurchaseLineTaxSelect({
  line,
  index,
  taxes,
  canReadDefinitions,
  disabled,
  onChange,
  onSearchChange,
}: {
  line: PurchaseLine;
  index: number;
  taxes: TaxDefinition[];
  canReadDefinitions: boolean;
  disabled: boolean;
  onChange: (change: TaxChange) => void;
  onSearchChange: (search: string) => void;
}) {
  const [search, setSearch] = useState("");
  if (!canReadDefinitions)
    return (
      <Input
        aria-label={`Line ${index + 1} tax percent`}
        disabled={disabled || !!line.tax_definition_id}
        inputMode="decimal"
        value={line.tax_percent}
        onChange={(event) => onChange({ tax_percent: event.target.value })}
      />
    );

  const rate = search.trim().replace(/%$/, "").trim();
  const manualRate = purchaseLineSchema.shape.tax_percent.safeParse(rate);
  const currentValue = line.tax_definition_id || (Number(line.tax_percent) ? `manual:${line.tax_percent}` : "none");
  const options = [
    { value: "none", label: "No tax · 0%" },
    ...(!line.tax_definition_id && Number(line.tax_percent)
      ? [{ value: currentValue, label: `Manual tax · ${line.tax_percent}%` }]
      : []),
    ...(manualRate.success && Number(rate) > 0 && currentValue !== `manual:${rate}`
      ? [{ value: `manual:${rate}`, label: `Apply ${rate}% manual tax` }]
      : []),
    ...taxes.map((tax) => ({
      value: tax.id,
      label: `${tax.code} · ${tax.print_label || tax.name} · ${tax.rate}%${tax.print_label && tax.print_label !== tax.name ? ` · ${tax.name}` : ""}`,
    })),
    ...(line.tax_definition_id && !taxes.some((tax) => tax.id === line.tax_definition_id)
      ? [
          {
            value: line.tax_definition_id,
            label: `${line.tax_snapshot?.print_label || line.tax_snapshot?.code || "Saved tax"} · ${line.tax_percent}%`,
          },
        ]
      : []),
  ];
  return (
    <SearchableSelect
      inlineSearch
      label={`Line ${index + 1} tax`}
      value={currentValue}
      options={options}
      placeholder="Search taxes or enter %"
      disabled={disabled}
      search={search}
      onOpenChange={(open) => {
        if (open) onSearchChange(search);
      }}
      onSearchChange={(value) => {
        setSearch(value);
        onSearchChange(value);
      }}
      onValueChange={(value) => {
        const tax = taxes.find((item) => item.id === value);
        if (tax) onChange({ tax_definition_id: tax.id, tax_snapshot: undefined, tax_percent: tax.rate });
        else if (value === "none" || !value || value.startsWith("manual:"))
          onChange({
            tax_definition_id: undefined,
            tax_snapshot: undefined,
            tax_percent: value.startsWith("manual:") ? value.slice("manual:".length) : "0",
          });
      }}
    />
  );
}
