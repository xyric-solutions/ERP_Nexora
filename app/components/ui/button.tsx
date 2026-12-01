import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm leading-tight font-semibold whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground! hover:bg-[var(--nx-secondary)]",
        outline:
          "border-border bg-card text-foreground hover:border-[var(--nx-brand-line)] hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[var(--nx-surface-hover)] aria-expanded:bg-accent aria-expanded:text-accent-foreground",
        ghost:
          "bg-transparent text-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive/10 text-[var(--nx-danger-text)] hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        link: "bg-transparent text-primary underline-offset-4 hover:bg-transparent hover:underline",
      },
      size: {
        default: "h-(--nx-control-height) gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        xs: "h-(--nx-control-height-sm) gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-(--nx-control-height-sm) gap-1.5 px-3 text-label [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-(--nx-control-height-lg) gap-2 px-4",
        icon: "size-(--nx-control-height)",
        "icon-xs": "size-(--nx-control-height-sm) [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-(--nx-control-height-sm)",
        "icon-lg": "size-(--nx-control-height-lg)",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
