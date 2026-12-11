import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assistantAnswerSchema,
  createHrPayrollRecordSchema,
  hrPayrollJournalActionSchema,
  hrPayrollPaymentActionSchema,
  hrPayrollRecordActionSchema,
  hrPayrollRunActionSchema,
  hrPayslipReleaseSchema,
  type AssistantAnswer,
} from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import type { ActionSources } from "../../server/api/src/modules/assistant/actions/definitions.js";
import {
  confirmAction,
  continueAction,
  startAction,
  type ActionRuntime,
} from "../../server/api/src/modules/assistant/actions/engine.js";
import { matchActionRequest, matchStepRequest } from "../../server/api/src/modules/assistant/actions/requests.js";
import { aboutPeople } from "../../server/api/src/modules/assistant/privacy.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { MemoryActions } from "./assistant-action-memory.js";

/**
 * Phase H (H9): payroll from the chat — pay components and salary structures, payroll
 * adjustments, loans and salary advances, and each month's run, journal, salary payments
 * and payslips, with Payroll's maker-checker; and the payroll questions. All private.
 */
const company = "company-a";
const conversationId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f93";
const today = "2026-12-04";
const month = "2026-11-01";
const everything = [
  "hr.employee.read",
  ...["setup", "salary", "adjustment", "loan"].flatMap((area) =>
    ["read", "manage", "approve"].map((verb) => `hr.payroll.${area}.${verb}`),
  ),
  "hr.payroll.period.read",
  "hr.payroll.period.manage",
  "hr.payroll.period.approve",
  "hr.payroll.recalculate",
  "hr.payroll.result.read",
  "hr.attendance.payroll_input.read",
  "hr.payroll.report.read",
  "finance.journal.read",
  "finance.journal.create",
  "finance.journal.post",
  "workflow.approval.approve",
  "workflow.approval.reject",
  "hr.payroll.payment.read",
  "hr.payroll.payment.manage",
  "hr.payroll.payment.confirm",
  "banking.payment.read",
  "hr.payroll.payslip.read",
  "hr.payroll.payslip.release",
];
const actor = (userId = "maker", granted = everything, extra: Record<string, string> = {}): BankingActorContext =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId, permissions: granted },
    ...extra,
  }) as unknown as BankingActorContext;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Row = Record<string, unknown>;

const staff = [
  { id: "e-111", employee_number: "EMP-111", display_name: "Ali Raza", cost: "cc-1" },
  { id: "e-112", employee_number: "EMP-112", display_name: "Sara Khan", cost: "cc-2" },
];
const centres: Record<string, { code: string; name: string }> = {
  "cc-1": { code: "CC-001", name: "Head Office" },
  "cc-2": { code: "CC-002", name: "Plant" },
};
const accounts = [
  { id: "acc-exp", label: "5100 · Salaries", type: "expense" },
  { id: "acc-liab", label: "2100 · Payroll deductions", type: "liability" },
];

