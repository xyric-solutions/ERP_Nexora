import {
  assistantQuestionLimit,
  type AssistantAnswer,
  type AssistantConversation,
  type AssistantEvidence,
  type AssistantHelpLink,
  type AssistantMessage,
  type PurchaseKind,
} from "@nexora/contracts";
import { ApiError } from "@/lib/api/generated";
import { salesPages } from "@/features/sales/model/persistent-sales";
import { purchaseSteps } from "@/features/purchasing/model/purchase-workflow";
import { hashForRoute } from "@/shell/config/prototype-route";
import { manufacturingSections } from "@/features/manufacturing/model/manufacturing";
import { fleetSections } from "@/features/fleet/model/fleet";

export const exampleQuestions = [
  { id: "example-invoices", title: "Overdue customer invoices", question: "Which customer invoices are overdue?" },
  { id: "example-cash", title: "Cash position", question: "What is our current cash position?" },
  { id: "example-stock", title: "Stock availability", question: "Which items are below their reorder level?" },
  {
    id: "example-purchase",
    title: "Purchase order status",
    question: "Which purchase orders are waiting for approval?",
  },
] as const;

/**
 * A request that got no answer, from the API's problem details: what happened in
 * plain words, whether trying again can help, and the reference support can trace.
 */
export interface Failure {
  kind: "rate-limited" | "session" | "forbidden" | "conversation-full" | "timeout" | "unavailable" | "error";
  message: string;
  retry: boolean;
  reference?: string;
}

/** The problem an API call ended with, as the chat shows it. */
export function failureFrom(error: unknown): Failure {
  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof ApiError ? error.code : "";
  const reference = error instanceof ApiError && error.correlationId ? { reference: error.correlationId } : {};
  if (status === 429)
    return {
      kind: "rate-limited",
      message: "You’ve asked a lot of questions in the last minute. Please wait a moment, then retry.",
      retry: true,
    };
  if (status === 401)
    return { kind: "session", message: "Your session has ended. Sign in again to continue.", retry: false };
  if (code === "ASSISTANT_CONVERSATION_FULL")
    return {
      kind: "conversation-full",
      message: "This conversation is full. Start a new chat to keep asking.",
      retry: false,
    };
  if (status === 403)
    return {
      kind: "forbidden",
      message:
        code === "IMPERSONATION_RESTRICTED"
          ? "Changes can’t be made while you are impersonating another user."
          : "You don’t have access to this in the selected company.",
      retry: false,
      ...reference,
    };
  if (status === 408)
    return {
      kind: "timeout",
      message:
        "Nexora took too long to answer, so I can’t tell you the result yet. Please retry: nothing is saved before you confirm, and confirming again never saves twice.",
      retry: true,
    };
  if (status === 503)
    return {
      kind: "unavailable",
      message: "The assistant can’t reach Nexora’s records right now. Please retry in a moment.",
      retry: true,
      ...reference,
    };
  return {
    kind: "error",
    message: "The assistant couldn’t check Nexora records. Please retry.",
    retry: true,
    ...reference,
  };
}

export const isFailure = (answer: AssistantAnswer | Failure | undefined): answer is Failure =>
  Boolean(answer && "kind" in answer);

/** One question and its answer; no answer yet means it is being checked. */
export interface Turn {
  question: string;
  answer?: AssistantAnswer | Failure;
}

/** A stored conversation's messages as question-and-answer turns. */
export function turnsFromMessages(messages: readonly AssistantMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ question: message.question });
    else if (turns.length && !turns.at(-1)!.answer) turns.at(-1)!.answer = message.answer;
  }
  return turns;
}

export function conversationTitle(conversation: Pick<AssistantConversation, "title"> | undefined) {
  const title = conversation?.title?.replace(/\s+/g, " ");
  if (!title) return "New conversation";
  if (title.length <= 60) return title;
  // Cut between words, so the name reads as a phrase.
  return `${title
    .slice(0, 58)
    .replace(/\s+\S*$/, "")
    .replace(/[\s,.;:·]+$/, "")}…`;
}

/** The tab-only history kept before conversations were stored on the server (read once to move it). */
export const legacyHistoryKey = (scope: string) => `nexora-ai-chat-v1:${scope}`;

export interface ChatThread {
  id: string;
  questions: string[];
}

export interface ChatHistory {
  activeId: string | null;
  threads: ChatThread[];
}

export function chatThreadTitle(thread: ChatThread | undefined) {
  if (!thread) return "New conversation";
  const sample = exampleQuestions.find(({ id }) => id === thread.id);
  if (sample) return sample.title;
  const title = thread.questions[0].replace(/\s+/g, " ");
  return title.length > 42 ? title.slice(0, 39).trimEnd() + "…" : title;
}

