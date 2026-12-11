import {
  assistantEvidenceLimit,
  assistantHelpLimit,
  assistantNotUnderstoodMessage,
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
  asksHowTo,
  generalKnowledge,
  greeting,
  languageUnsupported,
  notUnderstood,
  outOfScope,
  usesNonLatinScript,
  usesRomanUrdu,
} from "./guards.js";
import { dataIntent, type DataIntent } from "./intents/catalogue.js";
import { confidentGuide } from "./knowledge/index.js";
import { buildAdvicePack } from "./insights/packs.js";
import {
  definitionForActionType,
  matchActionRequest,
  matchDeriveRequest,
  matchMoveRequest,
  matchResumeRequest,
  matchStepRequest,
} from "./actions/requests.js";
import {
  asksAboutOneRecord,
  assistantEntities,
  normalizeIdentifier,
  parseAssistantQuestion,
  type DirectoryQuestion,
  type ListPosition,
  type RecordSource,
} from "./question.js";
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
import { aboutPeople, forGemini, privateGuidance } from "./privacy.js";
import { formatAmount, readAggregate, readBankBalances, readBankingSummary } from "./aggregates.js";
import { answerBankingQuestion, isBankingQuestion } from "./banking-questions.js";
import { answerHrQuestion, isHrQuestion } from "./hr-questions.js";
import {
  answerSalesQuestion,
  isSalesQuestion,
  openInvoicesFromSales,
  salesTotalsNeedReceivables,
} from "./sales-questions.js";
import { disambiguate } from "./disambiguation.js";
import { answerReceiptQuestion, isReceiptQuestion } from "./receipt-questions.js";
import { answerCustomerQuestion, isCustomerQuestion } from "./customer-questions.js";
import { answerSupplierQuestion, isSupplierQuestion } from "./supplier-questions.js";
import { answerInventoryQuestion, isInventoryQuestion } from "./inventory-questions.js";
import { answerAccountingQuestion, isAccountingQuestion } from "./accounting-questions.js";
import { answerManufacturingQuestion, isManufacturingQuestion } from "./manufacturing-questions.js";
import { answerPurchaseQuestion, isPurchaseQuestion } from "./purchase-questions.js";
import { answerAssetReturnQuestion, isAssetReturnQuestion } from "./asset-return-questions.js";
import { answerAssetQuestion, isAssetQuestion } from "./asset-questions.js";
import { answerBudgetQuestion, isBudgetQuestion } from "./budget-questions.js";
import { answerFleetQuestion, isFleetQuestion } from "./fleet-questions.js";
import { answerSecurityQuestion, isSecurityQuestion } from "./security-questions.js";
import { answerReportQuestion, isReportQuestion } from "./report-questions.js";
import { answerDashboardQuestion, isDashboardQuestion } from "./dashboard-questions.js";
import { matchCustomerReceiptRequest } from "./actions/customer-receipts.js";
import { matchSubledgerOperationRequest } from "./actions/subledger-operations.js";
import { answerOperationQuestion, isOperationQuestion } from "./operation-questions.js";
import { answerSummaryQuestion, numberedAnswers, numberedQuestions } from "./summary-questions.js";
import { dashboardDifference, dashboardSampleNote, grouped } from "./live-figures.js";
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
/** Whether the user can read Finance's receivables (sales totals and invoice balances come from there). */
const receivables = (context: BankingActorContext) => context.actor.permissions.includes("finance.subledger.read");
const needsReceivables = (error: unknown) =>
  error instanceof OperationalError && error.status === 403 && /^Receivables read access/.test(error.message);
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

const ordinalNames = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
function ordinal(place: number) {
  if (place <= ordinalNames.length) return ordinalNames[place - 1]!;
  const suffix =
    place % 100 >= 11 && place % 100 <= 13 ? "th" : (({ 1: "st", 2: "nd", 3: "rd" } as const)[place % 10] ?? "th");
  return place + suffix;
}
const singular = (noun: string) =>
  noun.endsWith("bills of materials")
    ? noun.replace(/bills of materials$/, "bill of materials")
    : noun
        .replace(/ies$/, "y")
        .replace(/(?<=tax)es$/, "")
        .replace(/s$/, "");