/** Payroll in memory, with the rules HR's payroll repositories enforce. */
function fakePayroll(options: { components?: boolean; attendance?: boolean; policies?: number } = {}) {
  const calls: string[] = [];
  let next = 100;
  const counters: Record<string, number> = {};
  const code = (prefix: string) => {
    counters[prefix] = (counters[prefix] ?? 0) + 1;
    return `${prefix}-${String(counters[prefix]).padStart(3, "0")}`;
  };
  const components: Row[] =
    options.components === false
      ? []
      : [
          {
            id: "c-1",
            code: code("PAY"),
            name: "Basic Salary",
            kind: "earning",
            method: "fixed",
            position: 1,
            status: "active",
          },
          {
            id: "c-2",
            code: code("PAY"),
            name: "Loan Recovery",
            kind: "deduction",
            method: "fixed",
            position: 2,
            status: "active",
          },
          {
            id: "c-3",
            code: code("PAY"),
            name: "Bonus",
            kind: "earning",
            method: "fixed",
            position: 3,
            status: "active",
          },
        ];
  const structures: Row[] = [];
  const adjustments: Row[] = [];
  const loans: Row[] = [];
  const workflow = (row: Row) => ({ ...row, version: 1, created_by: row.created_by, submitted_by: null });
  const user = (context: BankingActorContext) => context.actor.userId;
  const needs = (context: BankingActorContext, ...permissions: string[]) => {
    for (const permission of permissions)
      if (!context.actor.permissions.includes(permission))
        throw fail(403, "The required Payroll permission is missing.");
  };
  const person = (id: unknown) => staff.find((entry) => entry.id === id);
  const componentOf = (id: unknown) => components.find((entry) => entry.id === id);
  const itemOf = (section: string, row: Row) => {
    const who = person(row.employee_id);
    const lines =
      section === "structures"
        ? (row.items as Row[]).map((item) => ({
            label: String(componentOf(item.component_id)?.name),
            amount: (item.amount as string | null) ?? null,
            description: String(item.formula ?? componentOf(item.component_id)?.code),
          }))
        : [];
    return {
      id: String(row.id),
      title: String(row.name ?? (who ? `${who.employee_number} ${who.display_name}` : "Payroll record")),
      reference: String(row.code),
      status: String(row.status),
      version: Number(row.version ?? 1),
      workflow_managed: true,
      source_hash: hash({ row, lines }),
      created_by: String(row.created_by ?? "system"),
      submitted_by: (row.submitted_by as string | null) ?? null,
      employee_id: who?.id ?? null,
      employee_name: who ? `${who.employee_number} ${who.display_name}` : null,
      currency_code: (row.currency_code as string | null) ?? null,
      amount: (row.principal as string | undefined) ?? (row.amount as string | undefined) ?? null,
      effective_from: (row.effective_month as string | undefined) ?? (row.start_month as string | undefined) ?? null,
      effective_to: null,
      details: {
        ...(section === "components" ? { kind: row.kind, method: row.method, position: String(row.position) } : {}),
        ...(section === "loans"
          ? {
              instalment_count: String(row.instalment_count),
              loan_kind: String(row.loan_kind),
              recovered: "0.0000",
              outstanding: ["approved", "active"].includes(String(row.status)) ? String(row.principal) : "0",
            }
          : {}),
        ...(who ? { employee_number: who.employee_number, employee_display_name: who.display_name } : {}),
      } as Record<string, string | null>,
      history: [],
      lines,
    };
  };
  const tables: Record<string, Row[]> = { components, structures, adjustments, loans };

  // The month's run, journal, salary payments and payslips.
  const policies = Array.from({ length: options.policies ?? 1 }, (_, index) => ({
    id: `policy-${index + 1}`,
    currency_code: index ? "USD" : "PKR",
    money_scale: 2,
    rounding_mode: "half_up",
    net_payable_account_id: "acc-liab",
  }));
  let period: Row | null = null;
  let journal: Row | null = null;
  let batch: Row | null = null;
  const results: Row[] = [];
  const payments: Row[] = [];
  const releases = new Set<string>();
  const runHash = () => hash({ period, journal, batch, results, payments, releases: [...releases] });
  const runMakers = () => [period?.created_by, period?.calculated_by, period?.submitted_by];

  const hr = {
    listEmployees: async (_context: BankingActorContext, query: { search?: string }) => ({
      items: staff
        .filter(
          (entry) =>
            !query.search ||
            [entry.employee_number, entry.display_name].some((value) =>
              value.toLowerCase().includes(query.search!.toLowerCase()),
            ),
        )
        .map((entry) => ({ ...entry, status: "active", company_id: company })),
      total: staff.length,
    }),
    getPayrollOptions: async (_context: BankingActorContext, query: { search: string }) => ({
      employees: staff
        .filter((entry) =>
          `${entry.employee_number} ${entry.display_name}`.toLowerCase().includes(query.search.toLowerCase()),
        )
        .map((entry) => ({ id: entry.id, label: `${entry.employee_number} · ${entry.display_name}` })),
      accounts,
      components: components
        .filter((entry) => entry.status === "active")
        .map((entry) => ({
          id: String(entry.id),
          label: `${entry.code} · ${entry.name}`,
          kind: entry.kind,
          method: entry.method,
        })),
      structures: structures
        .filter((entry) => entry.status === "active")
        .map((entry) => ({
          id: String(entry.id),
          label: `${entry.code} · ${entry.name}`,
          currency_code: entry.currency_code,
        })),
      truncated: false,
    }),
    getPayrollWorkspace: async (
      context: BankingActorContext,
      query: { section: string; month: string; search: string; limit: number; offset: number },
    ) => {
      needs(
        context,
        `hr.payroll.${{ components: "setup", structures: "salary", adjustments: "adjustment", loans: "loan" }[query.section]}.read`,
      );
      const wanted = query.search.toLowerCase();
      const rows = (tables[query.section] ?? [])
        .filter((row) => query.section !== "adjustments" || row.effective_month === query.month)
        .map((row) => itemOf(query.section, row))
        .filter(
          (item) =>
            !wanted ||
            [item.id, item.reference, item.title, item.employee_name ?? ""].some((value) =>
              value.toLowerCase().includes(wanted),
            ),
        );
      return {
        company_id: company,
        section: query.section,
        month: query.month,
        items: rows.slice(query.offset, query.offset + query.limit),
        total: rows.length,
        limit: query.limit,
        offset: query.offset,
        notices: [],
      };
    },
    createPayrollRecord: async (context: BankingActorContext, input: Row) => {
      const checked = createHrPayrollRecordSchema.parse(input) as Row;
      const area = { component: "setup", structure: "salary", adjustment: "adjustment", loan: "loan" }[
        String(checked.kind)
      ]!;
      needs(context, `hr.payroll.${area}.manage`);
      calls.push(`create ${JSON.stringify(checked)}`);
      const id = `payroll-${String(checked.kind)}-${++next}`;
      const base = { id, created_by: user(context), version: 1, submitted_by: null };
      if (checked.kind === "component") {
        const account = accounts.find((entry) => entry.id === checked.account_id);
        if (account?.type !== (checked.component_kind === "earning" ? "expense" : "liability"))
          throw fail(409, "Choose an active posting account of the correct type from this company.");
        components.push({
          ...base,
          code: code("PAY"),
          name: checked.name,
          kind: checked.component_kind,
          method: checked.method,
          formula: checked.formula,
          position: checked.position,
          status: "active",
        });
        return { id, company_id: company, status: "active", version: 1 };
      }
      if (checked.kind === "structure") {
        structures.push({
          ...base,
          code: code("SAL"),
          name: checked.name || "SAL",
          currency_code: checked.currency_code,
          items: checked.items,
          status: "active",
        });
        return { id, company_id: company, status: "active", version: 1 };
      }
      if (checked.kind === "adjustment") {
        adjustments.push(
          workflow({
            ...base,
            code: code("ADJ"),
            employee_id: checked.employee_id,
            component_id: checked.component_id,
            effective_month: checked.effective_month,
            amount: checked.amount,
            status: "draft",
          }),
        );
        return { id, company_id: company, status: "draft", version: 1 };
      }
      const component = componentOf(checked.component_id);
      if (component?.kind !== "deduction" || component.method !== "fixed")
        throw fail(409, "Loan recovery requires an active fixed deduction component.");
      loans.push(
        workflow({
          ...base,
          code: code(checked.loan_kind === "advance" ? "ADV" : "LN"),
          employee_id: checked.employee_id,
          component_id: checked.component_id,
          currency_code: checked.currency_code,
          principal: checked.principal,
          start_month: checked.start_month,
          instalment_count: checked.instalment_count,
          loan_kind: checked.loan_kind,
          status: "draft",
        }),
      );
      return { id, company_id: company, status: "draft", version: 1 };
    },
    actOnPayrollRecord: async (context: BankingActorContext, id: string, input: Row) => {
      const checked = hrPayrollRecordActionSchema.parse(input) as Row;
      calls.push(`act ${JSON.stringify(checked)}`);
      const section = String(checked.section);
      const row = tables[section]!.find((entry) => entry.id === id)!;
      const area = { components: "setup", structures: "salary", adjustments: "adjustment", loans: "loan" }[section]!;
      const act = String(checked.action);
      needs(context, `hr.payroll.${area}.${["approve", "reject"].includes(act) ? "approve" : "manage"}`);
      const before = itemOf(section, row);
      if (before.version !== checked.expected_version || before.source_hash !== checked.source_hash)
        throw fail(409, "Payroll source terms changed. Refresh and review again.");
      const me = user(context);
      let status: string;
      if (act === "activate" || act === "deactivate") {
        status = act === "activate" ? "active" : "inactive";
        if (
          section === "components" &&
          status === "inactive" &&
          structures.some(
            (structure) =>
              structure.status === "active" && (structure.items as Row[]).some((item) => item.component_id === id),
          )
        )
          throw fail(409, "An active salary structure still uses this component.");
      } else if (act === "submit" && row.status === "draft") {
        if (row.created_by !== me) throw fail(403, "The required Payroll permission is missing.");
        status = "submitted";
        row.submitted_by = me;
      } else if (
        (act === "approve" || act === "reject") &&
        (row.status === "submitted" || (act === "approve" && row.status === "rejected" && section === "loans"))
      ) {
        if ([row.created_by, row.submitted_by].includes(me))
          throw fail(403, "An independent approver or an explicit governed super-administrator override is required.");
        status = act === "approve" ? "approved" : "rejected";
      } else if (act === "cancel" && ["draft", "submitted"].includes(String(row.status)) && section !== "adjustments") {
        if (row.created_by !== me) throw fail(403, "The required Payroll permission is missing.");
        status = "cancelled";
      } else throw fail(409, "This action is unavailable for the current Payroll state.");
      Object.assign(row, { status, version: Number(row.version ?? 1) + 1 });
      return { id, company_id: company, status, version: Number(row.version) };
    },

    getPayrollRunWorkspace: async (context: BankingActorContext, query: { month: string }) => {
      needs(context, "hr.payroll.period.read");
      const p = query.month === month ? period : null;
      const me = user(context);
      const allowed: string[] = [];
      const has = (permission: string) => context.actor.permissions.includes(permission);
      const makers = runMakers();
      if (
        !p &&
        query.month === month &&
        policies.length &&
        options.attendance !== false &&
        has("hr.payroll.period.manage")
      )
        allowed.push("open");
      if (p && ["open", "calculated"].includes(String(p.state)) && has("hr.payroll.recalculate"))
        allowed.push("calculate");
      if (p?.state === "calculated" && [p.created_by, p.calculated_by].includes(me)) allowed.push("submit");
      if (p?.state === "under_review" && has("hr.payroll.period.approve") && !makers.includes(me))
        allowed.push("return", "approve");
      const total = p && Number(p.run_number) > 0 ? results.length : 0;
      return {
        review_access: p?.state === "under_review" ? (makers.includes(me) ? "forbidden" : "independent") : null,
        supplemental_totals: null,
        company_id: company,
        month: query.month,
        source_hash: runHash(),
        period: p
          ? {
              id: "period-1",
              state: p.state,
              version: p.version,
              run_number: p.run_number,
              currency_code: "PKR",
              created_by: p.created_by,
              calculated_by: p.calculated_by ?? null,
              submitted_by: p.submitted_by ?? null,
              approved_by: p.approved_by ?? null,
              review_hash: null,
            }
          : null,
        attendance:
          options.attendance === false
            ? { id: "att", state: "hr_review", source_hash: null, input_count: 0, evidence_versions: [] }
            : {
                id: "att",
                state: "locked",
                source_hash: "a".repeat(64),
                input_count: 2,
                evidence_versions: ["attendance_close_v5"],
              },
        policies,
        accounts: [],
        currencies: [],
        employees: [],
        total,
        limit: 1,
        offset: 0,
        totals: total
          ? {
              gross: results.reduce((sum, row) => sum + Number(row.gross), 0).toFixed(4),
              deductions: results.reduce((sum, row) => sum + Number(row.deductions), 0).toFixed(4),
              net: results.reduce((sum, row) => sum + Number(row.net), 0).toFixed(4),
              employer_contributions: "0.0000",
              currency_code: "PKR",
            }
          : null,
        blocked: [],
        allowed_actions: allowed,
        history: [],
      };
    },
    actOnPayrollRun: async (context: BankingActorContext, input: Row) => {
      const checked = hrPayrollRunActionSchema.parse(input) as Row;
      calls.push(`run ${JSON.stringify(checked)}`);
      if (checked.source_hash !== runHash() || checked.expected_version !== Number(period?.version ?? 0))
        throw fail(409, "Payroll context changed. Refresh the source and review again.");
      const me = user(context);
      const act = String(checked.action);
      if (act === "open") {
        if (!policies.some((policy) => policy.id === checked.policy_id))
          throw fail(409, "Choose an active governed Payroll policy.");
        period = { state: "open", version: 1, run_number: 0, created_by: me, policy_id: checked.policy_id };
      } else if (act === "calculate") {
        results.splice(
          0,
          results.length,
          ...staff.map((entry, index) => ({
            id: `result-${index + 1}`,
            employee_id: entry.id,
            cost: entry.cost,
            gross: index ? "60000.0000" : "100000.0000",
            deductions: index ? "5000.0000" : "10000.0000",
            net: index ? "55000.0000" : "90000.0000",
          })),
        );
        Object.assign(period!, { state: "calculated", calculated_by: me, run_number: Number(period!.run_number) + 1 });
      } else if (act === "submit") {
        if (![period!.created_by, period!.calculated_by].includes(me))
          throw fail(403, "The Payroll maker must submit this calculated run.");
        Object.assign(period!, { state: "under_review", submitted_by: me });
      } else {
        if (runMakers().includes(me))
          throw fail(403, "Independent Payroll review or an explicit governed administrator override is required.");
        Object.assign(period!, act === "approve" ? { state: "approved", approved_by: me } : { state: "open" });
      }
      period!.version = Number(period!.version) + (act === "open" ? 0 : 1);
      return { id: "period-1", company_id: company, status: period!.state, version: period!.version };
    },
    getPayrollJournalWorkspace: async (
      context: BankingActorContext,
      query: { month: string; posting_date?: string },
    ) => {
      needs(context, "hr.payroll.report.read", "hr.payroll.result.read", "finance.journal.read");
      const me = user(context);
      const makers = [...runMakers(), journal?.created_by];
      const allowed: string[] = [];
      if (period?.state === "approved" && (!journal || journal.state === "rejected")) allowed.push("prepare");
      if (journal && ["prepared", "accepted"].includes(String(journal.state)) && !makers.includes(me))
        allowed.push("reject");
      if (journal?.state === "prepared" && !makers.includes(me)) allowed.push("accept");
      if (journal?.state === "accepted" && ![...makers, journal.accepted_by, period?.approved_by].includes(me))
        allowed.push("post");
      const posting = (journal?.posting_date as string | undefined) ?? query.posting_date ?? "2026-11-30";
      return {
        company_id: company,
        month: query.month,
        posting_date: posting,
        source_hash: hash({ h: runHash(), posting }),
        period: period
          ? { id: "period-1", state: period.state, run_number: period.run_number, version: period.version }
          : null,
        proposal: journal
          ? {
              id: "journal-1",
              state: journal.state,
              version: journal.version,
              revision: 1,
              workflow_managed: true,
              created_by: journal.created_by,
              accepted_by: journal.accepted_by ?? null,
              rejected_by: null,
              posted_by: null,
              external_journal_id: null,
              external_entry_number: journal.state === "posted" ? "JV-2026-00000042" : null,
              accounting_event_id: null,
              source_results_hash: "x",
              source_evidence: {},
            }
          : null,
        currency_code: "PKR",
        base_currency: "PKR",
        exchange_rate_id: null,
        exchange_rate: null,
        totals: {
          debit: "160000.0000",
          credit: "160000.0000",
          net: "145000.0000",
          employer_contributions: "0.0000",
          employee_count: results.length,
        },
        lines: [],
        dimension_requirements: [],
        cost_centres: [],
        cost_centres_truncated: false,
        blocked: [],
        allowed_actions: allowed,
        history: [],
      };
    },
    actOnPayrollJournal: async (context: BankingActorContext, input: Row) => {
      const checked = hrPayrollJournalActionSchema.parse(input) as Row;
      calls.push(`journal ${JSON.stringify(checked)}`);
      const posting = (journal?.posting_date as string | undefined) ?? String(checked.posting_date);
      if (checked.source_hash !== hash({ h: runHash(), posting })) throw fail(409, "Journal evidence changed.");
      const me = user(context);
      const act = String(checked.action);
      if (act === "prepare")
        journal = { state: "prepared", version: 1, created_by: me, posting_date: checked.posting_date };
      else if (act === "accept")
        Object.assign(journal!, { state: "accepted", accepted_by: me, version: Number(journal!.version) + 1 });
      else if (act === "reject") Object.assign(journal!, { state: "rejected", version: Number(journal!.version) + 1 });
      else {
        Object.assign(journal!, { state: "posted", version: Number(journal!.version) + 1 });
        period!.state = "posted";
      }
      return { id: "journal-1", company_id: company, status: journal!.state, version: journal!.version };
    },
    getPayrollPaymentWorkspace: async (context: BankingActorContext, query: { month: string }) => {
      needs(context, "hr.payroll.payment.read");
      const me = user(context);
      const independent = ![...runMakers(), batch?.created_by].includes(me);
      const allowed: string[] = [];
      if (period?.state === "posted" && (!batch || batch.state === "cancelled")) allowed.push("prepare");
      if (batch?.state === "draft" && independent) allowed.push("approve", "reject");
      const net = results.reduce((sum, row) => sum + Number(row.net), 0);
      const confirmed = payments
        .filter((row) => row.state === "confirmed")
        .reduce((sum, row) => sum + Number(row.amount), 0);
      return {
        company_id: company,
        month: query.month,
        source_hash: hash({ h: runHash(), batch }),
        currency_code: "PKR",
        period: period ? { id: "period-1", state: period.state, run_number: period.run_number } : null,
        accrual_journal_id: null,
        net_payable_account_id: "acc-liab",
        batch: batch
          ? {
              id: "batch-1",
              reference: "SPB-001",
              state: batch.state,
              version: batch.version,
              workflow_managed: true,
              created_by: batch.created_by,
              approved_by: null,
            }
          : null,
        totals: {
          net: net.toFixed(4),
          confirmed: confirmed.toFixed(4),
          outstanding: (net - confirmed).toFixed(4),
          employee_count: results.length,
          zero_net_count: 0,
        },
        payments: payments.map((row) => ({
          ...row,
          can_confirm: batch?.state === "released" && independent && row.state === "pending",
        })),
        bank_lines:
          batch?.state === "released"
            ? payments.map((row, index) => ({
                id: `line-${index + 1}`,
                payment_id: `bp-${index + 1}`,
                reference: `BP-2026-0000010${index + 1}`,
                payment_reference: String(row.id),
                employee_id: String(row.employee_id),
                amount: String(row.amount),
                posting_date: "2026-12-02",
                currency_code: "PKR",
              }))
            : [],
        bank_lines_truncated: false,
        blocked: [],
        allowed_actions: allowed,
        history: [],
      };
    },
    actOnPayrollPayment: async (context: BankingActorContext, input: Row) => {
      const checked = hrPayrollPaymentActionSchema.parse(input) as Row;
      calls.push(`payment ${JSON.stringify(checked)}`);
      if (checked.source_hash !== hash({ h: runHash(), batch })) throw fail(409, "Payment evidence changed.");
      const me = user(context);
      const act = String(checked.action);
      if (act === "prepare") {
        batch = { state: "draft", version: 1, created_by: me };
        payments.splice(
          0,
          payments.length,
          ...results.map((row, index) => {
            const who = person(row.employee_id)!;
            return {
              id: `pay-${index + 1}`,
              result_id: row.id,
              employee_id: who.id,
              employee_name: who.display_name,
              employee_number: who.employee_number,
              amount: row.net,
              state: "pending",
              bank_reference: null,
              confirmed_on: null,
              bank_payment_id: null,
              bank_payment_line_id: null,
              journal_id: null,
            };
          }),
        );
      } else if (act === "confirm") {
        if ([...runMakers(), batch!.created_by].includes(me))
          throw fail(403, "An independent officer must approve or confirm this salary batch.");
        Object.assign(
          payments.find((row) => row.id === checked.payment_id)!,
          {
            state: "confirmed",
            bank_reference: checked.bank_reference,
            bank_payment_line_id: checked.bank_payment_line_id,
            confirmed_on: checked.confirmed_on,
          },
        );
        if (payments.every((row) => row.state === "confirmed")) batch!.state = "paid";
      } else {
        if ([...runMakers(), batch!.created_by].includes(me))
          throw fail(403, "An independent officer must approve or confirm this salary batch.");
        Object.assign(batch!, {
          state: act === "approve" ? "released" : "cancelled",
          version: Number(batch!.version) + 1,
        });
      }
      return { id: "batch-1", company_id: company, status: batch!.state, version: batch!.version };
    },
    getPayslipWorkspace: async (
      context: BankingActorContext,
      query: { month: string; search: string; state: string },
    ) => {
      needs(context, "hr.payroll.payslip.read", "hr.payroll.result.read");
      const me = user(context);
      const posted = Boolean(period && ["posted", "paid", "closed"].includes(String(period.state)));
      const can =
        posted && !runMakers().includes(me) && context.actor.permissions.includes("hr.payroll.payslip.release");
      const rows = (query.month === month ? results : []).map((row) => {
        const who = person(row.employee_id)!;
        const released = releases.has(String(row.id));
        return {
          result_id: String(row.id),
          employee_id: who.id,
          employee_number: who.employee_number,
          employee_name: who.display_name,
          currency_code: "PKR",
          gross: String(row.gross),
          deductions: String(row.deductions),
          net: String(row.net),
          state: released ? "released" : "pending",
          release_id: released ? `rel-${row.id}` : null,
          released_at: released ? "2026-12-03T10:00:00Z" : null,
          can_release: can && !released,
        };
      });
      const items = rows.filter(
        (row) =>
          (query.state === "all" || row.state === query.state) &&
          (!query.search ||
            `${row.employee_number} ${row.employee_name}`.toLowerCase().includes(query.search.toLowerCase())),
      );
      return {
        company_id: company,
        month: query.month,
        source_hash: hash({ h: runHash(), released: [...releases] }),
        period:
          query.month === month && period
            ? { id: "period-1", state: period.state, run_number: period.run_number }
            : null,
        items,
        total: items.length,
        limit: 50,
        offset: 0,
        counts: { results: rows.length, released: releases.size, pending: rows.length - releases.size },
        can_release: can,
        blocked: posted ? [] : ["Post the governed Payroll accrual before releasing payslips."],
        history: [],
      };
    },
    getPayslipDetail: async (_context: BankingActorContext, _company: string, id: string) => {
      const row = results.find((entry) => entry.id === id)!;
      const who = person(row.employee_id)!;
      return {
        document: {
          version: "payslip_v1",
          company: { id: company, code: "CO", name: "Company" },
          employee: { id: who.id, number: who.employee_number, name: who.display_name },
          period: { id: "period-1", month, run_number: Number(period!.run_number) },
          result: {
            id,
            currency: "PKR",
            gross: String(row.gross),
            deductions: String(row.deductions),
            net: String(row.net),
            employer_contributions: "0.0000",
            calculation_hash: "x",
          },
          accrual: null,
          lines: [
            { code: "PAY-001", name: "Basic Salary", kind: "earning", amount: String(row.gross), position: 1 },
            { code: "PAY-002", name: "Loan Recovery", kind: "deduction", amount: String(row.deductions), position: 2 },
          ],
        },
        release: releases.has(id)
          ? {
              id: `rel-${id}`,
              released_by: "checker",
              released_at: "2026-12-03T10:00:00Z",
              publication_hash: null,
              workflow_managed: true,
            }
          : null,
        can_release: false,
      };
    },
    releasePayslips: async (context: BankingActorContext, input: Row) => {
      const checked = hrPayslipReleaseSchema.parse(input) as Row;
      calls.push(`release ${JSON.stringify(checked)}`);
      if (checked.source_hash !== hash({ h: runHash(), released: [...releases] }))
        throw fail(409, "Payslip publication evidence changed.");
      if (runMakers().includes(user(context))) throw fail(403, "An independent officer must release payslips.");
      for (const id of checked.result_ids as string[]) releases.add(id);
      return { released: (checked.result_ids as string[]).length };
    },
    assistantPayrollTotals: async (context: BankingActorContext, query: { month: string }) => {
      needs(context, "hr.payroll.period.read", "hr.payroll.result.read");
      if (!period || query.month !== month) return { period: null, groups: [] };
      const groups = Object.entries(centres)
        .map(([id, centre]) => {
          const rows = results.filter((row) => row.cost === id);
          const total = (key: string) => rows.reduce((sum, row) => sum + Number(row[key]), 0).toFixed(4);
          return {
            ...centre,
            count: rows.length,
            gross: total("gross"),
            deductions: total("deductions"),
            net: total("net"),
            employer_contributions: "0.0000",
          };
        })
        .filter((group) => group.count)
        .sort((a, b) => Number(b.gross) - Number(a.gross));
      return {
        period: { state: String(period.state), run_number: Number(period.run_number), currency_code: "PKR" },
        groups,
      };
    },
  };
  return {
    hr,
    components,
    structures,
    adjustments,
    loans,
    calls,
    state: () => ({ period, journal, batch, payments, releases }),
  };
}
type Fake = ReturnType<typeof fakePayroll>;

