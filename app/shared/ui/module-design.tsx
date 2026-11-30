"use client";

import type { ReactNode } from "react";
import { useWorkForm } from "./work-surface-context";

/** Route marker only. Shared primitives own presentation in every module. */
export function ModuleDesignSurface({
  moduleId,
  pageId,
  children,
}: {
  moduleId: string;
  pageId?: string;
  children: ReactNode;
}) {
  return (
    <div data-module-design={moduleId} data-page-id={pageId} className="min-w-0">
      {children}
    </div>
  );
}

export function WorkspaceHeader({
  eyebrow,
  title,
  description,
  status,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  status?: ReactNode;
  actions?: ReactNode;
}) {
  const inWorkForm = useWorkForm();
  return (
    <header className="flex flex-col items-start justify-between gap-4 pb-1 sm:flex-row sm:gap-6">
      <div className="min-w-0">
        <p className="m-0 mb-2 text-xs font-semibold text-[var(--nx-brand)]">{eyebrow}</p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 tracking-tight text-page leading-tight font-semibold">{title}</h1>
          {status}
        </div>
        {description && !inWorkForm ? (
          <p className="m-0 mt-2 max-w-2xl text-body leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">{actions}</div> : null}
    </header>
  );
}