/**
 * The filter a list answer applied, in words ("status: inactive"), so "matching" is never a guess.
 * A value is shown as the user wrote it in `asked` (this question or an earlier one) when it is there.
 */
function describeFilter(filter: NonNullable<DirectoryQuestion["filter"]>, asked: readonly string[]) {
  if ("from" in filter) {
    const dates = filter.from === filter.through ? filter.from : `${filter.from} to ${filter.through}`;
    return `${filter.field === "created_date" ? "created" : "dated"} ${dates}`;
  }
  const written = (text: string) => {
    const at = text.toLowerCase().indexOf(filter.value);
    return at < 0 ? undefined : text.slice(at, at + filter.value.length);
  };
  const value =
    filter.field === "status"
      ? status(filter.value.replaceAll(" ", "_")).toLowerCase()
      : (asked.map(written).find(Boolean) ?? filter.value);
  return `${filter.field.replaceAll("_", " ")}: ${value}`;
}

/** What part of the list a positional answer shows, in the order Nexora lists the records. */
function positionSummary(
  position: ListPosition,
  first: number,
  shown: number,
  total: number | undefined,
  subject: string,
  scope: string,
  sortedBy: string | undefined,
) {
  const order = sortedBy ?? "in the order Nexora lists them";
  if (!shown) {
    const wanted = position.fromEnd ? `${ordinal(position.start)}-to-last` : ordinal(position.start);
    return total
      ? `There ${total === 1 ? `is only 1 ${singular(subject)}` : `are only ${total} ${subject}`} ${scope}, so there is no ${position.count === 1 ? wanted + " one" : "such range"}.`
      : `There are no ${subject} ${scope}.`;
  }
  if (shown === 1 && position.count === 1) {
    const place = position.fromEnd && position.start === 1 ? "last" : ordinal(first);
    return total === undefined
      ? `The ${place} ${singular(subject)} ${scope}, ${order}.`
      : `The ${place} of ${total} ${total === 1 ? singular(subject) : subject} ${scope}, ${order}.`;
  }
  const range = `${first}–${first + shown - 1}`;
  return total === undefined
    ? `${subject.replace(/^./, (letter) => letter.toUpperCase())} ${range} ${scope}, ${order}.`
    : `${subject.replace(/^./, (letter) => letter.toUpperCase())} ${range} of ${total} ${scope}, ${order}.`;
}

/** The top (or bottom) of a ranked list: "The 5 products with the highest sale price in this company, of 42." */
function rankingSummary(
  ranking: { label: string; lowest: boolean },
  shown: number,
  total: number,
  subject: string,
  scope: string,
) {
  const end = `the ${ranking.lowest ? "lowest" : "highest"} ${ranking.label}`;
  if (shown === 1)
    return `The ${singular(subject)} with ${end} ${scope}, of ${total} ${total === 1 ? singular(subject) : subject}.`;
  const order = ranking.lowest ? "lowest first" : "highest first";
  return shown < total
    ? `The ${shown} ${subject} with ${end} ${scope}, of ${total}, ${order}.`
    : `All ${shown} ${subject} ${scope}, by ${ranking.label}, ${order}.`;
}