const stores = new WeakMap<object, MemoryActions>();
function runtimeFor(fake: Fake, context = actor()): ActionRuntime {
  if (!stores.has(fake.hr)) stores.set(fake.hr, new MemoryActions());
  return {
    action: {
      sources: { people: fake.hr } as unknown as ActionSources,
      context,
      company,
      today: async () => today,
    },
    owner: { tenantId: "tenant-a", companyId: company, userId: context.actor.userId },
    conversationId,
    store: stores.get(fake.hr)!,
  };
}
const action = (answer: AssistantAnswer) => {
  if (answer.status !== "action") throw new Error(`Expected an action, got ${JSON.stringify(answer)}`);
  return answer.action;
};
const help = (answer: AssistantAnswer) => {
  if (answer.status !== "help") throw new Error(`Expected help, got ${JSON.stringify(answer)}`);
  return answer;
};
function recognise(text: string) {
  const step = matchStepRequest(text);
  if (step && "definition" in step) return step;
  const made = matchActionRequest(text);
  if (made?.request) return { definition: made.definition, request: made.request };
  throw new Error(`Not recognised: ${text}`);
}
async function say(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const found = recognise(text);
  for (
    let open = await runtime.store.open(runtime.owner, conversationId);
    open;
    open = await runtime.store.open(runtime.owner, conversationId)
  )
    await runtime.store.update(runtime.owner, open, { state: "cancelled", asking: null });
  let last = await startAction(runtime, found.definition, found.request);
  for (const reply of replies) {
    const open = await runtime.store.open(runtime.owner, conversationId);
    if (!open) break;
    last = await continueAction(runtime, found.definition, open, reply);
  }
  return { definition: found.definition, answer: last };
}
async function run(runtime: ActionRuntime, text: string, replies: string[] = []) {
  const started = await say(runtime, text, replies);
  const pending = action(started.answer);
  expect(pending.state, JSON.stringify(pending)).toBe("awaiting_confirmation");
  const done = await confirmAction(runtime, started.definition, pending.id, pending.version);
  expect(done.state, JSON.stringify(done.result ?? done)).toBe("completed");
  return { ...started, pending, done };
}
const refusal = async (runtime: ActionRuntime, text: string) => {
  const found = recognise(text);
  return help(await startAction(runtime, found.definition, found.request)).message;
};
const sent = (fake: Fake, prefix: string, index = -1) =>
  JSON.parse(
    fake.calls
      .filter((call) => call.startsWith(`${prefix} `))
      .at(index)!
      .slice(prefix.length + 1),
  ) as Row;
