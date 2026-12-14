import type { ComponentProps, ReactNode } from "react";
import { cn } from "cn";
import { LabeledField } from "./labeled-field";

/** Aligned label/control rows shared by bill, payment, return and refund entry. */
export function AlignedField({ className, labelClassName, ...props }: ComponentProps<typeof LabeledField>) {
  return (
    <LabeledField
      {...props}
      className={cn("sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3", className)}
      labelClassName={cn("sm:leading-snug", labelClassName)}
    />
  );
}

/** Same alignment for a control that names itself, such as a searchable dropdown. */
export function AlignedRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-x-3">
      <span className="text-sm font-medium">{label}</span>
      {children}
    </div>
  );
}
