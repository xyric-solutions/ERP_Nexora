import type { ComponentProps } from "react";
import { cn } from "cn";

/** Presentation only. Domain rows, headers, events and pagination stay with callers. */
export function Table({
  className,
  presentation = "records",
  ...props
}: ComponentProps<"table"> & { presentation?: "records" | "document" }) {
  return (
    <table
      data-slot="table"
      className={cn(
        presentation === "records" &&
          "w-full border-collapse text-left text-record text-foreground [&_th]:bg-muted [&_th]:border-b [&_th]:border-border [&_th]:px-3 [&_th]:py-3 [&_th]:text-xs [&_th]:font-semibold [&_th]:normal-case [&_th]:tracking-normal [&_th]:text-muted-foreground [&_td]:h-(--nx-row-height) [&_td]:border-b [&_td]:border-border [&_td]:px-3 [&_td]:py-(--nx-table-cell-y) [&_td]:text-record [&_td]:align-middle [&_td_small]:text-xs [&_tbody_tr:last-child_td]:border-b-0 [&:has(input:not([type=checkbox]))_td]:px-2 [&:has(input:not([type=checkbox]))_td]:py-2 [&:has(select)_td]:px-2 [&:has(select)_td]:py-2",
        className,
      )}
      {...props}
    />
  );
}
