"use client";

import { cloneElement, isValidElement, useContext, useId, type ReactElement, type ReactNode } from "react";
import { cn } from "cn";
import { useWorkForm, WorkFieldLayoutContext } from "./work-surface-context";

export function LabeledField({
  label,
  children,
  className,
  labelClassName,
  hint,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  labelClassName?: string;
  hint?: ReactNode;
}) {
  const generatedId = useId();
  const inWorkForm = useWorkForm();
  const fieldLayout = useContext(WorkFieldLayoutContext);
  const adaptive = inWorkForm && fieldLayout === "adaptive";
  const child = isValidElement(children)
    ? (children as ReactElement<{ id?: string; "aria-describedby"?: string }>)
    : null;
  const controlId = child?.props.id ?? generatedId;
  const hintId = `${controlId}-hint`;
  const content = (
    <>
      <label className={cn("text-label font-medium leading-tight text-foreground", labelClassName)} htmlFor={controlId}>
        {label}
      </label>
      {child
        ? cloneElement(child, {
            id: controlId,
            ...(hint
              ? { "aria-describedby": [child.props["aria-describedby"], hintId].filter(Boolean).join(" ") }
              : {}),
          })
        : children}
      {hint ? (
        <p
          id={hintId}
          className={cn(
            "m-0 text-xs font-normal leading-snug text-muted-foreground",
            adaptive && "@[22rem]/work-field:col-start-2",
          )}
        >
          {hint}
        </p>
      ) : null}
    </>
  );

  return (
    <div
      className={cn(
        "grid min-w-0 gap-1.5",
        adaptive && "@container/work-field",
        inWorkForm && fieldLayout === "stacked" && "content-start",
        className,
      )}
    >
      {adaptive ? (
        <div className="contents @[22rem]/work-field:col-span-full @[22rem]/work-field:grid @[22rem]/work-field:grid-cols-[7rem_minmax(0,1fr)] @[22rem]/work-field:items-center @[22rem]/work-field:gap-x-3 @[22rem]/work-field:gap-y-1.5">
          {content}
        </div>
      ) : (
        content
      )}
    </div>
  );
}