function isChatThread(value: unknown): value is ChatThread {
  if (!value || typeof value !== "object" || !("id" in value) || !("questions" in value)) return false;
  return (
    typeof value.id === "string" &&
    Array.isArray(value.questions) &&
    value.questions.length > 0 &&
    value.questions.every(
      (question: unknown) =>
        typeof question === "string" && question.trim().length > 0 && question.length <= assistantQuestionLimit,
    )
  );
}

export function restoreChatHistory(storageKey: string | null): ChatHistory {
  if (storageKey && typeof window !== "undefined") {
    try {
      const saved: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null");
      if (saved && typeof saved === "object" && "activeId" in saved && "threads" in saved) {
        const { activeId, threads } = saved;
        if (
          Array.isArray(threads) &&
          threads.every(isChatThread) &&
          new Set(threads.map(({ id }) => id)).size === threads.length &&
          (activeId === null || (typeof activeId === "string" && threads.some(({ id }) => id === activeId)))
        ) {
          const savedThreads = threads.filter(
            ({ id, questions }) =>
              questions.length > 1 ||
              !exampleQuestions.some((example) => example.id === id && example.question === questions[0]),
          );
          return { activeId: savedThreads.some(({ id }) => id === activeId) ? activeId : null, threads: savedThreads };
        }
      }
    } catch {
      // Browser storage is optional.
    }
  }
  return { activeId: null, threads: [] };
}