const summaryOf = (answer: AssistantAnswer) => JSON.stringify(action(answer).summary);
const maker = (fake: Fake) => runtimeFor(fake, actor("maker"));
const checker = (fake: Fake) => runtimeFor(fake, actor("checker"));
const poster = (fake: Fake) => runtimeFor(fake, actor("poster"));

describe("payroll phrasing (H9)", () => {
  it.each([
    ["create a pay component called Housing Allowance", "hr-pay-component.create"],
    ["add a deduction called EOBI", "hr-pay-component.create"],
    ["create a salary structure called Staff", "hr-salary-structure.create"],
    ["add a bonus of 5,000 for EMP-111", "hr-payroll-adjustment.create"],
    ["add a payroll adjustment for Ali Raza", "hr-payroll-adjustment.create"],
    ["give a loan of 50,000 to EMP-111", "hr-loan.create"],
    ["request a salary advance for EMP-111", "hr-loan.create"],
    ["approve ADJ-001", "hr-payroll-adjustment.approve"],
    ["reject LN-002 because too high", "hr-loan.reject"],
    ["cancel ADV-001", "hr-loan.cancel"],
    ["deactivate pay component PAY-003", "hr-pay-component.deactivate"],
    ["reactivate SAL-001", "hr-salary-structure.activate"],
    ["open payroll for November 2026", "hr-payroll-run.open"],
    ["run payroll for November 2026", "hr-payroll-run.calculate"],
    ["submit payroll for November 2026", "hr-payroll-run.submit"],
    ["return the payroll for November 2026 because figures are wrong", "hr-payroll-run.return"],
    ["approve the payroll run for November 2026", "hr-payroll-run.approve"],
    ["prepare the payroll journal for November 2026", "hr-payroll-journal.prepare"],
    ["accept the payroll journal for November 2026", "hr-payroll-journal.accept"],
    ["post payroll for November 2026", "hr-payroll-journal.post"],
    ["prepare salary payments for November 2026", "hr-payroll-payment.prepare"],
    ["approve the payment batch for November 2026", "hr-payroll-payment.approve"],
    ["confirm the salary payment of EMP-111 for November 2026", "hr-payroll-payment.confirm"],
    ["release payslips for November 2026", "hr-payslip.release"],
    ["release the payslip of EMP-111 for November 2026", "hr-payslip.release"],
  ])("%s → %s", (text, id) => {
    expect(recognise(text).definition.id).toBe(id);
  });

  it("reads what was said, and leaves salaries, leave and banking to their own steps", () => {
    expect(recognise("add a bonus of 5,000 for EMP-111").request).toEqual({
      fields: { employee: "EMP-111", amount: "5000" },
    });
    expect(recognise("give a loan of 50,000 to EMP-111").request).toEqual({
      fields: { loan_kind: "loan", employee: "EMP-111", principal: "50000" },
    });
    expect(recognise("return the payroll for November 2026 because figures are wrong").request).toEqual({
      identifier: "November 2026",
      fields: { reason: "figures are wrong" },
    });
    expect(recognise("approve payroll").request).toEqual({});
    expect(recognise("approve salary SLA-001").definition.id).toBe("salary.approve");
    expect(recognise("approve salary for Ali Raza").definition.id).toBe("salary.approve");
    expect(recognise("cancel leave LVR-002").definition.id).toBe("hr-leave-request.cancel");
    expect(recognise("post BP-2026-00000012").definition.id).toBe("bank-payment.post");
    // A bank reconciliation has adjustments too: a bare "adjustment" is payroll's only by its code.
    expect(recognise("approve adjustment ADJ-1A2B3C4D").definition.id).toBe("bank-reconciliation-adjustment.approve");
    expect(recognise("approve adjustment ADJ-001").definition.id).toBe("hr-payroll-adjustment.approve");
    expect(recognise("cancel the loan of Ali Raza")).toMatchObject({
      definition: { id: "hr-loan.cancel" },
      request: { identifier: "Ali Raza" },
    });
  });

  it("keeps payroll private", () => {
    for (const text of [
      "create a pay component called Housing Allowance",
      "add a deduction called EOBI",
      "approve ADJ-001",
      "give a loan of 50,000 to Ali Raza",
      "what is Ali Raza's loan balance",
      "loan balance of Sara Khan",
      "approve the payment batch for November 2026",
      "payslip of Sara Khan for November 2026",
      "payroll totals by cost centre",
      "cancel the loan of Ali Raza",
      "approve payroll adjustment for Sara Khan",
    ])
      expect(aboutPeople(text), text).toBe(true);
  });
});

