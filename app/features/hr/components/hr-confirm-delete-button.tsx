"use client";

import { useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

import { HrDeleteButton } from "./hr-icon-buttons";

/** Delete icon that asks for confirmation first; sits at the end of a record row or in a drawer footer. */
export function HrConfirmDeleteButton({
  label,
  title,
  description,
  confirmLabel = "Delete",
  disabled = false,
  variant = "ghost",
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  confirmLabel?: string;
  disabled?: boolean;
  variant?: "ghost" | "destructive" | "outline";
  /** Return false to keep the dialog open (for example when the server refused). */
  onConfirm: () => void | boolean | Promise<boolean | void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  return (
    <>
      <HrDeleteButton
        label={label}
        variant={variant}
        className={variant === "ghost" ? "text-destructive hover:text-destructive" : undefined}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          setError("");
          setOpen(true);
        }}
      />
      <AlertDialog open={open} onOpenChange={(next) => !lock.current && setOpen(next)}>
        <AlertDialogContent
          className="z-[1501]!"
          overlayClassName="z-[1500]!"
          onClick={(event) => event.stopPropagation()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter className="border-border">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy || disabled}
              onClick={async () => {
                if (lock.current || disabled) return;
                lock.current = true;
                setBusy(true);
                setError("");
                try {
                  const result = await onConfirm();
                  if (result !== false) setOpen(false);
                  else setError("The record could not be deleted. Review the details and retry.");
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "The record could not be deleted. Please retry.");
                } finally {
                  lock.current = false;
                  setBusy(false);
                }
              }}
            >
              {busy ? "Deleting…" : confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
