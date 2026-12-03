import {
  assistantEvidenceLimit,
  assistantUnavailableMessage,
  bankAccountDirectoryQuerySchema,
  customerMasterQuerySchema,
  hrEmployeeDirectoryQuerySchema,
  purchaseQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type AssistantQuestion,
} from "@nexora/contracts";
import { BankingApiError, type BankingActorContext } from "../banking/source-repository.js";
import { InventoryError } from "../inventory/errors.js";
import { ProcurementError } from "../procurement/source-repository.js";
import { OperationalError } from "../shared/operational-transaction.js";
import { AssetError } from "../fixed-assets/source-repository.js";
import { BudgetError } from "../budget/transaction.js";
import { FleetError } from "../fleet/source-repository.js";
import { FinanceJournalError } from "../finance/journals/source-repository.js";
import { FinanceNominalError } from "../finance/nominals/source-repository.js";
import { TaxError } from "../finance/taxes/resolver.js";
import { SubledgerError } from "../finance/subledger/source-repository.js";
import { HrApiError } from "../hr/source-repository.js";
import { ManufacturingError } from "../manufacturing/source-repository.js";
import { ReferenceMasterError } from "../master-data/source-repository.js";
import {
  asksForGuidance,
  greeting,
  languageUnsupported,
  notUnderstood,
  outOfScope,
  usesNonLatinScript,
  usesRomanUrdu,
} from "./guards.js";
import { dataIntent, type DataIntent } from "./intents/catalogue.js";
import { buildAdvicePack } from "./insights/packs.js";
import { definitionForActionType, matchActionRequest } from "./actions/requests.js";
import { normalizeIdentifier, parseAssistantQuestion } from "./question.js";
import {
  assistantRecordSources,
  companyToday,
  money,
  quantity,
  readAssistantDirectory,
  readAssistantRecord,
  readAssistantRecordCandidates,
  status,
  type AssistantSources,
} from "./records.js";
import { readAssistantReport, salesOrdersInPeriod } from "./report-answers.js";
export type { AssistantSources } from "./records.js";

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const sourceErrors = [
  OperationalError,
  InventoryError,
  ProcurementError,
  BankingApiError,
  AssetError,
  BudgetError,
  FleetError,
  FinanceJournalError,
  FinanceNominalError,
  TaxError,
  SubledgerError,
  HrApiError,
  ManufacturingError,
  ReferenceMasterError,
];
const inaccessible = (error: unknown) =>
  sourceErrors.some((SourceError) => error instanceof SourceError && (error.status === 403 || error.status === 404));

/**
 * An answer cites the records it rests on; without any it is "unavailable". A
 * computed total is the exception (`total`): when nothing was posted in the
 * period, zero is the answer and the summary says why.
 */
function answer(evidence: AssistantEvidence[], hasMore = false, summary?: string, total = false): AssistantAnswer {
  return evidence.length || (total && summary)
    ? {
        status: "answered",
        ...(summary ? { summary } : {}),
        evidence: evidence.slice(0, assistantEvidenceLimit),
        has_more: hasMore,
      }
    : unavailable;
}

function evidence(
  source: AssistantEvidence["source"],
  record: { id: string; code: string },
  detail: string | null | undefined,
): AssistantEvidence[] {
  return detail ? [{ source, record_id: record.id, label: record.code, detail }] : [];
}

export async function answerAssistantQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  input: AssistantQuestion,
): Promise<AssistantAnswer> {
  if (usesNonLatinScript(input.question) || usesRomanUrdu(input.question)) return languageUnsupported;
  const prior = input.prior_questions ?? (input.previous_question ? [input.previous_question] : []);
  // A plain request to create or change a record starts collecting it (stored conversations only).
  const requested = matchActionRequest(input.question);
  if (requested && sources.actions)
    return sources.actions.start(input.question, requested.definition.id, requested.request);
  // Without stored conversations (while impersonating) nothing is created, and a
  // request carrying personal data is answered here rather than read by Gemini.
  if (requested?.definition.private)
    return {
      status: "help",
      message: `${/^[aeiou]/i.test(requested.definition.noun) ? "An" : "A"} ${requested.definition.noun} can be added from a saved conversation, by a user who is not impersonating.`,
      links: [],
    };
  // The rule-based grammar runs first: exact, free and fast. Questions about how to
  // use Nexora or asking for advice go to Gemini first when it is available.
  const intent = sources.ai && asksForGuidance(input.question) ? null : parseAssistantQuestion(input.question, prior);
  if (intent) return executeIntent(sources, context, input, intent);
  // "Not understood" is distinct from "not found": nothing could read the
  // question, so nothing was looked up and the user gets examples to rephrase.
  if (!sources.ai) return notUnderstood(input.question);
  const today = await companyToday(sources, context, input.company_id);
  const understanding = await sources.ai.understand({ question: input.question, prior, today });
  if (!understanding) return notUnderstood(input.question);
  if (understanding.language !== "en") return languageUnsupported;
  if (understanding.scope === "off_topic" || understanding.intent === "off-topic") return outOfScope;
  if (understanding.intent === "greeting") return greeting;
  if (understanding.scope === "action") {
    const definition = definitionForActionType(understanding.action_type);
    if (definition && sources.actions) return sources.actions.start(input.question, definition.id);
  }
  if (understanding.scope === "help" || understanding.scope === "action") {
    // A task the assistant cannot carry out (or outside a stored conversation) is
    // answered with how to do it in Nexora.
    const query = [understanding.action_type, understanding.help_query].filter(Boolean).join(" ") || undefined;
    return (await sources.ai.help({ question: input.question, query })) ?? notUnderstood(input.question);
  }
  if (understanding.scope === "advice") {
    if (!understanding.advice_topic) return notUnderstood(input.question);
    try {
      const pack = await buildAdvicePack(sources, context, input.company_id, understanding.advice_topic);
      return pack ? await sources.ai.advise({ question: input.question, pack }) : unavailable;
    } catch (error) {
      if (inaccessible(error)) return unavailable;
      throw error;
    }
  }
  if (understanding.scope !== "data") return notUnderstood(input.question);
  const understood = dataIntent(understanding);
  return understood ? executeIntent(sources, context, input, understood) : notUnderstood(input.question);
}