describe("pay components and salary structures (H9)", () => {
  it("creates a component with the screen's defaults, after the existing ones", async () => {
    const fake = fakePayroll();
    const made = await run(maker(fake), "create a pay component called Housing Allowance", [
      "Earning",
      "skip",
      "skip",
      "5100 · Salaries",
      "skip",
      "skip",
      "skip",
    ]);
    expect(made.done.message).toContain("PAY-004");
    expect(sent(fake, "create")).toMatchObject({
      kind: "component",
      code: "AUTO",
      name: "Housing Allowance",
      component_kind: "earning",
      method: "fixed",
      formula: null,
      taxable: false,
      prorated: false,
      account_id: "acc-exp",
      position: 4,
    });
  });

  it("checks a formula against the components calculated before it", async () => {
    const fake = fakePayroll();
    const runtime = maker(fake);
    const wrong = await say(runtime, "create a pay component called Overtime Pay", [
      "Earning",
      "Formula",
      "2",
      "[PAY-003] * 2",
    ]);
    expect(action(wrong.answer).note ?? action(wrong.answer).prompt).toMatch(
      /unavailable or forward component|Codes calculated before it: PAY-001/,
    );
    await run(runtime, "create a pay component called Overtime Pay", [
      "Earning",
      "Formula",
      "5",
      "[PAY-001] / CALENDAR_DAYS * 2",
      "Salaries",
      "Yes",
      "No",
      "skip",
    ]);
    expect(sent(fake, "create")).toMatchObject({
      method: "formula",
      formula: "[PAY-001] / CALENDAR_DAYS * 2",
      position: 5,
      taxable: true,
    });
    // A deduction posts to a liability account only.
    const deduction = await say(runtime, "add a deduction called EOBI", ["skip", "skip", "5100 · Salaries"]);
    expect(action(deduction.answer).note).toContain("couldn't find an account");
  });

  it("creates a structure with its components, and won't deactivate a component it uses", async () => {
    const fake = fakePayroll();
    const runtime = maker(fake);
    const made = await run(runtime, "create a salary structure called Staff", [
      "skip",
      "PKR",
      "PAY-001",
      "85,000",
      "add another",
      "PAY-003",
      "5000",
      "that's all",
      "skip",
    ]);
    expect(made.done.message).toContain("SAL-001");
    expect(sent(fake, "create")).toMatchObject({
      kind: "structure",
      code: "AUTO",
      name: "Staff",
      currency_code: "PKR",
      items: [
        { component_id: "c-1", amount: "85000", formula: null },
        { component_id: "c-3", amount: "5000", formula: null },
      ],
    });
    expect(await refusal(runtime, "deactivate pay component PAY-001")).toContain("SAL-001 still uses PAY-001");
    await run(runtime, "deactivate pay component PAY-002", ["skip"]);
    expect(fake.components[1]!.status).toBe("inactive");
    await run(runtime, "reactivate PAY-002", ["skip"]);
    expect(fake.components[1]!.status).toBe("active");
    await run(runtime, "deactivate salary structure SAL-001", ["skip"]);
    expect(fake.structures[0]!.status).toBe("inactive");
  });

  it("needs a pay component before a structure", async () => {
    expect(await refusal(maker(fakePayroll({ components: false })), "create a salary structure")).toContain(
      "create a pay component",
    );
  });
});

