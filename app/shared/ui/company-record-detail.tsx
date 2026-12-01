"use client";

import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import type { NexoraApiClient } from "@/lib/api/generated";
import { useSession } from "@/lib/session/session-provider";

const loaders = {
  customer: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getCustomerMasterSummary(id, company);
    return {
      ...record,
      fields: [
        ["Email", record.email],
        ["Phone", record.phone],
        ["Default currency", record.default_currency],
      ],
    };
  },
  supplier: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getPurchaseSupplierSummary(id, company);
    return {
      ...record,
      fields: [
        ["Email", record.email],
        ["Phone", record.phone],
        ["Risk status", record.risk_status],
      ],
    };
  },
  project: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getReferenceMaster("projects", id, company);
    return { ...record, fields: [] };
  },
  location: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getReferenceMaster("locations", id, company);
    return { ...record, fields: [] };
  },
  fuel: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getFleetFuelEntry(id, company);
    return {
      ...record,
      name: "Fleet fuel entry",
      status: record.billing_status,
      fields: [
        ["Vehicle registration", record.vehicle_registration],
        ["Entry date", record.entry_date],
        ["Fuel", record.litres + " L"],
        ["Recorded amount", record.amount],
        ["Supplier", record.supplier_name],
      ],
    };
  },
  maintenance: async (api: NexoraApiClient, id: string, company: string) => {
    const record = await api.getFleetMaintenanceEntry(id, company);
    return {
      ...record,
      name: "Fleet maintenance entry",
      status: record.billing_status,
      fields: [
        ["Vehicle registration", record.vehicle_registration],
        ["Entry date", record.entry_date],
        ["Work description", record.work_description],
        ["Recorded total", record.total_amount],
        ["Supplier", record.supplier_name],
      ],
    };
  },
};

type Props = { kind: keyof typeof loaders; id: string; onBack: () => void };
type RecordDetail = Awaited<ReturnType<(typeof loaders)[keyof typeof loaders]>>;

export function CompanyRecordDetail(props: Props) {
  const { activeCompany, session, loading } = useSession();
  if (loading) return <p role="status">Loading your session…</p>;
  if (!activeCompany || !session) return <p role="alert">Sign in and choose the company that owns this record.</p>;
  return (
    <ScopedRecordDetail
      key={JSON.stringify([
        session.tenant_id,
        session.user.id,
        session.impersonation?.request_id,
        activeCompany.id,
        props.kind,
        props.id,
      ])}
      company={activeCompany.id}
      {...props}
    />
  );
}

function ScopedRecordDetail({ company, kind, id, onBack }: Props & { company: string }) {
  const { api } = useSession();
  const [record, setRecord] = useState<RecordDetail | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    loaders[kind](api, id, company)
      .then((result) => {
        if (active) setRecord(result.company_id === company && result.id === id ? result : null);
      })
      .catch(() => {
        if (active) setRecord(null);
      });
    return () => {
      active = false;
    };
  }, [api, company, kind, id, attempt]);
  return (
    <Card className="mx-auto w-full max-w-3xl">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 wrap-anywhere">
          <CardTitle>{record?.name ?? "Record details"}</CardTitle>
          {record ? <CardDescription>{record.code}</CardDescription> : null}
        </div>
        <Button variant="outline" type="button" onClick={onBack}>
          Back to directory
        </Button>
      </CardHeader>
      <CardContent>
        {record === undefined ? (
          <p role="status" className="text-muted-foreground">
            Loading record…
          </p>
        ) : record === null ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              This record could not be opened in the selected company.
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setRecord(undefined);
                  setAttempt((value) => value + 1);
                }}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[["Status", record.status], ...record.fields].map(([label, value]) => (
              <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-3 wrap-anywhere" key={label}>
                <dt className="font-semibold text-muted-foreground">{label}</dt>
                <dd className="m-0 text-foreground">{value || "Unavailable"}</dd>
              </div>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}
