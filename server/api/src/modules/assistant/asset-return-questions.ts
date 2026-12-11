import {
  assetQuerySchema,
  assistantUnavailableMessage,
  type AssistantAnswer,
  type AssistantEvidence,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import { formatAmount } from "./aggregates.js";
import type { AssistantSources } from "./records.js";

/**
 * Asset returns and refunds (assistant plan, Phase P, P6): an asset bought from a supplier and
 * sent back is a Fixed Assets "return" event (with the supplier's credit note), and the money the
 * supplier pays back is a "refund" event against that return. Read only, with assets.asset.read,
 * as the Fixed Assets screens show them: returns, refunds, and refunds still owed by suppliers
 * (the dashboard's outstanding refunds). Recording them stays in Fixed Assets (Phase FA).
 * Rule-based: nothing here is sent to Gemini.
 */

type Assets = NonNullable<AssistantSources["assets"]>;
type Event = Awaited<ReturnType<Assets["workspace"]>>["events"][number];

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false, ...extra });
const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "");

const request =
  /^(?:please |can you |could you |i want to |i need to |let'?s )?(?:create|add|make|record|enter|new|return|refund|edit|change|update|submit|approve|reject|post|cancel|delete|remove)\b/i;
const assetWords = /\b(?:fixed )?assets?\b/i;
const returnWords = /\b(?:returns?|returned)\b/i;
const refundWords = /\b(?:refunds?|refunded)\b/i;
const owedWords =
  /\b(?:outstanding|due|owed?|owing|pending|awaiting|expected|still|not (?:yet )?(?:received|refunded|paid))\b/i;

type Kind = "returns" | "refunds" | "owed";
function kindOf(text: string): Kind | undefined {
  if (request.test(text) || !assetWords.test(text)) return undefined;
  if (refundWords.test(text)) return owedWords.test(text) ? "owed" : "refunds";
  if (returnWords.test(text)) return "returns";
  return undefined;
}

export const isAssetReturnQuestion = (question: string) => kindOf(normal(question)) !== undefined;

const stateWords: Record<string, string> = {
  draft: "draft",
  submitted: "waiting for approval",
  approved: "approved, not posted",
  rejected: "rejected",
  posted: "posted",
};
const shown = 15;

export async function answerAssetReturnQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const kind = kindOf(normal(question));
  if (!kind) return undefined;
  const assets = sources.assets;
  const reports = sources.assetReports;
  if (!assets || !reports?.dashboard) return unavailable;
  if (!context.actor.permissions.includes("assets.asset.read"))
    return help(
      "Asset returns and refunds are in Fixed Assets: reading them needs assets.asset.read, which you don't have in this company.",
    );
  try {
    const dashboard = await reports.dashboard(context, assetQuerySchema.parse({ company_id: company, limit: 100 }));
    const owed = new Map(dashboard.refunds.map((row) => [row.return_code, row]));
    const returns = await eventsOf(assets, context, company, "return");
    // Asset amounts are in the company's base currency, which every asset carries.
    const currency = returns.assets[0]?.base_currency ?? "";
    const money = (amount: string) => (currency ? formatAmount(amount, currency) : amount);
    if (kind === "owed") {
      if (!dashboard.refunds.length) return said("No refunds are still owed by suppliers for returned assets.");
      const rows = dashboard.refunds.map(
        (row) =>
          `${row.return_code} · ${row.asset_code} ${row.asset_name} · ${row.supplier_name} · returned ${readableDate(row.date)} · ${money(row.outstanding)} of ${money(row.amount)} still to refund`,
      );
      return said(
        `Suppliers still owe ${money(dashboard.refund_outstanding)} in refunds for ${plural(dashboard.refunds.length, "returned asset")}${dashboard.refunds_next_offset !== null ? " (the first 100 are listed)" : ""}:\n${rows.slice(0, shown).join("\n")}${rows.length > shown ? `\n… and ${rows.length - shown} more` : ""}`,
        {
          evidence: dashboard.refunds.slice(0, 20).map((row) => ({
            source: "asset",
            record_id: row.asset_id,
            label: row.asset_code,
            detail: `${row.asset_name} · ${row.return_code} · ${money(row.outstanding)} still to refund`.slice(0, 500),
          })),
          has_more: dashboard.refunds.length > 20 || dashboard.refunds_next_offset !== null,
        },
      );
    }
    const events = kind === "returns" ? returns : await eventsOf(assets, context, company, "refund");
    if (kind === "returns") {
      if (!events.items.length)
        return said(
          `No assets have been returned to suppliers${dashboard.returned ? `, though ${plural(dashboard.returned, "asset")} ${dashboard.returned === 1 ? "is" : "are"} marked returned` : ""}.`,
        );
      const suppliers = new Map(returns.assets.map((asset) => [asset.id, asset.supplier_name ?? null]));
      const rows = events.items.map((event) =>
        returnRow(event, money, owed.get(event.code)?.outstanding, suppliers.get(event.asset_id) ?? null),
      );
      return said(
        `${plural(events.items.length, "asset return")}${events.more ? " (the latest 100)" : ""}, latest first${dashboard.refunds.length ? `; suppliers still owe ${money(dashboard.refund_outstanding)} in refunds on them` : ""}:\n${rows.slice(0, shown).join("\n")}${rows.length > shown ? `\n… and ${rows.length - shown} more` : ""}`,
        {
          evidence: events.items
            .slice(0, 20)
            .map((event) => evidenceOf(event, `Return · ${stateWords[event.state] ?? event.state}`)),
          has_more: events.more || rows.length > shown,
        },
      );
    }
    if (!events.items.length) return said("No refunds have been recorded for returned assets.");
    const codes = new Map(returns.items.map((event) => [event.id, event.code]));
    const rows = events.items.map((event) => {
      const input = event.input as { amount?: string; return_event_id?: string };
      return `${event.code} · ${event.asset_code} · ${readableDate(event.date)} · ${stateWords[event.state] ?? event.state} · ${money(input.amount ?? "0")}${input.return_event_id && codes.get(input.return_event_id) ? ` · for return ${codes.get(input.return_event_id)}` : ""}`;
    });
    return said(
      `${plural(events.items.length, "asset refund")}${events.more ? " (the latest 100)" : ""}, latest first:\n${rows.slice(0, shown).join("\n")}${rows.length > shown ? `\n… and ${rows.length - shown} more` : ""}`,
      {
        evidence: events.items
          .slice(0, 20)
          .map((event) => evidenceOf(event, `Refund · ${stateWords[event.state] ?? event.state}`)),
        has_more: events.more || rows.length > shown,
      },
    );
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
}

/** The latest 100 events of one type, with the assets the workspace read (their currency and supplier). */
async function eventsOf(assets: Assets, context: BankingActorContext, company: string, type: "return" | "refund") {
  const workspace = await assets.workspace(
    context,
    assetQuerySchema.parse({ company_id: company, event_type: type, limit: 100 }),
  );
  const items = workspace.events.filter((event) => event.type === type);
  return { items, more: workspace.events.length >= 100, assets: workspace.assets.items };
}

function returnRow(
  event: Event,
  money: (amount: string) => string,
  outstanding: string | undefined,
  supplier: string | null,
) {
  const input = event.input as {
    amount?: string;
    credit_note_reference?: string;
    expected_refund_date?: string;
  };
  return [
    `${event.code} · ${event.asset_code} · ${readableDate(event.date)} · ${stateWords[event.state] ?? event.state}`,
    supplier,
    money(input.amount ?? "0"),
    input.credit_note_reference ? `credit note ${input.credit_note_reference}` : null,
    outstanding && Number(outstanding) > 0
      ? `${money(outstanding)} still to refund${input.expected_refund_date ? ` (expected ${readableDate(input.expected_refund_date)})` : ""}`
      : event.state === "posted"
        ? "refunded"
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const evidenceOf = (event: Event, detail: string): AssistantEvidence => ({
  source: "asset",
  record_id: event.asset_id,
  label: event.asset_code,
  detail: `${event.code} · ${detail}`.slice(0, 500),
});
