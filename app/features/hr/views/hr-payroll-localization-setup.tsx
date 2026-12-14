"use client";

import { HrConfirmDeleteButton } from "../components/hr-confirm-delete-button";
import { NativeSelect } from "@/components/ui/native-select";
import { WorkOffsetPagination } from "@/shared/ui/work-table";
import { WorkForm } from "@/shared/ui/work-form";

import { useMemo, useRef, useState } from "react";
import { Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AmountInput } from "@/shared/ui/amount-input";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import {
  createHrLocalizationSchema,
  hrLocalizationDecisionSchema,
  type HrLocalizationQuery,
  type HrLocalizationRecord,
  type HrLocalizationWorkspace,
} from "@nexora/contracts";
import { HrApiClient } from "../api/hr-client";
import { HrRecordDrawer } from "../components/hr-record-drawer";
import { HrFormRows, HrRecordCodeField } from "../components/hr-create-form";
import { HrDetailList, HrDetailTile } from "../components/hr-detail-tile";
import { Field, State, panel, selectClass, useAttendanceRead } from "../components/hr-workspace-controls";
type Kind = HrLocalizationQuery["kind"];
const titles: Record<Kind, string> = {
  jurisdiction_override: "Employee jurisdiction",
  jurisdiction_override_revocation: "Revoke jurisdiction override",
  legal_profile: "Legal employer",
  payroll_configuration: "Payroll currency",
  work_location: "Work jurisdictions",
  activation: "Published packs",
  declaration: "Employee declarations",
  parameter: "Contribution bases",
  pack_release: "Rule publishing",
};
type Definition = {
  key: string;
  title: string;
  type?: "date" | "number" | "money";
  options?: keyof Omit<HrLocalizationWorkspace["options"], "truncated">;
  choices?: [string, string][];
  optional?: boolean;
};
const start: Definition = { key: "effective_from", title: "Effective from", type: "date" },
  end: Definition = { key: "effective_to", title: "Effective to", type: "date", optional: true },
  jurisdiction: Definition = { key: "jurisdiction_id", title: "Jurisdiction", options: "jurisdictions" },
  currency: Definition = { key: "currency_code", title: "Currency", options: "currencies" },
  country: Definition = { key: "country_code", title: "Country", options: "countries" };