const purchaseRoute = (kind: PurchaseKind) => ({
  moduleId: "purchases",
  pageId: purchaseSteps.find((step) => step.kind === kind)!.page,
});
const bankTransactionRoute = { moduleId: "banking", pageId: "transaction-detail" };
const nominalRoute = { moduleId: "finance", pageId: "nominal-detail" };
type CitationRoute = { moduleId: string; pageId: string; prefix?: string };
const sourceRoutes: Record<AssistantEvidence["source"], CitationRoute> = {
  "sales-order": { moduleId: "sales", pageId: salesPages.order },
  "sales-invoice": { moduleId: "sales", pageId: salesPages.invoice },
  quotation: { moduleId: "sales", pageId: salesPages.quotation },
  "sales-delivery": { moduleId: "sales", pageId: salesPages.delivery },
  "sales-return": { moduleId: "sales", pageId: salesPages.return },
  "sales-credit": { moduleId: "sales", pageId: salesPages.credit },
  "recurring-bill": { moduleId: "sales", pageId: salesPages.recurring },
  "customer-receipt": { moduleId: "sales", pageId: "receipts" },
  "purchase-order": purchaseRoute("order"),
  "purchase-request": purchaseRoute("request"),
  "purchase-quotation": purchaseRoute("rfq"),
  "goods-receipt": purchaseRoute("receipt"),
  "supplier-bill": purchaseRoute("bill"),
  "supplier-payment": purchaseRoute("payment"),
  "multi-supplier-payment": purchaseRoute("multi_payment"),
  customer: { moduleId: "sales", pageId: "customers", prefix: "view:" },
  supplier: { moduleId: "purchases", pageId: "suppliers", prefix: "view:" },
  product: { moduleId: "inventory", pageId: "product-detail" },
  warehouse: { moduleId: "inventory", pageId: "add-warehouse" },
  "stock-movement": { moduleId: "inventory", pageId: "stock-movements" },
  "product-category": { moduleId: "inventory", pageId: "product-configuration" },
  unit: { moduleId: "inventory", pageId: "units-of-measure" },
  "stock-transfer": { moduleId: "inventory", pageId: "stock-transfers" },
  "bank-account": { moduleId: "banking", pageId: "bank-account-detail", prefix: "ledger:" },
  "bank-payment": bankTransactionRoute,
  "bank-receipt": bankTransactionRoute,
  "bank-transfer": bankTransactionRoute,
  "bank-revaluation": { moduleId: "banking", pageId: "revaluation" },
  "bank-reconciliation": { moduleId: "banking", pageId: "bank-reconciliation" },
  "bank-statement-import": { moduleId: "banking", pageId: "bank-statement" },
  employee: { moduleId: "hr", pageId: "employee-record" },
  // A draft has no page of its own until HR approves it; the drafts list shows it.
  "employee-draft": { moduleId: "hr", pageId: "employee-drafts" },
  user: { moduleId: "administration", pageId: "users" },
  "hr-designation": { moduleId: "hr", pageId: "designations" },
  "hr-job-grade": { moduleId: "hr", pageId: "job-grades" },
  "hr-job": { moduleId: "hr", pageId: "jobs" },
  "hr-cost-centre": { moduleId: "hr", pageId: "cost-centres" },
  "hr-work-location": { moduleId: "hr", pageId: "work-locations" },
  "hr-organization-unit": { moduleId: "hr", pageId: "org-structure" },
  "hr-requisition": { moduleId: "hr", pageId: "manpower-requisitions" },
  "hr-job-opening": { moduleId: "hr", pageId: "job-openings" },
  "hr-candidate": { moduleId: "hr", pageId: "candidates" },
  "hr-application": { moduleId: "hr", pageId: "recruitment-pipeline" },
  "hr-offer": { moduleId: "hr", pageId: "offers" },
  "hr-attendance-correction": { moduleId: "hr", pageId: "attendance-corrections" },
  "hr-overtime": { moduleId: "hr", pageId: "overtime" },
  "hr-attendance-period": { moduleId: "hr", pageId: "attendance-period" },
  "hr-shift": { moduleId: "hr", pageId: "shifts" },
  "hr-shift-allocation": { moduleId: "hr", pageId: "shift-assignments" },
  "hr-leave-request": { moduleId: "hr", pageId: "leave-requests" },
  "hr-leave-type": { moduleId: "hr", pageId: "leave-types" },
  "hr-leave-balance": { moduleId: "hr", pageId: "leave-balances" },
  "hr-pay-component": { moduleId: "hr", pageId: "payroll-setup" },
  "hr-salary-structure": { moduleId: "hr", pageId: "salary-structures" },
  "hr-payroll-adjustment": { moduleId: "hr", pageId: "payroll-inputs" },
  "hr-loan": { moduleId: "hr", pageId: "loans-benefits" },
  "hr-payroll-run": { moduleId: "hr", pageId: "payroll-runs" },
  "hr-payroll-journal": { moduleId: "hr", pageId: "payroll-journal" },
  "hr-payroll-payment": { moduleId: "hr", pageId: "payment-batch" },
  "hr-payslip": { moduleId: "hr", pageId: "payslips" },
  "hr-onboarding": { moduleId: "hr", pageId: "onboarding" },
  "hr-probation": { moduleId: "hr", pageId: "probation-reviews" },
  "hr-resignation": { moduleId: "hr", pageId: "resignations" },
  "hr-termination": { moduleId: "hr", pageId: "terminations" },
  "hr-clearance": { moduleId: "hr", pageId: "clearance" },
  "manufacturing-order": { moduleId: "manufacturing", pageId: manufacturingSections.orders.formPage },
  "production-plan": { moduleId: "manufacturing", pageId: manufacturingSections.plans.formPage },
  "bill-of-materials": { moduleId: "manufacturing", pageId: manufacturingSections.boms.formPage },
  "fleet-vehicle": { moduleId: "fleet", pageId: fleetSections.vehicles.formPage! },
  "fleet-driver": { moduleId: "fleet", pageId: fleetSections.drivers.formPage! },
  "fleet-fuel": { moduleId: "fleet", pageId: fleetSections.fuel.listPage, prefix: "view:" },
  "fleet-maintenance": { moduleId: "fleet", pageId: fleetSections.maintenance.listPage, prefix: "view:" },
  asset: { moduleId: "assets", pageId: "asset-detail" },
  "asset-depreciation-run": { moduleId: "assets", pageId: "depreciation-run" },
  "asset-category": { moduleId: "assets", pageId: "asset-classes" },
  "budget-version": { moduleId: "budget", pageId: "budget-entry" },
  "tax-definition": { moduleId: "finance", pageId: "taxes" },
  journal: { moduleId: "finance", pageId: "journal-detail" },
  "expense-account": nominalRoute,
  "nominal-account": nominalRoute,
  "exchange-rate": { moduleId: "finance", pageId: "currencies-fx" },
  "fiscal-period": { moduleId: "configuration", pageId: "company-fiscal-currency" },
  "recurring-journal": { moduleId: "finance", pageId: "recurring-journals" },
  "account-category": { moduleId: "finance", pageId: "coa-categories" },
  "account-section": { moduleId: "finance", pageId: "coa-sections" },
  "subledger-operation": { moduleId: "finance", pageId: "currencies-fx", prefix: "accounting:" },
  project: { moduleId: "finance", pageId: "reporting-projects", prefix: "view:" },
  location: { moduleId: "finance", pageId: "reporting-locations", prefix: "view:" },
};

/** An in-app page a help answer links to; the server only names working pages. */
export function helpHref({ module_id, page_id }: AssistantHelpLink) {
  return hashForRoute({ moduleId: module_id, pageId: page_id });
}

export function evidenceHref({ source, record_id }: AssistantEvidence) {
  const { moduleId, pageId, prefix = "" } = sourceRoutes[source];
  return hashForRoute({ moduleId, pageId, recordRef: prefix + record_id });
}
