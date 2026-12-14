import {
  hrEmployeeDirectoryQuerySchema,
  hrEmployeeDraftDirectoryQuerySchema,
  purchaseQuerySchema,
  salesQuerySchema,
  assistantUnavailableMessage,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { money as amountText, readableDate } from "./actions/fields.js";
import { status, type AssistantSources } from "./records.js";
import { findUser } from "./security-questions.js";

/**
 * "Show …" for one record, where the plain record lookup leaves something out (remaining-issues report
 * of 2026-12-11, R7): an employee who is still a draft, a user, and what a purchase request or sales
 * order holds (supplier, items, tax treatment, notes). Rule-based; people are never sent to Gemini.
 */
const lead = String.raw`^(?:please |can you |could you )?(?:show|display|view|find|get|open|look up|give me|what is|who is)(?: me)? (?:the |our |a )?`;
const employeeAsked = new RegExp(
  `${lead}(?:draft )?(?:employee|staff member)(?: draft)?(?: record)?(?: named| called)? (.+)$`,
  "i",
);
const userAsked = new RegExp(`${lead}(?:system )?(?:user|user account|login)(?: named| called)? (.+)$`, "i");
const documentAsked = new RegExp(
  `${lead}(?:(?:purchase (?:request|order|quotation)|request for quotation|rfq|sales (?:order|quotation|invoice)|quotation|order|invoice|request)s? )?((?:PRQ|PO|RFQ|SO|QTN|INV)-\\d+)$`,
  "i",
);

const said = (summary: string, evidence: AssistantEvidence[] = []): AssistantAnswer => ({
  status: "answered",
  summary,
  evidence,
  has_more: false,
});
const notFound: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const unquoted = (text: string) =>
  text
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .trim();
const plain = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
const refused = (error: unknown) => {
  const code = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
  return code === 401 || code === 403 || code === 404;
};
const trimmedQuantity = (value: string) => (value.includes(".") ? value.replace(/\.?0+$/, "") : value);

export async function answerRecordDetails(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");
  const user = userAsked.exec(text);
  if (user) return findUser(sources, context, unquoted(user[1]!));
  try {
    const employee = employeeAsked.exec(text);
    if (employee) return await employeeRecord(sources, context, company, unquoted(employee[1]!));
    const document = documentAsked.exec(text);
    if (document) return await documentRecord(sources, context, company, document[1]!.toUpperCase());
  } catch (error) {
    if (refused(error)) return notFound;
    throw error;
  }
  return undefined;
}

// ——— Employees, registered or still a draft ———

async function employeeRecord(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  asked: string,
): Promise<AssistantAnswer | undefined> {
  const hr = sources.people;
  // "EMP-257 Sara Khan": the number decides.
  const wanted = /^([A-Z]{2,6}-\d+)\b/i.exec(asked)?.[1] ?? asked;
  if (!hr?.listEmployeeDrafts || !wanted) return undefined;
  const same = (row: { employee_number: string; display_name: string }) =>
    plain(row.employee_number) === plain(wanted) || plain(row.display_name) === plain(wanted);
  const registered = (
    await hr.listEmployees(
      context,
      hrEmployeeDirectoryQuerySchema.parse({ company_id: company, search: wanted, limit: 20 }),
    )
  ).items.filter(same);
  const drafts = (
    await hr.listEmployeeDrafts(
      context,
      hrEmployeeDraftDirectoryQuerySchema.parse({ company_id: company, search: wanted, status: "all", limit: 20 }),
    )
  ).items.filter(same);
  if (registered.length + drafts.length > 1) {
    const found = [...registered, ...drafts].slice(0, 6);
    return said(
      `${registered.length + drafts.length} employees match "${wanted}": ${found
        .map((row) => `${row.employee_number} ${row.display_name}`)
        .join(", ")}. Ask with the employee number.`,
    );
  }
  const one = registered[0] ?? drafts[0];
  if (!one) return undefined;
  // Pay only for someone who may read pay, and never while impersonating.
  const mayReadPay =
    context.actor.permissions.includes("hr.payroll.salary.read") &&
    !context.realActorId &&
    !context.impersonationRequestId;
  const proposed = mayReadPay ? await hr.assistantProposedSalary?.(context, company, one.id) : undefined;
  const salary = proposed ? `proposed monthly salary ${proposed.currency_code} ${amountText(proposed.amount)}` : "";
  const draft = registered[0] ? undefined : drafts[0];
  if (draft) {
    const parts = [
      `Draft profile (${draft.status === "pending_approval" ? "waiting for HR approval or hire" : "not submitted yet"})`,
      `joining ${draft.joined_on}`,
      draft.work_email ? `email: ${draft.work_email}` : "email: not recorded",
      salary || (mayReadPay ? "no salary recorded" : ""),
    ];
    return said(`${draft.employee_number} · ${draft.display_name}: ${parts.filter(Boolean).join(", ")}.`, [
      {
        source: "employee-draft",
        record_id: draft.id,
        label: draft.employee_number,
        detail: [draft.display_name, ...parts].filter(Boolean).join(" · ").slice(0, 500),
      },
    ]);
  }
  // A hired employee's own record, read as always; the proposed salary is only added to it.
  if (!salary) return undefined;
  const hired = registered[0]!;
  return said(
    `${hired.employee_number} · ${hired.display_name}: ${status(hired.status)}, ${hired.designation ?? "no designation"}, ${hired.department ?? "no department"}; ${salary} when the profile was created.`,
    [{ source: "employee", record_id: hired.id, label: hired.employee_number, detail: hired.display_name }],
  );
}

// ——— Purchase and sales documents: the header, its lines and its notes ———

type Line = { description: string; quantity: string; unit: string; price: string; total?: string; tax: string };

const purchaseKinds = { PRQ: "request", RFQ: "rfq", PO: "order" } as const;
const salesKinds = { SO: "order", QTN: "quotation", INV: "invoice" } as const;

async function documentRecord(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  code: string,
): Promise<AssistantAnswer | undefined> {
  const prefix = code.split("-")[0]!;
  if (prefix in purchaseKinds) {
    const kind = purchaseKinds[prefix as keyof typeof purchaseKinds];
    const query = purchaseQuerySchema.parse({ company_id: company, kind, limit: 2 });
    const found = (await sources.purchases?.list(context, query, code.toLowerCase(), { offset: 0 }))?.items ?? [];
    // Not one exact match, or an incomplete copy: the usual answer.
    const record = found.length === 1 && found[0]!.lines ? found[0] : undefined;
    if (!record) return found.length === 1 ? undefined : notFound;
    const noun = { request: "Purchase request", rfq: "Request for quotation", order: "Purchase order" }[kind];
    return shown({
      source: ({ request: "purchase-request", rfq: "purchase-quotation", order: "purchase-order" } as const)[kind],
      id: record.id,
      code,
      noun,
      state: record.state,
      party: record.supplier_name
        ? `${kind === "request" ? "Preferred supplier" : "Supplier"}: ${record.supplier_name}`
        : kind === "request"
          ? "Preferred supplier: none chosen"
          : "",
      total: `${record.currency} ${amountText(record.total_amount)}`,
      date: record.document_date,
      due: record.due_date,
      reference: record.reference,
      notes: record.notes,
      tax: "",
      lines: record.lines.map((line) => ({
        description: line.product_name || line.description,
        quantity: line.quantity,
        unit: line.uom,
        price: line.unit_price,
        tax: Number(line.tax_percent) ? `${trimmedQuantity(line.tax_percent)}% tax` : "",
      })),
      currency: record.currency,
    });
  }
  const kind = salesKinds[prefix as keyof typeof salesKinds];
  const query = salesQuerySchema.parse({ company_id: company, kind, limit: 2 });
  const found = (await sources.sales?.list(context, query, code.toLowerCase()))?.items ?? [];
  const record = found.length === 1 && found[0]!.lines ? found[0] : undefined;
  if (!record) return found.length === 1 ? undefined : notFound;
  const taxed = record.lines.some((line) => line.tax_snapshot);
  return shown({
    source: ({ order: "sales-order", quotation: "quotation", invoice: "sales-invoice" } as const)[kind],
    id: record.id,
    code,
    noun: { order: "Sales order", quotation: "Sales quotation", invoice: "Sales invoice" }[kind],
    state: record.state,
    party: record.customer_name ? `Customer: ${record.customer_name}` : "",
    total: `${record.currency} ${amountText(record.total_amount)}`,
    date: record.document_date,
    due: record.due_date,
    reference: record.reference,
    notes: record.notes,
    tax: taxed
      ? `Tax: ${record.currency} ${amountText(record.tax_amount)}`
      : record.no_tax_reason
        ? `No tax: ${record.no_tax_reason}`
        : "No tax chosen",
    lines: record.lines.map((line) => ({
      description: line.product_name || line.description,
      quantity: line.quantity,
      unit: line.unit,
      price: line.unit_price,
      tax: "",
    })),
    currency: record.currency,
  });
}

function shown(record: {
  source: AssistantEvidence["source"];
  id: string;
  code: string;
  noun: string;
  state: string;
  party: string;
  total: string;
  date: string;
  due: string | null;
  reference: string;
  notes: string;
  tax: string;
  lines: Line[];
  currency: string;
}): AssistantAnswer {
  const facts = [
    record.noun,
    `Status: ${status(record.state)}`,
    record.party,
    `Total: ${record.total}`,
    record.tax,
    `Date: ${readableDate(record.date)}`,
    record.due ? `Due: ${readableDate(record.due)}` : "",
    record.reference ? `Reference: ${record.reference}` : "",
    record.notes ? `Notes: ${record.notes}` : "",
  ].filter(Boolean);
  return {
    status: "answered",
    summary: `${record.code} · ${facts.join(" · ")}`.slice(0, 1800),
    evidence: [
      { source: record.source, record_id: record.id, label: record.code, detail: facts.join(" · ").slice(0, 500) },
    ],
    has_more: false,
    ...(record.lines.length
      ? {
          table: {
            caption: `Items on ${record.code}`,
            columns: ["Item", "Quantity", `Price (${record.currency})`],
            rows: record.lines
              .slice(0, 20)
              .map((line) => [
                line.description.slice(0, 120),
                `${trimmedQuantity(line.quantity)} ${line.unit}`,
                `${amountText(line.price)}${line.tax ? ` + ${line.tax}` : ""}`,
              ]),
          },
        }
      : {}),
  };
}