const definitions: Record<Kind, Definition[]> = {
  pack_release: [],
  jurisdiction_override: [
    { key: "employee_id", title: "Employee", options: "employees" },
    { key: "employee_assignment_id", title: "Approved employee placement", options: "assignments" },
    country,
    jurisdiction,
    { key: "rule_scope", title: "Published rule category", options: "rule_scopes" },
    { key: "legal_basis", title: "Reviewed legal basis" },
    { key: "evidence_reference", title: "Supporting evidence reference" },
    start,
    end,
  ],
  jurisdiction_override_revocation: [
    { key: "override_id", title: "Approved override to revoke", options: "overrides" },
    start,
    end,
  ],
  legal_profile: [
    country,
    jurisdiction,
    { key: "legal_entity_type_id", title: "Legal entity type", options: "entity_types" },
    start,
    end,
  ],
  payroll_configuration: [currency, start, end],
  work_location: [
    { key: "work_location_id", title: "Company work location", options: "work_locations" },
    country,
    jurisdiction,
    start,
    end,
  ],
  activation: [
    { key: "legal_profile_id", title: "Reviewed legal profile", options: "legal_profiles" },
    { key: "pack_version_id", title: "Published production pack", options: "packs" },
    jurisdiction,
    start,
    end,
  ],
  declaration: [
    { key: "employee_id", title: "Employee", options: "employees" },
    jurisdiction,
    { key: "tax_year", title: "Tax year identifier", type: "number" },
    {
      key: "supersedes_declaration_id",
      title: "Previous approved declaration",
      options: "declarations",
      optional: true,
    },
    currency,
    start,
    ...[
      ["estimated_annual_salary", "Estimated annual salary"],
      ["prior_taxable_salary", "Prior taxable salary"],
      ["prior_salary_tax_withheld", "Prior salary tax withheld"],
      ["documented_tax_credit", "Documented tax credit"],
      ["other_tax_withheld", "Other tax withheld"],
    ].map(([key, title]) => ({ key, title, type: "money" as const })),
    {
      key: "eobi_applicability",
      title: "EOBI applicability",
      choices: [
        ["applicable", "Applicable"],
        ["not_applicable", "Not applicable"],
      ],
    },
    {
      key: "provincial_social_security_status",
      title: "Provincial social security assessment",
      choices: [
        ["assessed_not_applicable", "Reviewed and not applicable"],
        ["external_pack_required", "External scheme pack required"],
      ],
    },
  ],
  parameter: [
    jurisdiction,
    currency,
    { key: "amount", title: "Approved contribution base", type: "money" },
    start,
    end,
  ],
};
type Form = {
  row: HrLocalizationRecord | null;
  kind: Kind;
  options: HrLocalizationWorkspace["options"];
  values: Record<string, string>;
};
export function HrPayrollLocalizationSetup({ company, onDate }: { company: string; onDate: string }) {
  const [workPageSize, setWorkPageSize] = useState(25);
  const { api, session, csrfToken } = useSession(),
    client = useMemo(() => new HrApiClient(api), [api]),
    permissions = session?.user.permissions ?? [];
  const [referenceCountry, setReferenceCountry] = useState("");
  const [kind, setKind] = useState<Kind>("legal_profile"),
    [search, setSearch] = useState(""),
    [offset, setOffset] = useState(0),
    [revision, setRevision] = useState(0),
    [form, setForm] = useState<Form | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const canRead =
    permissions.includes("hr.payroll.setup.read") &&
    (!["declaration", "jurisdiction_override", "jurisdiction_override_revocation"].includes(kind) ||
      permissions.includes("hr.payroll.salary.read"));
  const query: HrLocalizationQuery = {
    company_id: company,
    kind,
    on_date: onDate,
    country_code: referenceCountry || undefined,
    search,
    limit: workPageSize,
    offset,
  };
  const state = useAttendanceRead(company && canRead ? JSON.stringify([query, revision]) : null, () =>
      client.payrollLocalization(query),
    ),
    data = state.data;
  const guard = useRef(false),
    retry = useRef<{ fingerprint: string; key: string } | null>(null);
  function open(row: HrLocalizationRecord | null) {
    if (!data) return;
    setError("");
    setNotice("");
    setForm({
      row,
      kind,
      options: {
        ...data.options,
        countries: referenceCountry
          ? data.options.countries.filter((c) => c.id === referenceCountry)
          : data.options.countries,
      },
      values: {
        country_code: referenceCountry,
        effective_from: onDate,
        reason: "",
        source_reference: "",
        action: row?.allowed_actions[0] ?? "submit",
        confirm_override: "false",
      },
    });
  }
  function change(key: string, value: string) {
    setForm((f) => {
      if (!f) return f;
      const values = { ...f.values, [key]: value };
      if (key === "country_code") {
        values.jurisdiction_id = "";
        values.legal_entity_type_id = "";
      }
      if (key === "employee_id") values.employee_assignment_id = "";
      if (key === "override_id") {
        const selected = f.options.overrides.find((o) => o.id === value);
        values.effective_from = selected?.effective_from ?? "";
        values.effective_to = selected?.effective_to ?? "";
      }
      if (key === "employee_id" || key === "jurisdiction_id" || key === "tax_year")
        values.supersedes_declaration_id = "";
      if (key === "pack_version_id") {
        values.jurisdiction_id = f.options.packs.find((p) => p.id === value)?.jurisdiction_id ?? "";
      }
      return { ...f, values };
    });
  }
  async function save(event: React.FormEvent | null, forcedAction?: "cancel") {
    event?.preventDefault();
    if (!form || guard.current || !csrfToken()) return false;
    const v = form.values;
    let terms: Record<string, unknown> = { kind: form.kind };
    if (!form.row && form.kind === "pack_release") {
      try {
        terms = { ...JSON.parse(v.bundle_json ?? ""), kind: "pack_release" };
      } catch {
        setError("Enter a valid JSON rule bundle.");
        return;
      }
    }
    for (const d of definitions[form.kind])
      terms[d.key] = d.type === "number" ? Number(v[d.key]) : d.optional ? v[d.key] || null : (v[d.key] ?? "");
    if (form.kind === "payroll_configuration") terms.payroll_frequency = "monthly";
    if (form.kind === "parameter") {
      terms.scheme_code = "eobi";
      terms.parameter_key = "contribution_base";
    }
    const parsed = form.row
      ? hrLocalizationDecisionSchema.safeParse({
          company_id: company,
          action: forcedAction ?? v.action,
          expected_version: form.row.version,
          source_hash: form.row.source_hash,
          confirm_override: v.confirm_override === "true",
          reason: v.reason,
        })
      : createHrLocalizationSchema.safeParse({
          company_id: company,
          terms,
          source_reference: v.source_reference,
          reason: v.reason,
        });
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message).join(" "));
      return false;
    }
    const fingerprint = JSON.stringify([form.row?.id, parsed.data]);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    guard.current = true;
    setBusy(true);
    setError("");
    try {
      if (form.row)
        await client.decidePayrollLocalization(
          form.row.id,
          hrLocalizationDecisionSchema.parse(parsed.data),
          csrfToken(),
          retry.current.key,
        );
      else
        await client.createPayrollLocalization(
          createHrLocalizationSchema.parse(parsed.data),
          csrfToken(),
          retry.current.key,
        );
      retry.current = null;
      setForm(null);
      setRevision((r) => r + 1);
      setNotice("Statutory setup saved with its approval history.");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The statutory setup could not be saved.");
      return false;
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="grid min-w-0 gap-4" aria-label="Payroll statutory setup">
      <div>
        <h3 className="flex items-center gap-2 text-lg font-semibold">
          <ShieldCheck className="h-5 w-5" />
          Statutory setup &amp; review
        </h3>
      </div>
      <nav aria-label="Statutory setup sections" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {(Object.keys(titles) as Kind[]).map((k) => (
          <Button
            key={k}
            aria-pressed={kind === k}
            variant="outline"
            className={
              "h-auto min-h-(--nx-control-height) whitespace-normal text-left " +
              (kind === k ? "border-primary bg-primary/10" : "")
            }
            disabled={!!form || busy}
            onClick={() => {
              setKind(k);
              setOffset(0);
              setSearch("");
            }}
          >
            {titles[k]}
          </Button>
        ))}
      </nav>
      {!canRead ? (
        <p role="status" className="text-sm text-muted-foreground">
          Statutory setup and salary read permissions are required for employee-specific setup.
        </p>
      ) : (
        <>
          <Field title="Reference country">
            <NativeSelect
              className={selectClass}
              value={referenceCountry}
              disabled={!!form || busy}
              onChange={(e) => setReferenceCountry(e.target.value)}
            >
              <option value="">All countries</option>
              {data?.options.countries.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {["declaration", "jurisdiction_override", "jurisdiction_override_revocation"].includes(kind) && (
            <Field title="Employee lookup search">
              <Input
                value={search}
                disabled={!!form || busy}
                placeholder="Employee name or number"
                onChange={(e) => setSearch(e.target.value)}
              />
            </Field>
          )}
          <div className="flex flex-wrap gap-2">
            {data?.can_create && (
              <Button disabled={!!form || busy} onClick={() => open(null)}>
                <Plus className="h-4 w-4" />
                New statutory setup
              </Button>
            )}
          </div>
          {data?.notices.map((n, i) => (
            <p key={i} className="text-xs leading-relaxed text-muted-foreground">
              {n}
            </p>
          ))}
          {data?.options.truncated && (
            <p className="text-sm text-[var(--nx-warning)]">
              Lookup results are limited to 500. Narrow the employee search; contact configuration support for missing
              reference options.
            </p>
          )}
          {(error || state.error) && (
            <p
              role="alert"
              className="break-words rounded-lg border border-[var(--nx-danger-border)] p-3 text-sm text-[var(--nx-danger)]"
            >
              {error || state.error}
            </p>
          )}
          {notice && (
            <p role="status" className="text-sm text-[var(--nx-success-text)]">
              {notice}
            </p>
          )}
          {state.loading ? (
            <p role="status">Loading statutory setup…</p>
          ) : !data?.items.length ? (
            <div className={panel + " text-sm text-muted-foreground"}>
              No governed requests for this section. Existing approved records remain available in the reviewed
              reference options.
            </div>
          ) : (
            <div className="grid min-w-0 gap-3 xl:grid-cols-2">
              {data.items.map((r) => (
                <article className={panel} key={r.id}>
                  <header className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h4 className="font-semibold">{titles[r.kind]}</h4>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Effective {r.terms.effective_from} · version {r.version}
                      </p>
                    </div>
                    <State value={r.status} />
                  </header>
                  <p className="mt-3 break-words text-sm text-muted-foreground">{r.source_reference}</p>
                  {r.kind === "jurisdiction_override" && r.materialized_state && (
                    <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      Override record: <State value={r.materialized_state} />
                      {r.materialized_state === "revoked" &&
                        "Revoked through separate review; original approval and Payroll evidence are retained."}
                    </p>
                  )}
                  {r.kind === "pack_release" && (
                    <p className="mt-2 text-sm font-medium">
                      {r.terms.kind === "pack_release" ? r.terms.classification : ""} ·{" "}
                      {r.publication
                        ? "Published"
                        : r.status === "approved"
                          ? "Awaiting authorized publisher"
                          : r.status}
                    </p>
                  )}
                  <p className="mt-2 break-all font-mono text-xs text-muted-foreground">{r.id}</p>
                  <Button variant="outline" className="mt-4" disabled={busy || !!form} onClick={() => open(r)}>
                    Review statutory setup
                  </Button>
                </article>
              ))}
            </div>
          )}
          {!!data && (
            <WorkOffsetPagination
              busy={!!(form || busy || state.loading)}
              total={data.total}
              offset={offset}
              size={workPageSize}
              previousDisabled={!!(!offset || !!form || busy || state.loading)}
              nextDisabled={!!(offset + workPageSize >= data.total || !!form || busy || state.loading)}
              onSizeChange={(size) => {
                setWorkPageSize(size);
                setOffset(0);
              }}
              onPrevious={() => setOffset((v) => Math.max(0, v - workPageSize))}
              onNext={() => setOffset((v) => v + workPageSize)}
            />
          )}
        </>
      )}
      <HrRecordDrawer
        open={Boolean(form)}
        onClose={() => {
          setForm(null);
          setError("");
        }}
        busy={busy}
        title={form?.row ? "Review statutory setup" : "New statutory setup"}
        description={`${form ? titles[form.kind] : "Statutory setup"} · Approved facts are immutable. Use explicit effective dates and reviewed source evidence.`}
        error={error}
        notice={notice}
      >
        {form && (
          <WorkForm onSubmit={save} className="grid min-w-0 grid-cols-1 gap-4">
            {error && (
              <p role="alert" className="break-words text-sm text-[var(--nx-danger)]">
                {error}
              </p>
            )}
            {form.row ? (
              <>
                {form.kind === "pack_release" && (
                  <>
                    <p className="text-sm font-semibold">
                      {form.row.terms.kind === "pack_release" ? form.row.terms.classification : ""} rule bundle
                    </p>
                    <Field title="Reviewed statutory bundle">
                      <Textarea
                        readOnly
                        spellCheck={false}
                        className="h-72 min-h-72 max-h-72 overflow-y-auto font-mono text-xs"
                        value={JSON.stringify(form.row.terms, null, 2)}
                      />
                    </Field>
                    <HrDetailList>
                      <HrDetailTile label="Artifact" value={form.row.bundle_hash} mono />
                    </HrDetailList>
                    <p className="min-w-0 break-all text-sm text-muted-foreground">
                      {form.row.publication
                        ? "Published · " + form.row.publication.pack_version_id
                        : form.row.status === "approved"
                          ? "Approved · awaiting authorized publisher"
                          : "Independent approval is required before publication."}
                    </p>
                  </>
                )}
                <HrDetailList>
                  {Object.entries(form.row.terms)
                    .filter(
                      ([key]) =>
                        key !== "kind" && !(form.kind === "pack_release" && ["rules", "sources"].includes(key)),
                    )
                    .map(([key, value]) => {
                      const def = definitions[form.kind].find((d) => d.key === key),
                        option = def?.options ? form.options[def.options].find((o) => o.id === value) : null;
                      return (
                        <HrDetailTile
                          key={key}
                          label={def?.title ?? key.replaceAll("_", " ")}
                          value={option?.label ?? String(value ?? "Open ended")}
                        />
                      );
                    })}
                  <HrDetailTile label="Source" value={form.row.source_reference} />
                </HrDetailList>
                {form.row.materialized_state === "revoked" && (
                  <p className="rounded-lg border border-border bg-muted/30 p-3 text-sm leading-relaxed">
                    This override was revoked through a separately approved request. Its original approval and frozen
                    Payroll calculations remain available for audit. New calculations use the current reviewed
                    jurisdiction setup.
                  </p>
                )}
              </>
            ) : form.kind === "pack_release" ? (
              <>
                <HrRecordCodeField
                  kind="statutory_setup"
                  companyId={company || undefined}
                  value={null}
                  id="hr-statutory-setup-code"
                />
                <aside className="rounded-lg border border-border bg-muted/30 p-3 text-sm leading-relaxed text-muted-foreground">
                  <p className="font-medium text-foreground">Rules that change during a Payroll month</p>
                  <p className="mt-2">
                    An unchanged monthly rule is charged once. A changing rule or input requires its reviewed
                    configuration to declare <code className="break-all">context_basis: calendar_weighted_monthly</code>
                    . The executor allocates the unrounded monthly result by covered earned calendar days, then applies
                    the rule’s rounding. This basis must match the approved source specification.
                  </p>
                  <p className="mt-2">
                    Include reviewed full and partial-period vectors with <code>CONTEXT_DAYS</code> and{" "}
                    <code>EARNED_PERIOD_DAYS</code>. The executor supplies these values; keep them out of the formula to
                    avoid applying allocation twice. Unreviewed allocation remains blocked.
                  </p>
                </aside>
                <Field title="Statutory rule bundle JSON">
                  <Textarea
                    required
                    spellCheck={false}
                    className="h-72 min-h-72 max-h-72 overflow-y-auto font-mono text-xs"
                    disabled={busy}
                    value={form.values.bundle_json ?? ""}
                    onChange={(e) => change("bundle_json", e.target.value)}
                  />
                </Field>
                <Field title="Statutory source reference">
                  <Textarea
                    required
                    maxLength={500}
                    disabled={busy}
                    value={form.values.source_reference ?? ""}
                    onChange={(e) => change("source_reference", e.target.value)}
                  />
                </Field>
              </>
            ) : (
              <fieldset disabled={busy} className="m-0! min-w-0 border-0! p-0!">
                <HrFormRows>
                  <HrRecordCodeField
                    kind="statutory_setup"
                    companyId={company || undefined}
                    value={null}
                    id="hr-statutory-setup-code"
                  />
                  {definitions[form.kind].map((d) => {
                    let options = d.options ? form.options[d.options] : [];
                    if (d.options === "jurisdictions" || d.options === "entity_types")
                      options = options.filter(
                        (o) => !form.values.country_code || o.country_code === form.values.country_code,
                      );
                    if (d.options === "assignments")
                      options = options.filter((o) => o.employee_id === form.values.employee_id);
                    if (d.options === "declarations")
                      options = options.filter(
                        (o) =>
                          o.employee_id === form.values.employee_id &&
                          o.jurisdiction_id === form.values.jurisdiction_id &&
                          o.tax_year === Number(form.values.tax_year),
                      );
                    return (
                      <Field title={"Statutory " + d.title.toLowerCase()} key={d.key}>
                        {d.options || d.choices ? (
                          <NativeSelect
                            className={selectClass}
                            required={!d.optional}
                            value={form.values[d.key] ?? ""}
                            onChange={(e) => change(d.key, e.target.value)}
                          >
                            <option value="">
                              {d.optional ? "No predecessor / new authority" : "Choose " + d.title.toLowerCase()}
                            </option>
                            {(d.choices ?? options.map((o) => [o.id, o.label])).map(([id, label]) => (
                              <option key={id} value={id}>
                                {label}
                              </option>
                            ))}
                          </NativeSelect>
                        ) : d.key === "legal_basis" ? (
                          <Textarea
                            required
                            maxLength={1000}
                            rows={4}
                            value={form.values[d.key] ?? ""}
                            onChange={(e) => change(d.key, e.target.value)}
                          />
                        ) : d.type === "money" ? (
                          <AmountInput
                            required={!d.optional}
                            decimals={4}
                            maxLength={26}
                            value={form.values[d.key] ?? ""}
                            onValueChange={(raw) => change(d.key, raw)}
                          />
                        ) : (
                          <Input
                            required={!d.optional}
                            type={d.type === "date" ? "date" : d.type === "number" ? "number" : "text"}
                            min={d.type === "number" ? 2000 : undefined}
                            max={d.type === "number" ? 2200 : undefined}
                            readOnly={form.kind === "jurisdiction_override_revocation" && d.type === "date"}
                            maxLength={
                              d.key === "legal_basis" ? 1000 : d.key === "evidence_reference" ? 500 : undefined
                            }
                            value={form.values[d.key] ?? ""}
                            onChange={(e) => change(d.key, e.target.value)}
                          />
                        )}
                      </Field>
                    );
                  })}
                  {form.kind === "payroll_configuration" && (
                    <p className="text-sm text-muted-foreground">Supported payroll frequency: monthly.</p>
                  )}
                  <Field title="Statutory source reference">
                    <Textarea
                      required
                      maxLength={500}
                      value={form.values.source_reference ?? ""}
                      onChange={(e) => change("source_reference", e.target.value)}
                    />
                  </Field>
                </HrFormRows>
              </fieldset>
            )}
            {form.kind === "activation" && !form.options.packs.length && (
              <p role="status" className="text-sm text-[var(--nx-warning)]">
                No compatible production pack has been published. Ask the authorized publisher to release reviewed rules
                before creating an activation.
              </p>
            )}
            {form.row?.status === "draft" && form.row.allowed_actions.includes("cancel") && (
              <HrConfirmDeleteButton
                label="Delete draft"
                title="Delete this draft?"
                description="The draft will leave the register. Its source terms and audit history are retained."
                disabled={busy}
                onConfirm={() => save(null, "cancel")}
              />
            )}
            {!!form.row?.allowed_actions.length && (
              <Field title="Statutory decision">
                <NativeSelect
                  className={selectClass}
                  disabled={busy}
                  value={form.values.action}
                  onChange={(e) => change("action", e.target.value)}
                >
                  {form.row.allowed_actions
                    .filter((a) => a !== "cancel")
                    .map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                </NativeSelect>
              </Field>
            )}
            {form.row &&
              ["legal_profile", "payroll_configuration", "work_location", "activation"].includes(form.kind) &&
              permissions.includes("platform.approval.override") && (
                <Field title="Statutory administrator override">
                  <NativeSelect
                    className={selectClass}
                    disabled={busy}
                    value={form.values.confirm_override}
                    onChange={(e) => change("confirm_override", e.target.value)}
                  >
                    <option value="false">Independent review</option>
                    <option value="true">Explicit audited administrator override</option>
                  </NativeSelect>
                </Field>
              )}
            {(!form.row || !!form.row.allowed_actions.length) && (
              <>
                <Field title="Statutory change reason">
                  <Textarea
                    maxLength={500}
                    disabled={busy}
                    value={form.values.reason}
                    onChange={(e) => change("reason", e.target.value)}
                  />
                </Field>
                <Button type="submit" disabled={busy} className="justify-self-start">
                  {busy ? "Saving…" : form.row ? "Confirm statutory decision" : "Save statutory draft"}
                </Button>
              </>
            )}
            {form.row && (
              <details className="min-w-0 text-xs">
                <summary className="cursor-pointer">Statutory approval history and fingerprint</summary>
                <p className="mt-3 break-all font-mono">{form.row.source_hash}</p>
                <ol className="mt-3 grid gap-3">
                  {form.row.history.map((h, i) => (
                    <li key={i} className="border-l-2 border-primary/30 pl-3">
                      <strong>{h.action}</strong>
                      <p className="mt-1 break-words">{h.reason}</p>
                      <p className="mt-1 break-all text-muted-foreground">
                        {h.actor_id} · {new Date(h.occurred_at).toLocaleString()}
                        {h.override ? " · Audited administrator override" : ""}
                      </p>
                    </li>
                  ))}
                </ol>
              </details>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              className="justify-self-start"
              onClick={() => setForm(null)}
            >
              Close statutory setup
            </Button>
          </WorkForm>
        )}
      </HrRecordDrawer>
    </section>
  );
}
