"use client";

import { HrConfirmDeleteButton } from "../components/hr-confirm-delete-button";
import { NativeSelect } from "@/components/ui/native-select";
import { WorkOffsetPagination, WorkTable } from "@/shared/ui/work-table";
import { WorkForm } from "@/shared/ui/work-form";

import { payrollNavigationContext } from "../components/payroll-navigation";
import { HrClickableRow } from "../components/hr-clickable-row";
import { HrDetailList, HrDetailTile, HrStatusPill } from "../components/hr-detail-tile";
import { hrCell } from "../components/hr-table";
import { HrPayrollLocalizationSetup } from "./hr-payroll-localization-setup";
import { useEffect, useMemo, useRef, useState } from "react";
import { SearchableSelect } from "@/shared/ui/searchable-select";
import { Wallet, Plus, ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AmountInput } from "@/shared/ui/amount-input";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { HrApiClient } from "../api/hr-client";
import { HrDeleteButton } from "../components/hr-icon-buttons";
import { HrFormRows, HrRecordCodeField } from "../components/hr-create-form";
import { HrRecordDrawer } from "../components/hr-record-drawer";
import { Field, State, panel, selectClass, useAttendanceRead, localDate } from "../components/hr-workspace-controls";
import {
  HR_DEFAULT_REASON,
  createHrPayrollRecordSchema,
  hrPayrollRecordActionSchema,
  type HrPayrollSection,
  type HrPayrollItem,
  type HrPayrollOptions,
  type HrPayrollRecordAction,
  type HrPayrollMutationResult,
} from "@nexora/contracts";
export const payrollPages = {
  "payroll-setup": ["components", "Pay components", "setup"],
  "salary-structures": ["structures", "Salary structures", "salary"],
  "salary-revisions": ["salaries", "Salary revisions", "salary"],
  "payroll-inputs": ["adjustments", "Payroll inputs", "adjustment"],
  // Loans & advances are managed only in Employee Lifecycle (Loan Requests / Advance Requests).
  "payroll-runs": ["runs", "Payroll runs", "period"],
  "payroll-validation": ["review", "Review & approval", "period"],
  "payroll-journal": ["journals", "Payroll journal", "report"],
  "payment-batch": ["payments", "Payment batches", "payment"],
  payslips: ["payslips", "Payslips", "payslip"],
} as const;
type Page = keyof typeof payrollPages;
type Navigate = (module: string, page: string, reference?: string) => void;
type Save = (input: unknown, operation: (key: string) => Promise<HrPayrollMutationResult>) => Promise<boolean>;
const kinds = {
  components: "component",
  structures: "structure",
  salaries: "salary",
  adjustments: "adjustment",
  loans: "loan",
} as const;
const titles: Record<string, string> = {
  method: "Calculation method",
  kind: "Component type",
  taxable: "Taxable",
  prorated: "Prorated",
  position: "Calculation order",
  reason: "Reason",
  description: "Description",
  compensation_type: "Compensation model",
  payment_basis: "Payment basis",
  approved_by: "Approved by",
  approved_at: "Approved on",
  instalment_count: "Instalments",
  recovered: "Approved Payroll recoveries",
  outstanding: "Scheduled repayment balance",
  gross: "Gross",
  deductions: "Deductions",
  net: "Net",
  run_number: "Run number",
  posted_at: "Posted on",
  paid_at: "Paid on",
  released_at: "Released on",
  confirmed_at: "Confirmation recorded on",
  confirmed_on: "Transfer confirmed on",
};
const name = (value: string) => titles[value] ?? value.replaceAll("_", " ").replace(/^./, (v) => v.toUpperCase());
/** Note field on a new record, worded for what the record is. Notes are optional. */
const recordNote: Record<keyof typeof kinds, { title: string; hint: string }> = {
  components: { title: "Purpose", hint: "What this component pays or deducts" },
  structures: { title: "Reason", hint: "Explain the business reason for this record" },
  salaries: { title: "Basis for the salary change", hint: "For example: promotion to G1, annual increment" },
  adjustments: { title: "Basis for this input", hint: "For example: Q3 performance bonus, uniform deduction" },
  loans: { title: "Purpose of the loan", hint: "What the employee needs the funds for" },
};
/** Note field on a workflow decision, worded for the chosen action. */
const decisionNote: Record<HrPayrollRecordAction["action"], string> = {
  submit: "Note for the approver",
  approve: "Approval note",
  reject: "Why is it rejected?",
  cancel: "Why is it cancelled?",
  activate: "Why is it reactivated?",
  deactivate: "Why is it deactivated?",
  confirm_disbursement: "Disbursement note",
};
/** History rows recorded without a note show only the action. */
const historyNote = (reason: string) => (reason && reason !== HR_DEFAULT_REASON ? reason : "");
function Message({ error }: { error: string }) {
  return error ? (
    <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
      {error}
    </div>
  ) : null;
}
function Pick({
  title,
  value,
  change,
  options,
  required = true,
}: {
  title: string;
  value: string;
  change: (v: string) => void;
  options: { id: string; label: string }[];
  required?: boolean;
}) {
  return (
    <Field title={title}>
      <NativeSelect required={required} className={selectClass} value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Choose {title.toLowerCase()}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}
const enumOptions = (values: string[]) => values.map((v) => ({ id: v, label: name(v) }));
function RecordEditor({
  section,
  company,
  month,
  options: baseOptions,
  records,
  search,
  setSearch,
  save,
  client,
  csrf,
  busy,
  onClose,
}: {
  section: keyof typeof kinds;
  company: string;
  month: string;
  options: HrPayrollOptions | null;
  records: HrPayrollItem[];
  search: string;
  setSearch: (v: string) => void;
  save: Save;
  client: HrApiClient;
  csrf: () => string;
  busy: boolean;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Record<string, string>>({
      code: "AUTO",
      name: "",
      description: "",
      currency_code: "",
      component_kind: "earning",
      method: "fixed",
      formula: "",
      position: "1",
      taxable: "false",
      prorated: "false",
      account_id: "",
      employee_id: "",
      structure_id: "",
      supersedes_id: "",
      effective_from: month,
      effective_to: "",
      compensation_type: "fixed",
      payment_basis: "monthly",
      effective_month: month,
      amount: "",
      component_id: "",
      reference: "AUTO",
      principal: "",
      instalment_count: "1",
      start_month: month,
      reason: "",
    }),
    [items, setItems] = useState<{ component_id: string; amount: string; formula: string }[]>([
      { component_id: "", amount: "", formula: "" },
    ]),
    [error, setError] = useState("");
  const date =
    section === "salaries"
      ? form.effective_from
      : section === "loans"
        ? form.start_month
        : section === "adjustments"
          ? form.effective_month
          : month;
  const available = useAttendanceRead(
    date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? JSON.stringify([company, date, search]) : null,
    () => client.payrollOptions({ company_id: company, on_date: date, search }),
  );
  const options = available.data ?? (date === month && search === "" ? baseOptions : null);
  // Typing in the Employee dropdown searches the server after a short pause.
  const [typedEmployee, setTypedEmployee] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typedEmployee.trim()), 300);
    return () => clearTimeout(timer);
  }, [typedEmployee, setSearch]);
  const change = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const automatic = (key: string) => key === "code" || key === "reference";
  // Currency on a salary revision comes from the chosen structure and cannot be typed.
  const locked = (key: string) => automatic(key) || (section === "salaries" && key === "currency_code");
  const field = (key: string, title: string, type = "text", required = true) => (
    <Field title={title}>
      {key === "amount" || key === "principal" ? (
        <AmountInput
          className="box-border! w-full min-w-0! max-w-full! font-normal! read-only:bg-muted/40"
          decimals={4}
          value={form[key]}
          readOnly={locked(key)}
          aria-readonly={locked(key) || undefined}
          required={required && !locked(key)}
          onValueChange={(raw) => change(key, raw)}
        />
      ) : (
        <Input
          className="box-border! w-full min-w-0! max-w-full! font-normal! read-only:bg-muted/40"
          type={type}
          value={form[key]}
          readOnly={locked(key)}
          aria-readonly={locked(key) || undefined}
          required={required && !locked(key)}
          onChange={(e) => change(key, e.target.value)}
          maxLength={type === "text" ? 160 : undefined}
        />
      )}
    </Field>
  );
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const common = { company_id: company, kind: kinds[section], reason: form.reason };
    let input: unknown;
    if (section === "components")
      input = {
        ...common,
        code: form.code,
        name: form.name,
        component_kind: form.component_kind,
        method: form.method,
        formula: form.method === "formula" ? form.formula : null,
        taxable: form.taxable === "true",
        prorated: form.prorated === "true",
        account_id: form.account_id,
        position: Number(form.position),
      };
    else if (section === "structures")
      // Every structure field is optional; rows without a component are left out and blank
      // amounts or formulas fall back to the component's own terms on the server.
      input = {
        ...common,
        code: form.code,
        name: form.name,
        description: form.description,
        currency_code: form.currency_code.trim().toUpperCase() || null,
        items: items
          .filter((i) => i.component_id)
          .map((i) => {
            const method = options?.components.find((c) => c.id === i.component_id)?.method;
            return {
              component_id: i.component_id,
              amount: method === "fixed" && i.amount.trim() ? i.amount.trim() : null,
              formula: method === "formula" && i.formula.trim() ? i.formula.trim() : null,
            };
          }),
      };
    else if (section === "salaries")
      input = {
        ...common,
        employee_id: form.employee_id,
        structure_id: form.structure_id,
        supersedes_id: form.supersedes_id || null,
        currency_code: form.currency_code,
        effective_from: form.effective_from,
        effective_to: form.effective_to || null,
        compensation_type: form.compensation_type,
        payment_basis: form.payment_basis,
      };
    else if (section === "adjustments")
      input = {
        ...common,
        employee_id: form.employee_id,
        component_id: form.component_id,
        effective_month: form.effective_month,
        amount: form.amount,
      };
    else
      input = {
        ...common,
        employee_id: form.employee_id,
        component_id: form.component_id,
        reference: form.reference,
        currency_code: form.currency_code,
        principal: form.principal,
        start_month: form.start_month,
        instalment_count: Number(form.instalment_count),
      };
    const parsed = createHrPayrollRecordSchema.safeParse(input);
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.message).join(" "));
      return false;
    }
    if (await save(parsed.data, (key) => client.createPayrollRecord(parsed.data, csrf(), key))) onClose();
  }
  return (
    <section className="grid min-w-0" aria-label="New Payroll record">
      <WorkForm className="grid gap-5" onSubmit={submit}>
        <fieldset disabled={busy} className="m-0! min-w-0 border-0! p-0!">
          <HrFormRows>
            <HrRecordCodeField
              kind={kinds[section]}
              companyId={company}
              value={null}
              id="hr-payroll-record-code"
              label={section === "loans" ? "Loan reference" : "Code"}
            />
            {["components", "structures"].includes(section) && field("name", "Name", "text", section !== "structures")}
            {["salaries", "adjustments", "loans"].includes(section) && (
              <div className="grid min-w-0 content-start gap-2 text-sm font-medium">
                <label htmlFor="hr-payroll-employee">Employee</label>
                <SearchableSelect
                  id="hr-payroll-employee"
                  label="Employee"
                  value={form.employee_id}
                  placeholder="Choose employee"
                  searchPlaceholder="Search by name or employee number…"
                  loading={available.loading && !options}
                  required
                  search={typedEmployee}
                  onSearchChange={setTypedEmployee}
                  options={(options?.employees ?? []).map((e) => ({ value: e.id, label: e.label }))}
                  onValueChange={(v) => change("employee_id", v)}
                />
              </div>
            )}
            {section === "components" && (
              <>
                <Pick
                  title="Component type"
                  value={form.component_kind}
                  change={(v) => {
                    change("component_kind", v);
                    change("account_id", "");
                  }}
                  options={enumOptions(["earning", "deduction"])}
                />
                <Pick
                  title="Calculation method"
                  value={form.method}
                  change={(v) => change("method", v)}
                  options={enumOptions(["fixed", "formula"])}
                />
                {form.method === "formula" && (
                  <div className="space-y-2">
                    {field("formula", "Formula")}
                    <p className="text-xs text-muted-foreground">
                      Use brackets for generated component codes, for example [PAY-001] * 0.1.
                    </p>
                  </div>
                )}
                {field("position", "Calculation order", "number")}
                <Pick
                  title="Posting account"
                  value={form.account_id}
                  change={(v) => change("account_id", v)}
                  options={(options?.accounts ?? []).filter(
                    (a) => a.type === (form.component_kind === "earning" ? "expense" : "liability"),
                  )}
                />
                <Pick
                  title="Tax treatment"
                  value={form.taxable}
                  change={(v) => change("taxable", v)}
                  options={[
                    { id: "true", label: "Taxable" },
                    { id: "false", label: "Exempt" },
                  ]}
                />
                <Pick
                  title="Attendance proration"
                  value={form.prorated}
                  change={(v) => change("prorated", v)}
                  options={[
                    { id: "true", label: "Prorate by paid days" },
                    { id: "false", label: "Full amount" },
                  ]}
                />
              </>
            )}
            {section === "structures" && (
              <>
                {field("currency_code", "Currency (ISO code)", "text", false)}
                {field("description", "Description", "text", false)}
              </>
            )}
            {section === "salaries" && (
              <>
                <Pick
                  title="Salary structure"
                  value={form.structure_id}
                  change={(v) => {
                    change("structure_id", v);
                    const currency = options?.structures.find((s) => s.id === v)?.currency_code;
                    if (currency) change("currency_code", currency);
                  }}
                  options={(options?.structures ?? []).filter((s) => s.currency_code)}
                />
                <Pick
                  title="Replaces approved salary"
                  required={false}
                  value={form.supersedes_id}
                  change={(v) => change("supersedes_id", v)}
                  options={records
                    .filter(
                      (r) =>
                        r.employee_id === form.employee_id &&
                        ["approved", "effective"].includes(r.status) &&
                        !r.details.closed_by_successor_id,
                    )
                    .map((r) => ({ id: r.id, label: r.reference + " · " + r.effective_from }))}
                />
                {field("effective_from", "Effective from", "date")}
                {field("effective_to", "Effective to", "date", false)}
                <Pick
                  title="Compensation model"
                  value={form.compensation_type}
                  change={(v) => change("compensation_type", v)}
                  options={enumOptions(["fixed", "contractual", "hourly"])}
                />
                <Pick
                  title="Payment basis"
                  value={form.payment_basis}
                  change={(v) => change("payment_basis", v)}
                  options={enumOptions(["hourly", "daily", "weekly", "monthly", "annual", "custom"])}
                />
                {field("currency_code", "Currency (ISO code)")}
              </>
            )}
            {["adjustments", "loans"].includes(section) && (
              <Pick
                title={section === "loans" ? "Recovery component" : "Pay component"}
                value={form.component_id}
                change={(v) => change("component_id", v)}
                options={(options?.components ?? []).filter(
                  (c) => section !== "loans" || (c.kind === "deduction" && c.method === "fixed"),
                )}
              />
            )}
            {section === "adjustments" && (
              <>
                {field("effective_month", "Payroll month (first day)", "date")}
                {field("amount", "Amount")}
              </>
            )}
            {section === "loans" && (
              <>
                {field("currency_code", "Currency (ISO code)")}
                {field("principal", "Principal")}
                {field("start_month", "First recovery month (first day)", "date")}
                {field("instalment_count", "Number of instalments", "number")}
              </>
            )}
          </HrFormRows>
        </fieldset>
        {section === "structures" && (
          <fieldset disabled={busy} className="m-0! grid min-w-0 gap-3 border-0! p-0!">
            <legend className="mb-3 text-sm font-semibold">Structure components</legend>
            {items.map((item, index) => {
              const method = options?.components.find((c) => c.id === item.component_id)?.method;
              return (
                <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-background p-3" key={index}>
                  <Pick
                    title={"Component " + (index + 1)}
                    required={false}
                    value={item.component_id}
                    change={(v) =>
                      setItems((s) => s.map((i, n) => (n === index ? { component_id: v, amount: "", formula: "" } : i)))
                    }
                    options={options?.components ?? []}
                  />
                  <Field title={method === "formula" ? "Formula " + (index + 1) : "Amount " + (index + 1)}>
                    {method === "formula" ? (
                      <Input
                        value={item.formula}
                        onChange={(e) =>
                          setItems((s) => s.map((i, n) => (n === index ? { ...i, formula: e.target.value } : i)))
                        }
                      />
                    ) : (
                      <AmountInput
                        decimals={4}
                        value={item.amount}
                        onValueChange={(raw) =>
                          setItems((s) => s.map((i, n) => (n === index ? { ...i, amount: raw } : i)))
                        }
                      />
                    )}
                  </Field>
                  <HrDeleteButton
                    label={`Remove component ${index + 1}`}
                    variant="outline"
                    className="justify-self-end"
                    disabled={items.length === 1}
                    onClick={() => setItems((s) => s.filter((_, n) => n !== index))}
                  />
                </div>
              );
            })}
            <Button
              variant="outline"
              type="button"
              className="justify-self-start"
              disabled={items.length >= 50}
              onClick={() => setItems((s) => [...s, { component_id: "", amount: "", formula: "" }])}
            >
              Add component
            </Button>
          </fieldset>
        )}
        <Field title={recordNote[section].title}>
          <Textarea
            maxLength={500}
            value={form.reason}
            disabled={busy}
            onChange={(e) => change("reason", e.target.value)}
            placeholder={recordNote[section].hint}
          />
        </Field>
        <Message error={error || available.error} />
        {options?.truncated && (
          <p role="status" className="text-sm text-muted-foreground">
            The available choices are limited. Refine the employee search; configuration lists show the first 500
            records.
          </p>
        )}
        <div className="flex justify-end">
          <Button className="text-primary-foreground!" type="submit" disabled={busy || !options}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </WorkForm>
    </section>
  );
}
function RecordDetail({
  onNavigate,
  actorId,
  record,
  section,
  permissions,
  save,
  client,
  csrf,
  busy,
  close,
}: {
  onNavigate: Navigate;
  actorId: string;
  record: HrPayrollItem;
  section: HrPayrollSection;
  permissions: string[];
  save: Save;
  client: HrApiClient;
  csrf: () => string;
  busy: boolean;
  close: () => void;
}) {
  const [reason, setReason] = useState(""),
    [action, setAction] = useState<HrPayrollRecordAction["action"]>("submit"),
    [paymentLine, setPaymentLine] = useState(""),
    [bankReference, setBankReference] = useState(""),
    [confirmedOn, setConfirmedOn] = useState(localDate()),
    [override, setOverride] = useState(false),
    [error, setError] = useState("");
  const group = Object.values(payrollPages).find((p) => p[0] === section)![2],
    canManage = permissions.includes("hr.payroll." + group + ".manage"),
    canApprove = permissions.includes("hr.payroll." + group + ".approve"),
    config = ["components", "structures"].includes(section),
    actions: HrPayrollRecordAction["action"][] = [];
  if (record.workflow_managed && section in kinds) {
    if (config && canManage) actions.push(record.status === "active" ? "deactivate" : "activate");
    if (
      section === "loans" &&
      record.status === "approved" &&
      canApprove &&
      permissions.includes("banking.payment.read")
    )
      actions.push("confirm_disbursement");
    if (record.status === "draft" && canManage) actions.push("submit");
    if (record.status === "submitted" && canApprove) actions.push("approve", "reject");
    if (
      (record.status === "draft" || (record.status === "submitted" && section !== "adjustments")) &&
      canManage &&
      record.created_by === actorId
    )
      actions.push("cancel");
  }
  const selectableActions = actions.filter((a) => a !== "cancel" || record.status !== "draft");
  const chosen = selectableActions.includes(action) ? action : selectableActions[0];
  async function decide(e: React.FormEvent | null, forcedAction?: "cancel") {
    e?.preventDefault();
    const parsed = hrPayrollRecordActionSchema.safeParse({
      company_id: record.details.company_id,
      section,
      expected_version: record.version,
      source_hash: record.source_hash,
      action: forcedAction ?? chosen,
      reason,
      confirm_override: chosen === "confirm_disbursement" ? false : override,
      ...(chosen === "confirm_disbursement"
        ? { bank_payment_line_id: paymentLine, bank_reference: bankReference, confirmed_on: confirmedOn }
        : {}),
    });
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.message).join(" "));
      return false;
    }
    if (
      await save({ ...parsed.data, id: record.id }, (key) =>
        client.actOnPayrollRecord(record.id, parsed.data, csrf(), key),
      )
    ) {
      close();
      return true;
    }
    return false;
  }
  return (
    <section className={panel + " border-primary/30"} aria-label="Payroll record detail">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">{record.reference}</p>
          <h2 className="mt-1 text-section leading-tight font-semibold">{record.title}</h2>
          <div className="mt-2">
            <State value={record.status} />
          </div>
        </div>
        {record.status === "draft" && actions.includes("cancel") && (
          <HrConfirmDeleteButton
            label="Delete draft"
            title="Delete this Payroll draft?"
            description="Its source terms and audit history will be retained."
            disabled={busy}
            onConfirm={() => decide(null, "cancel")}
          />
        )}
      </header>
      <div className="mt-5">
        <HrDetailList>
          {Object.entries(record.details)
            .filter(
              ([k, v]) =>
                v !== null && !k.endsWith("_id") && !k.endsWith("_hash") && !["company_id", "formula"].includes(k),
            )
            .map(([key, value]) => (
              <HrDetailTile key={key} label={name(key)} value={value} />
            ))}
        </HrDetailList>
      </div>
      {section === "loans" && (
        <div className="mt-4">
          <HrDetailList>
            <HrDetailTile label="Loan principal" value={`${record.amount} ${record.currency_code}`} />
            <HrDetailTile label="Employee document reference for Bank Payment" value={record.employee_id} mono />
            {Object.entries(record.details)
              .filter(([key]) =>
                ["bank_payment_line_id", "payment_id", "journal_id", "receivable_account_id"].includes(key),
              )
              .map(([key, value]) => (
                <HrDetailTile key={key} label={name(key)} value={value} mono />
              ))}
          </HrDetailList>
        </div>
      )}
      {record.details.formula && (
        <div className="mt-4 rounded bg-muted p-3 font-mono text-xs break-words">{record.details.formula}</div>
      )}
      {record.lines.length > 0 && (
        <div className="mt-5 grid gap-2">
          {record.lines.map((line, i) => (
            <div
              key={i}
              className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-lg border border-border p-3 text-sm"
            >
              <div className="min-w-0">
                <strong className="break-words">{line.label}</strong>
                <p className="mt-1 break-words text-xs text-muted-foreground">{line.description}</p>
              </div>
              <span className="font-mono tabular-nums">
                {line.amount ?? "Formula"} {record.currency_code}
              </span>
            </div>
          ))}
        </div>
      )}
      <details className="mt-5 rounded-lg border border-border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Workflow history ({record.history.length})</summary>
        <ol className="mt-4 grid gap-3">
          {record.history.map((h, i) => (
            <li key={i} className="border-l-2 border-primary/30 pl-3">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{name(h.action)}</strong>
                <span className="text-xs text-muted-foreground">{new Date(h.occurred_at).toLocaleString()}</span>
              </div>
              {historyNote(h.reason) ? (
                <p className="mt-1 break-words text-sm text-muted-foreground">{historyNote(h.reason)}</p>
              ) : null}
              <p className="mt-1 break-all text-xs text-muted-foreground">
                {h.actor_id}
                {h.override ? " · Audited administrator override" : ""}
              </p>
            </li>
          ))}
        </ol>
        {!record.history.length && (
          <p className="mt-3 text-muted-foreground">No workspace events recorded for this historical record.</p>
        )}
      </details>
      <details className="mt-4 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Source evidence · version {record.version}</summary>
        <p className="mt-2 break-all font-mono">{record.source_hash}</p>
      </details>
      {!record.workflow_managed && (
        <p className="mt-4 text-sm text-muted-foreground">
          Historical record. Its original workflow and evidence are preserved.
        </p>
      )}
      {actions.length > 0 && (
        <WorkForm onSubmit={decide} className="mt-6 grid gap-4 border-t border-border pt-5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Controlled action
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-4">
            <Pick
              title="Action"
              value={chosen}
              change={(v) => setAction(v as HrPayrollRecordAction["action"])}
              options={enumOptions(selectableActions)}
            />
            <Field title={decisionNote[chosen]}>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} disabled={busy} />
            </Field>
          </div>
          {chosen === "confirm_disbursement" && (
            <div className="grid min-w-0 grid-cols-1 gap-4 rounded-lg border border-border bg-muted/30 p-4">
              {(record.disbursement_options?.length ?? 0) > 0 && (
                <Pick
                  title="Matching posted Bank Payment"
                  value={paymentLine}
                  change={setPaymentLine}
                  options={[
                    ...(record.disbursement_options ?? []).map((p) => ({
                      id: p.line_id,
                      label:
                        p.payment_reference +
                        " · " +
                        p.posting_date +
                        " · " +
                        p.amount +
                        " " +
                        p.currency_code +
                        " · " +
                        p.receivable_account,
                    })),
                  ]}
                />
              )}
              {!record.disbursement_options?.length && (
                <p className="min-w-0 text-sm text-muted-foreground md:col-span-2">
                  No matching posted payment is available. Complete its independent Bank Payments workflow first. Up to
                  25 matching payments are listed; a verified line ID can also be entered below.
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onNavigate("banking", "bank-payments")}
              >
                Open Bank Payments <ArrowRight className="size-4" />
              </Button>
              <Field title="Posted Bank Payment line ID">
                <Input
                  value={paymentLine}
                  onChange={(e) => setPaymentLine(e.target.value)}
                  required
                  maxLength={128}
                  disabled={busy}
                />
              </Field>
              <Field title="Bank confirmation reference">
                <Input
                  value={bankReference}
                  onChange={(e) => setBankReference(e.target.value)}
                  required
                  maxLength={128}
                  disabled={busy}
                />
              </Field>
              <Field title="Transfer confirmed on">
                <Input
                  type="date"
                  value={confirmedOn}
                  onChange={(e) => setConfirmedOn(e.target.value)}
                  required
                  max={localDate()}
                  disabled={busy}
                />
              </Field>
            </div>
          )}
          {["approve", "reject"].includes(chosen) && permissions.includes("platform.approval.override") && (
            <Field title="Administrator override">
              <NativeSelect
                className={selectClass}
                value={String(override)}
                onChange={(e) => setOverride(e.target.value === "true")}
              >
                <option value="false">Use independent approval</option>
                <option value="true">Explicitly authorize audited self-decision override</option>
              </NativeSelect>
            </Field>
          )}
          <Message error={error} />
          <Button className="justify-self-start text-primary-foreground!" disabled={busy} type="submit">
            {busy
              ? "Saving…"
              : chosen === "confirm_disbursement"
                ? "Record disbursement confirmation"
                : "Confirm " + name(chosen)}
          </Button>
        </WorkForm>
      )}
    </section>
  );
}
type RowColumn = {
  title: string;
  cell: (r: HrPayrollItem) => React.ReactNode;
  className?: string;
};
const amountCell = (r: HrPayrollItem) => (r.amount ? `${r.amount} ${r.currency_code ?? ""}`.trim() : "—");
const periodCell = (r: HrPayrollItem) =>
  r.effective_from ? r.effective_from + (r.effective_to ? " → " + r.effective_to : " → open") : "—";
