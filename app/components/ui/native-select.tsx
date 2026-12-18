import type { ComponentProps } from "react";
import { cn } from "cn";

/** Native values, validation, events and keyboard selection with shared geometry. */
export function NativeSelect({ className, multiple, size, ...props }: ComponentProps<"select">) {
  const list = multiple || (size !== undefined && size > 1);
  return (
    <select
      data-slot="native-select"
      multiple={multiple}
      size={size}
      className={cn(
        "w-full min-w-0 rounded-md border border-input bg-card px-3 text-base max-md:text-base! text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground aria-invalid:border-destructive md:text-sm",
        list
          ? "min-h-(--nx-control-height) py-2"
          : "relative block h-(--nx-control-height) content-center truncate py-0 [&_option]:whitespace-normal [&_option]:wrap-anywhere",
        className,
        !list && "pr-8",
      )}
      {...props}
    />
  );
}