async function executeIntent(
  sources: AssistantSources,
  context: BankingActorContext,
  input: AssistantQuestion,
  intent: DataIntent,
): Promise<AssistantAnswer> {
  const company_id = input.company_id;
  const limit = assistantEvidenceLimit;
  try {
    switch (intent.kind) {
      case "search": {
        const matches = new Map<string, AssistantEvidence>();
        const searchSources = intent.sources
          ? assistantRecordSources.filter((source) => intent.sources!.includes(source))
          : assistantRecordSources;
        for (let offset = 0; offset < searchSources.length; offset += 4) {
          const candidates = await Promise.all(
            searchSources.slice(offset, offset + 4).map(async (source) => {
              try {
                const records = await readAssistantRecordCandidates(sources, context, company_id, {
                  kind: "record",
                  source,
                  identifier: intent.identifier,
                  field: "record",
                });
                return records?.flatMap((record) => evidence(source, record, record.detail)) ?? null;
              } catch (error) {
                if (inaccessible(error)) return [];
                throw error;
              }
            }),
          );
          if (candidates.some((page) => !page)) return unavailable;
          for (const entry of candidates.flatMap((page) => page ?? [])) {
            const kind = entry.source === "expense-account" ? "nominal-account" : entry.source;
            matches.set(`${kind}:${entry.record_id}`, entry);
          }
          if (matches.size > 1) return unavailable;
        }
        const [match] = matches.values();
        if (!match || !intent.field) return answer([...matches.values()]);
        // Record searches never return drafts, which only actions cite.
        if (match.source === "employee-draft") return unavailable;
        // The question asked for one field of the single matching record: answer that field.
        const record = await readAssistantRecord(sources, context, company_id, {
          kind: "record",
          source: match.source,
          // Labels are display codes ("CUS-001"); record lookups compare normalized identifiers.
          identifier: normalizeIdentifier(match.label),
          field: intent.field,
        });
        return record?.detail ? answer(evidence(match.source, record, record.detail)) : unavailable;
      }
      case "report": {
        const report = await readAssistantReport(sources, context, company_id, intent, limit);
        return report ? answer(report.evidence, report.hasMore, report.summary, report.total) : unavailable;
      }
      case "registered-employees": {
        const directory = await sources.people?.listEmployees(
          context,
          hrEmployeeDirectoryQuerySchema.parse({ company_id, limit }),
          "registered",
        );
        if (directory?.total === undefined) return unavailable;
        return answer(
          directory.items.flatMap((row) =>
            evidence(
              "employee",
              { id: row.id, code: row.employee_number },
              `${row.display_name} · ${row.department} · ${status(row.status)}`,
            ),
          ),
          directory.total > directory.items.length,
          `${directory.total} registered ${directory.total === 1 ? "employee has" : "employees have"} a current company assignment.`,
        );
      }
      case "directory": {
        const directory = await readAssistantDirectory(sources, context, company_id, intent, limit);
        if (!directory) return unavailable;
        const subject = intent.filter ? `matching ${intent.noun}` : intent.noun;
        const total = directory.count;
        const scope = intent.createdByActor ? "you created in this company" : "in this company";
        const noun =
          intent.source === "bank-receipt" && total === 1 ? `${intent.filter ? "matching " : ""}bank receipt` : subject;
        const summary =
          total === undefined
            ? `Showing the first ${directory.records.length} ${subject} ${scope}.`
            : `${total} ${noun} ${scope}.`;
        return answer(
          directory.records.flatMap((row) => evidence(intent.source, row, row.detail)),
          directory.hasMore,
          summary,
        );
      }
      case "comparison": {
        const [first, second] = intent.records;
        const [left, right] = await Promise.all(
          intent.records.map((record) => readAssistantRecord(sources, context, company_id, record)),
        );
        if (!left?.detail || !right?.detail || left.id === right.id) return unavailable;
        return answer([...evidence(first.source, left, left.detail), ...evidence(second.source, right, right.detail)]);
      }
      case "customer-count": {
        const directory = await sources.subledger?.customerMasters(
          context,
          customerMasterQuerySchema.parse({ company_id, limit }),
        );
        if (!directory) return unavailable;
        return answer(
          directory.items.flatMap((row) => evidence("customer", row, row.name)),
          directory.total > directory.items.length,
          `This company has ${directory.total} customer ${directory.total === 1 ? "record" : "records"}.`,
        );
      }
      case "orders-created-this-month": {
        const report = await salesOrdersInPeriod(
          sources,
          context,
          company_id,
          "created",
          { kind: "relative", unit: "month", offset: 0 },
          limit,
        );
        return report ? answer(report.evidence, report.hasMore, report.summary, report.total) : unavailable;
      }
      case "unpaid-invoices": {
        const rows = await sources.sales?.unpaidInvoices?.(context, company_id);
        return answer(
          rows?.flatMap((row) =>
            evidence("sales-invoice", row, `Outstanding as of ${row.as_of}: ${row.currency} ${row.amount}`),
          ) ?? [],
          (rows?.length ?? 0) > limit,
          "Posted customer invoices with an outstanding balance, including partially paid invoices.",
        );
      }
      case "top-customer-sales": {
        const rows = (await sources.sales?.topCustomerSales?.(context, company_id)) ?? [];
        const leader = rows[0];
        if (!leader) return unavailable;
        const entries: AssistantEvidence[] = [];
        const seenCustomers = new Set<string>();
        const total = money(leader.total, leader.base_currency);
        for (const row of rows) {
          if (!seenCustomers.has(row.customer_id)) {
            seenCustomers.add(row.customer_id);
            entries.push(...evidence("customer", { id: row.customer_id, code: row.customer_code }, row.customer_name));
          }
          const label = row.kind === "invoice" ? "Posted invoice" : "Posted credit note";
          entries.push(
            ...evidence(
              row.kind === "invoice" ? "sales-invoice" : "sales-credit",
              row,
              `${row.customer_name} · ${label}: ${money(row.amount, row.base_currency)}`,
            ),
          );
        }
        const ranking =
          leader.winner_count === 1
            ? `${leader.customer_name} has the highest total sales at ${total}.`
            : `${leader.winner_count} customers tie for the highest total sales at ${total} each.`;
        return answer(
          entries,
          entries.length > limit,
          `${ranking} This uses posted customer invoice totals including any tax, less posted sales credit notes, in the recorded base currency.`,
        );
      }
      case "pending-purchases": {
        const directory = await sources.purchases?.list(
          context,
          purchaseQuerySchema.parse({ company_id, kind: "order", state: "submitted", limit }),
        );
        return answer(
          directory?.items.flatMap((record) => evidence("purchase-order", record, status(record.state))) ?? [],
          Boolean(directory?.next_cursor),
        );
      }
      case "overdue-invoices": {
        const rows = await sources.sales?.overdueInvoices(context, company_id);
        return answer(
          rows?.flatMap((row) =>
            evidence("sales-invoice", row, `Overdue as of ${row.as_of}: ${row.currency} ${row.overdue}`),
          ) ?? [],
          (rows?.length ?? 0) > limit,
        );
      }
      case "low-stock": {
        const rows = await sources.inventory?.belowLowStockLevel(context, company_id);
        return answer(
          rows?.flatMap((row) =>
            evidence(
              "product",
              row,
              `${row.name} · On hand: ${quantity(row.on_hand, row.unit)} · Low stock level: ${quantity(row.level, row.unit)}`,
            ),
          ) ?? [],
          (rows?.length ?? 0) > limit,
        );
      }
      case "bank-balances":
      case "account-balances": {
        const directory = await sources.banking?.listAccounts(
          context,
          bankAccountDirectoryQuerySchema.parse({
            company_id,
            ...(intent.kind === "bank-balances" ? { state: "active" } : {}),
            limit,
          }),
        );
        return answer(
          directory?.items.flatMap((row) =>
            evidence(
              "bank-account",
              { id: row.id, code: row.reference },
              `${row.account_name} · Ledger balance: ${money(row.ledger_balance, row.currency)}`,
            ),
          ) ?? [],
          Boolean(directory?.next_cursor),
          intent.kind === "account-balances"
            ? "Current ledger balances by bank account, in each account’s currency."
            : undefined,
        );
      }
      case "record": {
        const record = await readAssistantRecord(sources, context, company_id, intent);
        if (
          record &&
          intent.followUp &&
          input.prior_questions &&
          (input.prior_record?.source !== intent.source || input.prior_record.record_id !== record.id)
        )
          return unavailable;
        return record ? answer(evidence(intent.source, record, record.detail)) : unavailable;
      }
    }
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}
