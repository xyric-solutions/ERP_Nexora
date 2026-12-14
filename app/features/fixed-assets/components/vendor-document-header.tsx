import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const steps = ["Draft", "Awaiting approval", "Approved", "Posted"] as const;

/** Title, actions and status steps shared by Asset Return and Vendor Refund, as on the Purchase forms. */
export function VendorDocumentHeader({
  label,
  busy,
  ready,
  onCancel,
}: {
  label: "Asset Return" | "Vendor Refund";
  busy: boolean;
  ready: boolean;
  onCancel: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-base">{label} · New draft · code assigned when saved</strong>
        <Badge variant="outline">Draft</Badge>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !ready}>
            {busy ? "Saving…" : "Save Draft"}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            Cancel {label.toLowerCase()}
          </Button>
        </div>
        <ol aria-label="Document status" className="m-0 flex list-none flex-wrap gap-1 p-0 text-xs">
          {steps.map((step, index) => (
            <li
              key={step}
              aria-current={index === 0 ? "step" : undefined}
              className={`rounded-md border px-2 py-1 ${index === 0 ? "border-primary bg-accent font-semibold text-accent-foreground" : "border-border text-muted-foreground"}`}
            >
              {step}
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