describe("payroll adjustments, loans and advances (H9)", () => {
  it("drafts an adjustment; its preparer submits it and someone else approves it", async () => {
    const fake = fakePayroll();
    const made = await run(maker(fake), "add a bonus of 5,000 for EMP-111", ["PAY-003", "skip", "Festival bonus"]);
    expect(made.done.message).toContain("ADJ-001");
    expect(sent(fake, "create")).toMatchObject({
      kind: "adjustment",
      employee_id: "e-111",
      component_id: "c-3",
      effective_month: "2026-12-01",
      amount: "5000",
      reason: "Festival bonus",
    });
    expect(await refusal(checker(fake), "submit ADJ-001")).toContain("Only the person who drafted ADJ-001");
    await run(maker(fake), "submit ADJ-001");
    expect(await refusal(maker(fake), "approve ADJ-001")).toContain("independent approver");
    await run(checker(fake), "approve ADJ-001", ["skip"]);
    expect(fake.adjustments[0]).toMatchObject({ status: "approved", submitted_by: "maker" });
    // An adjustment for another month is found by its code too.
    await run(maker(fake), "add a payroll adjustment for EMP-112", ["PAY-001", "November 2026", "1200", "skip"]);
    await run(maker(fake), "submit ADJ-002");
    await run(checker(fake), "reject ADJ-002 because not agreed");
    expect(fake.adjustments[1]).toMatchObject({ status: "rejected", effective_month: "2026-11-01" });
  });

  it("drafts a salary advance with its recovery, and the decision follows Payroll's rules", async () => {
    const fake = fakePayroll();
    const started = await say(maker(fake), "request a salary advance of 20,000 for EMP-111", [
      "PAY-002",
      "PKR",
      "3",
      "January 2027",
      "Medical",
    ]);
    expect(summaryOf(started.answer)).toContain(
      "3 instalments of PKR 6,666.67 (the last PKR 6,666.66), January 2027 to March 2027",
    );
    const pending = action(started.answer);
    const done = await confirmAction(maker(fake), started.definition, pending.id, pending.version);
    expect(done.state).toBe("completed");
    expect(done.message).toContain("ADV-001");
    expect(sent(fake, "create")).toMatchObject({
      kind: "loan",
      loan_kind: "advance",
      reference: "AUTO",
      employee_id: "e-111",
      component_id: "c-2",
      currency_code: "PKR",
      principal: "20000",
      instalment_count: 3,
      start_month: "2027-01-01",
    });
    await run(maker(fake), "submit ADV-001");
    await run(checker(fake), "reject ADV-001 because budget");
    // A rejected loan or advance can be approved again.
    await run(checker(fake), "approve ADV-001", ["skip"]);
    expect(fake.loans[0]!.status).toBe("approved");
    // A draft loan is cancelled by its preparer only.
    await run(maker(fake), "give a loan of 50,000 to EMP-112", ["PAY-002", "PKR", "10", "skip", "skip"]);
    expect(await refusal(checker(fake), "cancel LN-001")).toContain("Only the person who drafted LN-001");
    await run(maker(fake), "cancel LN-001", ["skip"]);
    expect(fake.loans[1]!.status).toBe("cancelled");
  });

  it("needs a fixed deduction to recover a loan", async () => {
    const fake = fakePayroll();
    fake.components[1]!.status = "inactive";
    expect(await refusal(maker(fake), "give a loan to EMP-111")).toContain("fixed deduction");
  });
});