const rowColumns = (section: HrPayrollSection): RowColumn[] => {
  if (section === "components")
    return [
      { title: "Code", cell: (r) => r.reference, className: "font-mono text-[13px]" },
      { title: "Name", cell: (r) => r.title, className: "font-medium wrap-anywhere" },
      { title: "Type", cell: (r) => name(r.details.kind ?? "—"), className: "max-sm:hidden" },
      { title: "Calculation", cell: (r) => name(r.details.method ?? "fixed"), className: "max-md:hidden" },
    ];
  if (section === "salaries")
    return [
      { title: "Reference", cell: (r) => r.reference, className: "font-mono text-[13px]" },
      { title: "Employee", cell: (r) => r.employee_name ?? r.title, className: "font-medium wrap-anywhere" },
      { title: "Amount", cell: amountCell, className: "tabular-nums max-sm:hidden" },
      { title: "Effective", cell: periodCell, className: "text-muted-foreground max-md:hidden" },
    ];
  if (section === "adjustments")
    return [
      { title: "Reference", cell: (r) => r.reference, className: "font-mono text-[13px]" },
      { title: "Employee", cell: (r) => r.employee_name ?? r.title, className: "font-medium wrap-anywhere" },
      { title: "Amount", cell: amountCell, className: "tabular-nums max-sm:hidden" },
      { title: "Payroll month", cell: (r) => r.effective_from?.slice(0, 7) ?? "—", className: "max-md:hidden" },
    ];
  return [
    { title: "Reference", cell: (r) => r.reference, className: "font-mono text-[13px]" },
    { title: "Record", cell: (r) => r.employee_name ?? r.title, className: "font-medium wrap-anywhere" },
    { title: "Amount", cell: amountCell, className: "tabular-nums max-sm:hidden" },
    { title: "Effective", cell: periodCell, className: "text-muted-foreground max-md:hidden" },
  ];
};
/** Standard HR row list: one compact row per record, the row opens the record drawer. */
function PayrollRecordRows({
  section,
  items,
  disabled,
  onOpen,
}: {
  section: HrPayrollSection;
  items: HrPayrollItem[];
  disabled: boolean;
  onOpen: (record: HrPayrollItem) => void;
}) {
  const columns = rowColumns(section);
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border border-border bg-card">
      <WorkTable
        paging={false}
        tableId={`app/features/hr/views/hr-payroll-workspace:${section}`}
        className="w-full text-left text-sm"
      >
        <caption className="sr-only">Payroll records</caption>
        <thead className="border-b border-border bg-muted/60">
          <tr>
            {columns.map((c) => (
              <th
                key={c.title}
                scope="col"
                className={`${hrCell} font-semibold ${c.className?.match(/max-\w+:hidden/)?.[0] ?? ""}`}
              >
                {c.title}
              </th>
            ))}
            <th scope="col" className={`${hrCell} font-semibold`}>
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <HrClickableRow key={r.id} disabled={disabled} onOpen={() => onOpen(r)}>
              {columns.map((c) => (
                <td key={c.title} className={`${hrCell} ${c.className ?? ""}`}>
                  {c.cell(r)}
                </td>
              ))}
              <td className={hrCell}>
                <HrStatusPill status={r.status} />
              </td>
            </HrClickableRow>
          ))}
        </tbody>
      </WorkTable>
    </div>
  );
}
export function HrPayrollWorkspace({
  page,
  onNavigate,
  initialReference,
}: {
  page: Page;
  onNavigate: Navigate;
  initialReference?: string | undefined;
}) {
  const [workPageSize, setWorkPageSize] = useState(25);
  const initial = payrollNavigationContext(initialReference);
  const { api, session, csrfToken, loading } = useSession(),
    client = useMemo(() => new HrApiClient(api), [api]),
    [section, , group] = payrollPages[page],
    permissions = session?.user.permissions ?? [],
    canRead = permissions.includes("hr.payroll." + group + ".read");
  const [choice] = useState(initial?.company_id ?? ""),
    [month, setMonth] = useState(initial?.month ?? localDate().slice(0, 7) + "-01"),
    [search, setSearch] = useState(""),
    [employeeSearch, setEmployeeSearch] = useState(""),
    [offset, setOffset] = useState(0),
    [revision, setRevision] = useState(0),
    [editing, setEditing] = useState(false),
    [selected, setSelected] = useState<HrPayrollItem | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const companies = useAttendanceRead(canRead ? "payroll-companies" : null, () => client.companies()),
    company = companies.data?.items.some((c) => c.id === choice) ? choice : (companies.data?.items[0]?.id ?? ""),
    query = { company_id: company, section, month, search, limit: workPageSize, offset },
    records = useAttendanceRead(canRead && company ? JSON.stringify([query, revision]) : null, () =>
      client.payrollWorkspace(query),
    );
  const options = useAttendanceRead(
    canRead && company && section in kinds ? JSON.stringify([company, employeeSearch, month, revision]) : null,
    () => client.payrollOptions({ company_id: company, on_date: month, search: employeeSearch }),
  );
  const guard = useRef(false),
    retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const save: Save = async (input, operation) => {
    if (guard.current) return false;
    guard.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const fingerprint = JSON.stringify(input);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const result = await operation(retry.current.key);
      retry.current = null;
      setNotice("Saved · " + name(result.status) + " · version " + result.version);
      setRevision((v) => v + 1);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The Payroll change could not be saved.");
      return false;
    } finally {
      guard.current = false;
      setBusy(false);
    }
  };
  if (loading) return <div className={panel}>Loading Payroll workspace…</div>;
  if (!canRead) return <div className={panel}>You do not have permission to view this Payroll screen.</div>;
  return (
    <div
      aria-label="Payroll workspace"
      className="grid min-w-0 gap-5 font-sans [&_p]:mb-0 [&_h2]:mb-0 [&_h3]:mb-0 [&_dd]:font-sans! [&_select]:font-normal! [&_textarea]:font-normal! [&_input]:font-normal!"
    >
      <section className={panel}>
        <div className="grid min-w-0 items-end gap-4 md:grid-cols-[minmax(9.5rem,11rem)_minmax(0,1fr)_auto]">
          <Field title="Payroll month">
            <Input
              type="month"
              className="box-border! min-w-0! max-w-full!"
              disabled={editing || !!selected || busy}
              value={month.slice(0, 7)}
              onChange={(e) => {
                if (e.target.value) {
                  setMonth(e.target.value + "-01");
                  setOffset(0);
                }
              }}
            />
          </Field>
          <Field title="Search records">
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
              placeholder="Code, employee or reference"
              maxLength={120}
            />
          </Field>
          {section in kinds && permissions.includes("hr.payroll." + group + ".manage") && (
            <Button
              className="w-full text-primary-foreground! md:w-auto"
              disabled={editing || busy || !company || !!selected}
              onClick={() => setEditing(true)}
            >
              <Plus className="h-4 w-4" />
              {section === "components" ? "New pay component" : `New ${name(kinds[section as keyof typeof kinds])}`}
            </Button>
          )}
        </div>
      </section>
      {companies.data && !companies.data.items.length && (
        <div className={panel}>No authorized company is available.</div>
      )}
      <Message error={companies.error || records.error || options.error || error} />
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-[var(--nx-success-border)] bg-[var(--nx-success-soft)] p-3 text-sm text-[var(--nx-success-text)]"
        >
          {notice}
        </div>
      )}
      {editing ? (
        <HrRecordDrawer
          title={section === "components" ? "New pay component" : `New ${name(kinds[section as keyof typeof kinds])}`}
          open
          busy={busy}
          error={error}
          notice={notice}
          onClose={() => setEditing(false)}
        >
          <RecordEditor
            key={section + company}
            section={section as keyof typeof kinds}
            company={company}
            month={month}
            options={options.data}
            records={records.data?.items ?? []}
            search={employeeSearch}
            setSearch={setEmployeeSearch}
            save={save}
            client={client}
            csrf={csrfToken}
            busy={busy}
            onClose={() => setEditing(false)}
          />
        </HrRecordDrawer>
      ) : null}
      {selected ? (
        <HrRecordDrawer
          title={selected.title}
          description={`${selected.reference} · Review the record and its available governed actions.`}
          open
          busy={busy}
          error={error}
          notice={notice}
          onClose={() => setSelected(null)}
        >
          <RecordDetail
            onNavigate={onNavigate}
            actorId={session?.user.id ?? ""}
            key={selected.id}
            record={{ ...selected, details: { ...selected.details, company_id: company } }}
            section={section}
            permissions={permissions}
            save={save}
            client={client}
            csrf={csrfToken}
            busy={busy}
            close={() => setSelected(null)}
          />
        </HrRecordDrawer>
      ) : null}
      {records.loading ? (
        <div role="status" className={panel}>
          Loading Payroll records…
        </div>
      ) : !records.data?.items.length ? (
        <div className={panel + " py-10 text-center"}>
          <Wallet className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <h3 className="font-semibold">No matching records</h3>
          <p className="mt-2 text-sm text-muted-foreground">
            {section in kinds
              ? "Choose a company or create the first governed record."
              : "This view shows persisted Payroll records when their workflow has produced them."}
          </p>
        </div>
      ) : section !== "structures" ? (
        <PayrollRecordRows
          section={section}
          items={records.data.items}
          disabled={editing || busy}
          onOpen={(r) => {
            setSelected(r);
            setError("");
          }}
        />
      ) : (
        <div className="grid min-w-0 gap-3 lg:grid-cols-2">
          {records.data.items.map((r) => (
            <article key={r.id} className={panel + " flex min-w-0 flex-col gap-4"}>
              <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-all text-xs text-muted-foreground">{r.reference}</p>
                  <h3 className="mt-1 break-words font-semibold">{r.title}</h3>
                </div>
                <State value={r.status} />
              </header>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">{r.amount ? "Amount" : "Components"}</p>
                  <p className="mt-1 break-words font-mono tabular-nums">
                    {r.amount ? r.amount + " " + (r.currency_code ?? "") : r.lines.length || "—"}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Effective</p>
                  <p className="mt-1">
                    {r.effective_from ?? "Configuration"}
                    {r.effective_to ? " → " + r.effective_to : ""}
                  </p>
                </div>
              </div>
              <Button
                variant="outline"
                className="mt-auto justify-between"
                disabled={editing || busy}
                onClick={() => {
                  setSelected(r);
                  setError("");
                }}
              >
                Open record
                <ArrowRight className="h-4 w-4" />
              </Button>
            </article>
          ))}
        </div>
      )}
      {records.data && (
        <WorkOffsetPagination
          busy={!!(busy || records.loading)}
          total={records.data.total}
          offset={offset}
          size={workPageSize}
          previousDisabled={!!(offset === 0 || busy || records.loading)}
          nextDisabled={!!(offset + workPageSize >= records.data.total || busy || records.loading)}
          onSizeChange={(size) => {
            setWorkPageSize(size);
            setOffset(0);
          }}
          onPrevious={() => setOffset((v) => Math.max(0, v - workPageSize))}
          onNext={() => setOffset((v) => v + workPageSize)}
        />
      )}
      {section === "components" && company && (
        <details className={panel}>
          <summary className="cursor-pointer font-semibold">Statutory company &amp; employee setup</summary>
          <div className="mt-5">
            <HrPayrollLocalizationSetup key={company} company={company} onDate={month} />
          </div>
        </details>
      )}
    </div>
  );
}
