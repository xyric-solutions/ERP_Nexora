"use client";

import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

export interface TransactionCurrencyOption {
  code: string;
  name?: string;
}

/** Currency presentation only; each workflow owns selection and authority. */
export function TransactionCurrencyField({
  id,
  value,
  options = [],
  onChange,
  disabled = false,
  loading = false,
  required = true,
  hint,
  className,
}: {
  id: string;
  value: string;
  options?: readonly TransactionCurrencyOption[];
  onChange?: (currency: string) => void;
  disabled?: boolean;
  loading?: boolean;
  required?: boolean;
  hint?: string;
  className?: string;
}) {
  const choices = value && !options.some((item) => item.code === value) ? [{ code: value }, ...options] : options;
  return (
    <div className={cn("grid min-w-0 gap-1", className)}>
      <Label htmlFor={id}>Currency{required ? " *" : ""}</Label>
      <NativeSelect
        id={id}
        aria-label="Currency"
        value={value}
        required={required}
        disabled={disabled || loading || !onChange}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange?.(event.target.value)}
      >
        <option value="">{loading ? "Loading currencies…" : "Select currency"}</option>
        {choices.map((item) => (
          <option key={item.code} value={item.code}>
            {item.name ? `${item.code} · ${item.name}` : item.code}
          </option>
        ))}
      </NativeSelect>
      {hint ? (
        <p id={`${id}-hint`} className="m-0 text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