/** Words that open a question or a request to show something, rather than an answer to a form question. */
const asking =
  /^(?:what(?:'s| is| are| was| were)?|how|which|who|whose|when|where|why|show|list|give me|tell me|is|are|was|were|do|does|did|can|could|should|find|display|how many|how much)\b/i;

/**
 * What a message would do if nothing were pending, in a few words for "stop this and … instead?",
 * or undefined when it doesn't read as a new request or question (Phase B: a new request typed
 * while another waits for an answer). Only the rule-based matchers run; nothing is sent anywhere.
 */
export function recogniseRequest(text: string): string | undefined {
  const typed = text.trim();
  if (!typed || usesNonLatinScript(typed)) return undefined;
  const resumed = matchResumeRequest(typed);
  if (resumed && "identifier" in resumed) return `carry on with ${resumed.identifier}`;
  const derived = matchDeriveRequest(typed);
  if (derived && "definition" in derived)
    return `start ${an(derived.definition.noun)}${derived.request.fields?.source ? ` from ${derived.request.fields.source}` : ""}`;
  const stepped = matchStepRequest(typed);
  if (stepped && "definition" in stepped) {
    const { definition, request } = stepped;
    // A new record asked for by a step-like phrase ("transfer FA-001", Phase FA): starting one.
    if (definition.mode === "create") return `start ${an(definition.noun)}`;
    const verb = definition.verbs?.[0] ?? definition.label.toLowerCase();
    return `${verb} ${request.identifier && request.identifier !== "*" ? request.identifier : `the ${definition.noun}`}`;
  }
  const requested = matchActionRequest(typed);
  if (requested)
    return requested.definition.mode === "update"
      ? `change ${request(requested.request?.identifier) ?? an(requested.definition.noun)}`
      : `start ${an(requested.definition.noun)}`;
  if (
    // A request the chat can only refuse ("Create a credit note from SO-001") is still a new request.
    (derived && "message" in derived) ||
    (stepped && "message" in stepped) ||
    (resumed && "message" in resumed) ||
    matchMoveRequest(typed) ||
    isBankingQuestion(typed) ||
    isHrQuestion(typed) ||
    isSalesQuestion(typed) ||
    isReceiptQuestion(typed) ||
    isOperationQuestion(typed) ||
    isCustomerQuestion(typed) ||
    isSupplierQuestion(typed) ||
    isPurchaseQuestion(typed) ||
    isAssetReturnQuestion(typed) ||
    isAssetQuestion(typed) ||
    isBudgetQuestion(typed) ||
    isFleetQuestion(typed) ||
    isSecurityQuestion(typed) ||
    isReportQuestion(typed) ||
    isDashboardQuestion(typed) ||
    isInventoryQuestion(typed) ||
    isManufacturingQuestion(typed) ||
    isAccountingQuestion(typed) ||
    (asking.test(typed) && typed.split(/\s+/).length > 1) ||
    /\?\s*$/.test(typed)
  )
    return "answer that";
  return undefined;
}
const an = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
const request = (identifier: string | undefined) => (identifier && identifier !== "*" ? identifier : undefined);

export function answerAssistantQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  asked: AssistantQuestion,
): Promise<AssistantAnswer> {
  return answerQuestion(sources, context, asked, false);
}

/**
 * "Latest sales orders", "the 5 most recent invoices": the list, which Nexora shows newest first
 * (test report 2026-12-10, issue 11). Returns the question to ask instead, or undefined.
 */
function newestFirst(question: string) {
  const match =
    /^(?:please )?(?:list|show|give|get|display|what are|which are)?(?: me)?(?: the| our| my)? ?(?:most recent|latest|newest|recent|last)(?: (\d{1,2}))? (.+?)[.?!]*$/i.exec(
      question.trim(),
    );
  if (!match || /\b(?:month|week|year|quarter|day)s?\b/i.test(match[2]!)) return undefined;
  return `List ${match[2]!.replace(/^(?:the|our|my) /i, "")}`;
}

/** "the 5 most recent …": how many were asked for. */
const newestCount = (question: string) => {
  const count =
    /\b(?:most recent|latest|newest|recent|last) (\d{1,2})\b|\b(\d{1,2}) (?:most recent|latest|newest|last)\b/i.exec(
      question,
    );
  return count ? Number(count[1] ?? count[2]) : undefined;
};
function newestOnly(answer: AssistantAnswer, count: number | undefined, noun: string): AssistantAnswer {
  if (answer.status !== "answered" || !count || answer.evidence.length <= count) return answer;
  return {
    ...answer,
    evidence: answer.evidence.slice(0, count),
    has_more: true,
    summary: `The ${count} most recent ${noun}, newest first.${answer.summary ? ` ${answer.summary.replace(/ Showing the first .*$/, "")}` : ""}`,
  };
}

/** "Overview of the CEO dashboard", "why does the dashboard show a different cash balance" (issue 2). */
async function dashboardAnswer(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  if (
    /\bdashboards?\b/i.test(question) &&
    /^why\b|\b(?:differ(?:s|ent|ence)?|mismatch|(?:doesn't|don't|not) match)\b/i.test(question.trim())
  )
    return { status: "help", message: dashboardDifference, links: [] };
  return isDashboardQuestion(question) ? answerDashboardQuestion(sources, context, company, question) : undefined;
}

async function answerQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  asked: AssistantQuestion,
  /** True while answering a part of a composed question, which is never composed again. */
  composing: boolean,
): Promise<AssistantAnswer> {
  let input = asked;
  if (usesNonLatinScript(input.question) || usesRomanUrdu(input.question)) return languageUnsupported;
  const prior = input.prior_questions ?? (input.previous_question ? [input.previous_question] : []);
  // "Continue BP-2026-00000012" carries on from the record's real state (F9), or says
  // plainly that the record can't be continued from the chat.
  const resumed = matchResumeRequest(input.question);
  if (resumed && "message" in resumed) return { status: "help", message: resumed.message, links: [] };
  if (resumed)
    return sources.actions?.resume
      ? sources.actions.resume(resumed.record, resumed.identifier)
      : {
          status: "help",
          message: `I can carry on with ${resumed.identifier} from a saved conversation, for a user who is not impersonating.`,
          links: [],
        };
  // A document made from another ("create a sales order from QTN-001", "invoice SO-001")
  // starts with its source filled in, or says plainly why not and where to do it (F3).
  const derived = matchDeriveRequest(input.question);
  if (derived && "message" in derived) return { status: "help", message: derived.message, links: [] };
  if (derived)
    return sources.actions
      ? sources.actions.start(input.question, derived.definition.id, derived.request)
      : {
          status: "help",
          message: `I can make ${/^[aeiou]/i.test(derived.definition.noun) ? "an" : "a"} ${derived.definition.noun} from ${derived.request.fields?.source ?? "it"} from a saved conversation, for a user who is not impersonating.`,
          links: [],
        };
  if (!composing) {
    // Several numbered questions in one message: each answered in turn (nothing is ever started by one).
    const parts = numberedQuestions(input.question);
    if (parts && !parts.some((part) => matchActionRequest(part) ?? matchStepRequest(part))) {
      const reading: AssistantSources = { ...sources, actions: undefined };
      const answers: AssistantAnswer[] = [];
      for (const part of parts)
        answers.push(await answerQuestion(reading, context, { company_id: input.company_id, question: part }, false));
      return numberedAnswers(answers);
    }
  }
  // A dashboard named with a request for its figures or why they differ (issue 2), before "isn't available yet".
  const dashboardAsked = await dashboardAnswer(sources, context, input.company_id, input.question);
  if (dashboardAsked) return dashboardAsked;
  const move = matchMoveRequest(input.question);
  if (move) return { status: "help", message: move.message, links: [] };
  // A step on an existing record ("approve BP-2026-00000012") starts that step, or says
  // plainly that it can't be done from the chat; it never starts a new record.
  const stepped = matchStepRequest(input.question);
  if (stepped && "message" in stepped) return { status: "help", message: stepped.message, links: [] };
  if (stepped)
    return sources.actions
      ? sources.actions.start(input.question, stepped.definition.id, stepped.request)
      : {
          status: "help",
          message:
            stepped.definition.mode === "create"
              ? `I can start ${/^[aeiou]/i.test(stepped.definition.noun) ? "an" : "a"} ${stepped.definition.noun} from a saved conversation, for a user who is not impersonating.`
              : `I can ${stepped.definition.label.toLowerCase()} a ${stepped.definition.noun} from a saved conversation, for a user who is not impersonating.`,
          links: [],
        };
  // Offsets and FX revaluations of receivables and payables (Phase A, A5), before "USD receivables" is asked about.
  const operation = matchSubledgerOperationRequest(input.question);
  if (operation && "definition" in operation && operation.definition.mode === "create")
    return sources.actions
      ? sources.actions.start(input.question, operation.definition.id, operation.request)
      : {
          status: "help",
          message: `I can start ${an(operation.definition.noun)} from a saved conversation, for a user who is not impersonating.`,
          links: [],
        };
  // Test report 2026-12-10: greetings, creating a user, out of stock vs reorder, supplier bills due,
  // who owes the most, and a module's count and total in one answer (rule-based, computed on the server).
  if (!composing) {
    const summary = await answerSummaryQuestion(sources, context, input.company_id, input.question, (question) =>
      answerQuestion(sources, context, { company_id: input.company_id, question }, true),
    );
    if (summary) return summary;
  }
  // The live Reports pages (Phase MD), by their own names, run as the pages run them.
  // Step 7 (golden set): "how do I move stock…" or "where can I see the value of our inventory?" asks how to
  // use Nexora, not for the figures, so the module answers below are skipped and help answers it.
  if (!asksHowTo(input.question)) {
    // The business at a glance (Phase MD): headline figures from live totals, never a dashboard's samples.
    const dashboard = await answerDashboardQuestion(sources, context, input.company_id, input.question);
    if (dashboard) return dashboard;
    const report = await answerReportQuestion(sources, context, input.company_id, input.question);
    if (report) return report;
    // Company-wide receivables and payables ageing, Finance's offsets, revaluations and reversals (A5).
    const operations = await answerOperationQuestion(sources, context, input.company_id, input.question);
    if (operations) return operations;
    // Banking questions the grammar doesn't read (Phase B): transfers between two named accounts,
    // their exchange difference, unrealized revaluation results, statement imports and unmatched lines.
    const banking = await answerBankingQuestion(sources, context, input.company_id, input.question);
    if (banking) return banking;
    // HR questions the grammar doesn't read (Phase H): headcount by unit or status, joiners and
    // leavers, drafts, approvals and hires pending. Rule-based: people data never goes to Gemini.
    const people = await answerHrQuestion(sources, context, input.company_id, input.question);
    if (people) return people;
    // Sales questions the grammar doesn't read (Phase S): what is owed on one invoice, orders left to
    // deliver or invoice, sales approvals waiting for me, recurring bills and their next period.
    // Accounting (Phase A, A1): trial balance, balance sheet, one account's balance and activity (D15),
    // the general ledger for a period, pending journals, exchange rates, currencies, fiscal years and
    // whether a period is open (D17: active calendars).
    const accounting = await answerAccountingQuestion(sources, context, input.company_id, input.question);
    if (accounting) return accounting;
    // Manufacturing (Phase M, M1): a product's components, an order's progress and shortages, open
    // orders and plans; routings, MRP and the like said to be not available yet.
    const manufacturing = await answerManufacturingQuestion(sources, context, input.company_id, input.question);
    if (manufacturing) return manufacturing;
    const sales = await answerSalesQuestion(sources, context, input.company_id, input.question);
    if (sales) return sales;
    // Customer receipts (Phase S, S5): one receipt, receipts by customer or period, money not yet applied.
    const receipts = await answerReceiptQuestion(sources, context, input.company_id, input.question);
    if (receipts) return receipts;
    // One customer's account (S6): what they owe, its ageing and their statement.
    const account = await answerCustomerQuestion(sources, context, input.company_id, input.question);
    if (account) return account;
    // Purchases (Phase P, P5): one supplier's account (owed, ageing, statement); a document's flow
    // (received, billed, paid); what is waiting for approval by kind or for me (D11).
    const supplier = await answerSupplierQuestion(sources, context, input.company_id, input.question);
    if (supplier) return supplier;
    const purchase = await answerPurchaseQuestion(sources, context, input.company_id, input.question);
    if (purchase) return purchase;
    // Assets returned to suppliers and their refunds (P6), read from Fixed Assets.
    const assetReturn = await answerAssetReturnQuestion(sources, context, input.company_id, input.question);
    if (assetReturn) return assetReturn;
    // Fixed assets (Phase FA, FA1): one asset's value and schedule, the in-service register (D8), what is due,
    // depreciation runs, lifecycle events, approvals waiting, register vs ledger, categories; leases not live.
    const fixedAsset = await answerAssetQuestion(sources, context, input.company_id, input.question);
    if (fixedAsset) return fixedAsset;
    // Budgets (Phase BU, BU1): a plan or version, budget against actual with commitments and what is
    // available (D16) for any fiscal year, accounts over budget, commitments, approvals, requests, controls.
    const budgetAnswer = await answerBudgetQuestion(sources, context, input.company_id, input.question);
    if (budgetAnswer) return budgetAnswer;
    // Fleet (Phase FL, FL1): one vehicle, vehicles by status, fuel or driver, rankings, fuel efficiency (D18),
    // maintenance and running costs, tools, and drivers' licences (rule-based: drivers are people).
    const fleetAnswer = await answerFleetQuestion(sources, context, input.company_id, input.question);
    if (fleetAnswer) return fleetAnswer;
    // Security and companies (Phase MD, 5b-2), read-only: roles and who holds them, pending security requests,
    // the security audit, and the companies the user can work in (rule-based: users are people).
    const securityAnswer = await answerSecurityQuestion(sources, context, input.company_id, input.question);
    if (securityAnswer) return securityAnswer;
    // Stock (Phase I): what each warehouse holds and what it is worth.
    const stock = await answerInventoryQuestion(sources, context, input.company_id, input.question);
    if (stock) return stock;
  }
  // "Record a payment from customer X" is a customer receipt, before "payment" is asked about (F6).
  const receipt = matchCustomerReceiptRequest(input.question);
  if (receipt && sources.actions) return sources.actions.start(input.question, receipt.definition.id, receipt.request);
  // "Payments", "receipts", "transfers", "returns", "projects" and "locations" can each mean several
  // records (F6): the question or the conversation decides which, or the user is asked.
  const settled = disambiguate(input.question, prior);
  if (settled.answer) return settled.answer;
  if (settled.question !== input.question) input = { ...input, question: settled.question };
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
  // A how-to question one written guide clearly answers is answered from it at once (issue 13).
  if (asksHowTo(input.question)) {
    const guide = confidentGuide(input.question);
    if (guide) return { status: "help", message: guide.text.slice(0, assistantHelpLimit), links: guide.links };
  }
  // The rule-based grammar runs first: exact, free and fast. Questions about how to
  // use Nexora or asking for advice go to Gemini first when it is available.
  // Questions about people are never sent to Gemini (F7), so the grammar always reads them first.
  const intent =
    sources.ai && asksForGuidance(input.question) && !aboutPeople(input.question)
      ? null
      : parseAssistantQuestion(input.question, prior);
  if (intent) return executeIntent(sources, context, input, intent);
  // "List the most recent sales orders": the list, newest first (test report 2026-12-10, issue 11).
  const newest = newestFirst(input.question);
  const latest = newest ? parseAssistantQuestion(newest, prior) : null;
  if (newest && latest?.kind === "directory")
    return newestOnly(
      await executeIntent(sources, context, { ...input, question: newest }, latest),
      newestCount(input.question),
      latest.noun,
    );
  // "And its status?" right after a list: several records were shown, so "it" names
  // none of them. Ask which one instead of guessing.
  if (prior.length && !input.prior_record && asksAboutOneRecord(input.question))
    return {
      status: "not_understood",
      message: assistantNotUnderstoodMessage,
      suggestions: ["Show me the first one", "Show me the second one", "Show me the last one"],
    };
  // "Not understood" is distinct from "not found": nothing could read the
  // question, so nothing was looked up and the user gets examples to rephrase.
  if (!sources.ai) return notUnderstood(input.question);
  const today = await companyToday(sources, context, input.company_id);
  const outbound = forGemini(input.question, prior);
  if (!outbound.question) return generalKnowledge(input.question) ? outOfScope : privateGuidance(input.question);
  const understanding = await sources.ai.understand({ question: outbound.question, prior: outbound.prior, today });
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
    const guidance = await sources.ai.help({ question: input.question, query });
    if (understanding.scope !== "action") return guidance ?? notUnderstood(input.question);
    // An operation the assistant can't carry out says so first (D2), then how to do it in Nexora.
    const cannot = "I can't do that from the chat yet.";
    if (guidance?.status === "help")
      return { ...guidance, message: `${cannot} ${guidance.message}`.slice(0, assistantHelpLimit) };
    return guidance ?? { status: "help", message: `${cannot} You can do it from its page in Nexora.`, links: [] };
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

/**
 * "42 customer invoices are overdue, PKR 12,345,678.00 in all; showing the first 20." (test report
 * 2026-12-10, issue 3): how many there are and their total, from Finance's open items, so a page of
 * records is never read as the whole list. Undefined when the totals can't be read.
 */
async function invoiceTotals(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  overdue: boolean,
  shown: number,
) {
  const open = sources.subledger?.assistantOpenItems;
  if (!open) return undefined;
  try {
    const today = await companyToday(sources, context, company);
    const result = await open.call(sources.subledger, context, company, "receivable", today, { overdue, limit: 1 });
    const count = result.totals.reduce((sum, row) => sum + row.items, 0);
    if (!count) return undefined;
    const amounts = result.totals.map((row) => formatAmount(row.outstanding, row.currency)).join(" and ");
    const limit = assistantEvidenceLimit;
    return (
      `${count} posted customer ${count === 1 ? "invoice is" : "invoices are"} ${overdue ? "overdue" : "unpaid (including partly paid)"} as of ${today}, ${amounts} ${overdue ? "overdue" : "outstanding"} in all.` +
      (count > Math.min(shown, limit)
        ? ` Showing the ${Math.min(shown, limit)} with the earliest due dates; open Sales › Invoices or the receivables ageing to see all ${count}.`
        : " Earliest due date first.")
    );
  } catch (error) {
    if (inaccessible(error)) return undefined;
    throw error;
  }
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
        // Record searches never return drafts or HR masters, which only actions cite.
        if (!(match.source in assistantEntities)) return unavailable;
        // The question asked for one field of the single matching record: answer that field.
        const record = await readAssistantRecord(sources, context, company_id, {
          kind: "record",
          source: match.source as RecordSource,
          // Labels are display codes ("CUS-001"); record lookups compare normalized identifiers.
          identifier: normalizeIdentifier(match.label),
          field: intent.field,
        });
        return record?.detail ? answer(evidence(match.source, record, record.detail)) : unavailable;
      }
      case "aggregate":
        return await readAggregate(sources, context, company_id, intent);
      case "report": {
        if (intent.report === "banking-summary")
          return await readBankingSummary(sources, context, company_id, intent.period);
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
        if ("impossible" in directory) {
          const asked = intent.filter && "value" in intent.filter ? intent.filter.value : "";
          const names = [...new Set(directory.impossible.map((state) => status(state).toLowerCase()))];
          return answer(
            [],
            false,
            `${intent.noun.replace(/^./, (letter) => letter.toUpperCase())} don't have the status "${asked}". They can be: ${names.join(", ")}.`,
            true,
          );
        }
        const subject = intent.filter ? `matching ${intent.noun}` : intent.noun;
        const scope =
          (intent.createdByActor ? "you created in this company" : "in this company") +
          (intent.filter
            ? ` (${describeFilter(intent.filter, [input.question, ...[...(input.prior_questions ?? [])].reverse()])})`
            : "");
        if ("currencies" in directory) {
          const [first] = directory.currencies;
          return answer(
            [],
            false,
            `The ${subject} ${scope} are in more than one currency (${directory.currencies.join(", ")}), so I can't rank them by ${directory.label} without converting between currencies. Ask for one currency, for example “top 5 ${intent.noun} by ${directory.label} in ${first}”.`,
            true,
          );
        }
        const total = directory.count;
        if (intent.position && "first" in directory) {
          const [record] = directory.records;
          // Fields asked about the record the previous answer showed must still be that record.
          if (
            intent.followUp &&
            record &&
            input.prior_questions &&
            (input.prior_record?.source !== intent.source || input.prior_record.record_id !== record.id)
          )
            return unavailable;
          if (intent.fields)
            return answer(directory.records.flatMap((row) => evidence(intent.source, row, row.detail)));
          const { ranking } = directory;
          return answer(
            directory.records.flatMap((row) => evidence(intent.source, row, row.detail)),
            directory.hasMore,
            (ranking && directory.first === 1 && !intent.position.fromEnd && directory.records.length
              ? rankingSummary(ranking, directory.records.length, total!, subject, scope)
              : positionSummary(
                  intent.position,
                  directory.first,
                  directory.records.length,
                  total,
                  subject,
                  scope,
                  directory.order,
                )) +
              // Records without the value (such as services, which hold no stock) are not ranked.
              (ranking?.left
                ? ` ${ranking.left} ${ranking.left === 1 ? singular(intent.noun) + " has" : intent.noun + " have"} no ${ranking.label} and ${ranking.left === 1 ? "is" : "are"} not ranked.`
                : ""),
            // Past the end of the list, the summary says how many there are.
            !directory.records.length && total !== undefined,
          );
        }
        const noun = total === 1 ? singular(subject) : subject;
        // A list says how it is sorted, so "the first one" means the same to the user as to Nexora.
        const sorted = intent.action === "list" && directory.order ? `, ${directory.order}` : "";
        // "My sales orders": say that the answer covers everyone's documents.
        const whose = intent.ownNotListed
          ? `I can't tell which ${intent.noun} you created, so this covers the whole company. `
          : "";
        const summary =
          whose +
          (total === 0
            ? `There are no ${subject} ${scope}.`
            : total === undefined
              ? `Showing the first ${directory.records.length} ${subject} ${scope}${sorted}.`
              : `${total} ${noun} ${scope}${sorted}.${
                  intent.action === "list" && directory.hasMore && directory.records.length < total
                    ? ` Showing the first ${directory.records.length}; open ${intent.noun} in Nexora to see all ${grouped(total)}, or narrow the list.`
                    : ""
                }`);
        return answer(
          directory.records.flatMap((row) => evidence(intent.source, row, row.detail)),
          directory.hasMore,
          summary,
          // An exact count of none is an answer, not a missing record.
          total === 0,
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
        // D10: without Finance's receivables access, Sales' own invoice balances answer it.
        if (!receivables(context))
          return (await openInvoicesFromSales(sources, context, company_id, false)) ?? unavailable;
        const rows = await sources.sales?.unpaidInvoices?.(context, company_id);
        return answer(
          rows?.flatMap((row) =>
            evidence("sales-invoice", row, `Outstanding as of ${row.as_of}: ${formatAmount(row.amount, row.currency)}`),
          ) ?? [],
          (rows?.length ?? 0) > limit,
          (await invoiceTotals(sources, context, company_id, false, rows?.length ?? 0)) ??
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
          directory?.items.length
            ? directory.next_cursor
              ? `The first ${directory.items.length} purchase orders waiting for approval; open Purchases › Purchase orders to see them all.`
              : `${directory.items.length} purchase ${directory.items.length === 1 ? "order is" : "orders are"} waiting for approval.`
            : undefined,
        );
      }
      case "overdue-invoices": {
        if (!receivables(context))
          return (await openInvoicesFromSales(sources, context, company_id, true)) ?? unavailable;
        const rows = await sources.sales?.overdueInvoices(context, company_id);
        return answer(
          rows?.flatMap((row) =>
            evidence("sales-invoice", row, `Overdue as of ${row.as_of}: ${formatAmount(row.overdue, row.currency)}`),
          ) ?? [],
          (rows?.length ?? 0) > limit,
          await invoiceTotals(sources, context, company_id, true, rows?.length ?? 0),
        );
      }
      case "low-stock": {
        const rows = await sources.inventory?.belowLowStockLevel(context, company_id);
        const below = rows?.[0]?.total_count ?? 0;
        return answer(
          rows?.flatMap((row) =>
            evidence(
              "product",
              row,
              `${row.name} · On hand: ${quantity(row.on_hand, row.unit)} · Low stock level: ${quantity(row.level, row.unit)}`,
            ),
          ) ?? [],
          (rows?.length ?? 0) > limit,
          below
            ? `${below} ${below === 1 ? "product is" : "products are"} below their low-stock (reorder) level${below > limit ? `; showing the first ${limit}, by product code` : ""}.`
            : undefined,
        );
      }
      case "bank-balances":
      case "account-balances": {
        // Per currency, with a base-currency grand total and the rates used (U1); active accounts only (D7).
        if (sources.banking?.assistantBalanceTotals) {
          const balances = await readBankBalances(sources, context, company_id, {
            asOf: intent.asOf,
            perAccount: intent.kind === "account-balances",
          });
          return balances.status === "answered" && balances.summary && /\bcash\b/i.test(input.question)
            ? { ...balances, summary: `${balances.summary} ${dashboardSampleNote}` }
            : balances;
        }
        const directory = await sources.banking?.listAccounts(
          context,
          bankAccountDirectoryQuerySchema.parse({ company_id, state: "active", limit }),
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
    // D10: sales totals need Finance's receivables access; say so rather than "not found".
    if (needsReceivables(error)) return salesTotalsNeedReceivables;
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}