describe("the month's payroll (H9)", () => {
  it("runs a month end to end, each step taken by whom Payroll allows", async () => {
    const fake = fakePayroll();
    await run(maker(fake), "open payroll for November 2026", ["skip"]);
    expect(sent(fake, "run")).toMatchObject({ action: "open", month, policy_id: "policy-1", expected_version: 0 });
    await run(maker(fake), "calculate payroll for November 2026", ["skip"]);
    expect(fake.state().period).toMatchObject({ state: "calculated", run_number: 1 });
    expect(await refusal(checker(fake), "submit payroll for November 2026")).toContain(
      "Only the person who opened or calculated the run",
    );
    await run(maker(fake), "submit payroll for November 2026", ["skip"]);
    expect(await refusal(maker(fake), "approve payroll for November 2026")).toContain("independent payroll approver");
    await run(checker(fake), "return the payroll for November 2026 because figures are wrong");
    expect(fake.state().period).toMatchObject({ state: "open" });
    await run(maker(fake), "run payroll for November 2026", ["skip"]);
    await run(maker(fake), "submit payroll for November 2026", ["skip"]);
    const approved = await run(checker(fake), "approve the payroll run for November 2026", ["skip"]);
    expect(approved.done.message).toContain("November 2026");
    expect(fake.state().period).toMatchObject({ state: "approved", approved_by: "checker" });

    // The accrual journal: prepared, accepted by someone else, posted by a third person.
    await run(maker(fake), "prepare the payroll journal for November 2026", ["skip", "skip"]);
    expect(sent(fake, "journal")).toMatchObject({ action: "prepare", posting_date: "2026-11-30", expected_version: 0 });
    expect(await refusal(maker(fake), "accept the payroll journal for November 2026")).toContain(
      "independent reviewer",
    );
    await run(checker(fake), "accept the payroll journal for November 2026", ["skip"]);
    expect(await refusal(checker(fake), "post the payroll journal for November 2026")).toContain(
      "separate Finance officer",
    );
    await run(poster(fake), "post payroll for November 2026", ["skip"]);
    expect(fake.state().period).toMatchObject({ state: "posted" });

    // Salary payments: prepared, approved independently, each confirmed against its bank payment.
    await run(maker(fake), "prepare salary payments for November 2026", ["skip"]);
    expect(await refusal(maker(fake), "approve the payment batch for November 2026")).toContain("independent officer");
    await run(checker(fake), "approve the payment batch for November 2026", ["skip"]);
    await run(poster(fake), "confirm the salary payment of EMP-111 for November 2026", [
      "BP-2026-00000101",
      "TRX-778",
      "skip",
    ]);
    expect(sent(fake, "payment")).toMatchObject({
      action: "confirm",
      payment_id: "pay-1",
      bank_payment_line_id: "line-1",
      bank_reference: "TRX-778",
      confirmed_on: today,
    });

    // Payslips: one employee's, then every one left.
    expect(await refusal(maker(fake), "release payslips for November 2026")).toContain("independent officer");
    await run(checker(fake), "release the payslip of EMP-111 for November 2026", ["skip"]);
    expect(sent(fake, "release")).toMatchObject({ result_ids: ["result-1"] });
    await run(checker(fake), "release payslips for November 2026", ["skip", "skip"]);
    expect(sent(fake, "release")).toMatchObject({ result_ids: ["result-2"] });
    expect(fake.state().releases.size).toBe(2);
    expect(await refusal(checker(fake), "release payslips for November 2026")).toContain("every payslip released");
  });

  it("says what a month needs before it can be opened, and asks which policy when there are several", async () => {
    expect(await refusal(maker(fakePayroll({ attendance: false })), "open payroll for November 2026")).toContain(
      "lock attendance for November 2026",
    );
    expect(await refusal(maker(fakePayroll({ policies: 0 })), "open payroll for November 2026")).toContain(
      "no payroll policy",
    );
    const fake = fakePayroll({ policies: 2 });
    const started = await say(maker(fake), "open payroll for November 2026");
    expect(action(started.answer).prompt).toContain("Which payroll policy");
    await run(maker(fake), "open payroll for November 2026", ["USD · half up rounding", "skip"]);
    expect(sent(fake, "run")).toMatchObject({ policy_id: "policy-2" });
    expect(await refusal(maker(fake), "approve payroll")).toBe(
      'Tell me which month\'s payroll, for example "approve payroll for November 2026".',
    );
    expect(await refusal(maker(fake), "accept the payroll journal")).toContain(
      "accept the payroll journal for November 2026",
    );
    expect(await refusal(maker(fake), "approve payroll for November 2026")).toContain(
      "is open; it is calculated next, so I can't approve it",
    );
  });

  it("refuses payroll changes while impersonating", async () => {
    const fake = fakePayroll();
    const runtime = runtimeFor(fake, actor("maker", everything, { impersonationRequestId: "imp-1" }));
    expect(await refusal(runtime, "open payroll for November 2026")).toContain("impersonating");
  });
});

