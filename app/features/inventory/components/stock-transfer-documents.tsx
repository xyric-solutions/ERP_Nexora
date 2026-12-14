"use client";

import { useEffect, useState } from "react";
import type { TransferAttachment } from "@nexora/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";

export function StockTransferDocuments({
  company,
  transfer,
  refresh,
}: {
  company: string;
  transfer: string;
  refresh: number;
}) {
  const { api } = useSession();
  const [state, setState] = useState<{ transfer: string; items: TransferAttachment[]; error: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const [downloadError, setDownloadError] = useState("");
  useEffect(() => {
    let active = true;
    void api.listTransferAttachments(transfer, company).then(
      (result) => {
        if (active) setState({ transfer, items: result.items, error: false });
      },
      () => {
        if (active) setState({ transfer, items: [], error: true });
      },
    );
    return () => {
      active = false;
    };
  }, [api, company, transfer, refresh, retry]);
  async function download(file: TransferAttachment) {
    try {
      setDownloadError("");
      const blob = await api.downloadTransferAttachment(transfer, file.id, company);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.file_name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setDownloadError("The document could not be downloaded. Try again.");
    }
  }
  if (!state || state.transfer !== transfer)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Loading documents…
      </p>
    );
  return (
    <div className="space-y-2">
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          Documents could not be loaded.{" "}
          <Button type="button" variant="link" onClick={() => setRetry((value) => value + 1)}>
            Retry documents
          </Button>
        </p>
      ) : null}
      {downloadError ? (
        <p role="alert" className="text-sm text-destructive">
          {downloadError}
        </p>
      ) : null}
      <ul className="m-0 list-none p-0">
        {state.items.map((file) => (
          <li key={file.id}>
            <Button
              type="button"
              variant="link"
              className="max-w-full justify-start truncate"
              onClick={() => void download(file)}
            >
              Download {file.file_name}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