describe("payroll questions (H9)", () => {
  const ask = async (fake: Fake, question: string, context = actor("reader")) => {
    const sources = {
      clock: { read: async () => ({ today, timeZone: "Asia/Karachi" }) },
      people: fake.hr,
    } as unknown as AssistantSources;
    const answer = await answerAssistantQuestion(sources, context, { company_id: company, question });
    assistantAnswerSchema.parse(answer);
    if (answer.status !== "answered") throw new Error(JSON.stringify(answer));
    return answer;
  };
  const calculated = async () => {
    const fake = fakePayroll();
    await run(maker(fake), "open payroll for November 2026", ["skip"]);
    await run(maker(fake), "calculate payroll for November 2026", ["skip"]);
    return fake;
  };

  it("says where a month's payroll has got to, with its totals", async () => {
    const fake = fakePayroll();
    expect((await ask(fake, "payroll status for November 2026")).summary).toBe(
      'Payroll for November 2026 isn\'t open yet, so there is no payroll total to show. It can be opened now: ask "open payroll for November 2026".',
    );
    await run(maker(fake), "open payroll for November 2026", ["skip"]);
    await run(maker(fake), "calculate payroll for November 2026", ["skip"]);
    const status = await ask(fake, "where is payroll for November 2026?");
    expect(status.summary).toBe(
      "Payroll for November 2026 is calculated and waiting for its maker to submit it (run 1). 2 employees: gross PKR 160,000, deductions PKR 15,000, net pay PKR 145,000. You can recalculate it.",
    );
    expect(status.evidence).toEqual([expect.objectContaining({ source: "hr-payroll-run", label: "November 2026" })]);
    // Without a month: the current month, or the one before when it isn't open.
    expect((await ask(fake, "what is the payroll status")).summary).toContain("Payroll for November 2026");
  });

  it("totals a month by cost centre", async () => {
    const fake = await calculated();
    const totals = await ask(fake, "payroll totals by cost centre for November 2026");
    expect(totals.summary).toBe(
      "Payroll for November 2026 (run 1, calculated): gross PKR 160,000 and net pay PKR 145,000 for 2 employees across 2 cost centres. The largest is CC-001 · Head Office: gross PKR 100,000 for 1 employee.",
    );
    expect(totals.table?.rows).toEqual([
      ["CC-001 · Head Office", "1", "100,000", "10,000", "90,000", "0"],
      ["CC-002 · Plant", "1", "60,000", "5,000", "55,000", "0"],
    ]);
    expect((await ask(fakePayroll(), "salary cost per cost center for November 2026")).summary).toContain(
      "isn't open yet",
    );
  });

  it("reads a payslip once the month is posted", async () => {
    const fake = await calculated();
    expect((await ask(fake, "payslip of EMP-111 for November 2026")).summary).toContain(
      "payslips are available once its journal is posted",
    );
    await run(maker(fake), "submit payroll for November 2026", ["skip"]);
    await run(checker(fake), "approve payroll for November 2026", ["skip"]);
    await run(maker(fake), "prepare the payroll journal for November 2026", ["skip", "skip"]);
    await run(checker(fake), "accept the payroll journal for November 2026", ["skip"]);
    await run(poster(fake), "post the payroll journal for November 2026", ["skip"]);
    const slip = await ask(fake, "Ali Raza's payslip for November 2026");
    expect(slip.summary).toBe(
      "EMP-111 Ali Raza's payslip for November 2026 (run 1, not released to the employee yet): gross PKR 100,000, deductions PKR 10,000, net pay PKR 90,000.",
    );
    expect(slip.table?.rows).toEqual([
      ["PAY-001 · Basic Salary", "Earning", "100,000"],
      ["PAY-002 · Loan Recovery", "Deduction", "10,000"],
    ]);
  });

  it("reads an employee's loans and advances", async () => {
    const fake = fakePayroll();
    expect((await ask(fake, "loan balance of EMP-111")).summary).toBe(
      "EMP-111 Ali Raza has no loans or salary advances on record.",
    );
    await run(maker(fake), "give a loan of 50,000 to EMP-111", ["PAY-002", "PKR", "10", "skip", "skip"]);
    await run(maker(fake), "submit LN-001");
    await run(checker(fake), "approve LN-001", ["skip"]);
    await run(maker(fake), "request a salary advance of 10,000 for EMP-111", [
      "PAY-002",
      "PKR",
      "skip",
      "skip",
      "skip",
    ]);
    const loans = await ask(fake, "what is Ali Raza's loan balance?");
    expect(loans.summary).toBe(
      "EMP-111 Ali Raza has 2 loans or salary advances on record: PKR 50,000 still to recover on 1 approved one. Some are still waiting for approval.",
    );
    expect(loans.table?.rows).toEqual([
      ["LN-001", "Loan", "PKR 50,000", "PKR 0", "PKR 50,000", "Approved"],
      ["ADV-001", "Salary advance", "PKR 10,000", "PKR 0", "PKR 0", "Draft"],
    ]);
  });

  it("is confidential: the payroll permission, and never while impersonating", async () => {
    const fake = await calculated();
    const noPayroll = actor("reader", ["hr.employee.read"]);
    expect((await ask(fake, "payroll totals by cost centre for November 2026", noPayroll)).summary).toContain(
      "hr.payroll.period.read and hr.payroll.result.read",
    );
    expect((await ask(fake, "loan balance of EMP-111", noPayroll)).summary).toContain("hr.payroll.loan.read");
    const impersonating = actor("reader", everything, { impersonationRequestId: "imp-1" });
    expect((await ask(fake, "payroll status for November 2026", impersonating)).summary).toContain("impersonating");
  });
});
