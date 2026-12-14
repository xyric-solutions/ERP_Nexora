import {
  assistantTableLimit,
  assistantUnavailableMessage,
  bankAccountDirectoryQuerySchema,
  bankReconciliationDirectoryQuerySchema,
  bankRevaluationDirectoryQuerySchema,
  bankStatementImportDirectoryQuerySchema,
  type AssistantAnswer,
  type AssistantEvidence,
  type BankStatementImportSummary,
} from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { formatAmount, periodWindow } from "./aggregates.js";
import { parsePeriod, periodPhrase } from "./question.js";
import { companyToday, type AssistantSources } from "./records.js";

/**
 * Banking questions the grouped totals and record lists don't answer (assistant plan,
 * Phase B): transfers between two named accounts, the exchange difference on transfers,
 * the unrealized gain or loss by currency, the latest statement import per account, the
 * statement lines still unmatched and the transactions not yet reconciled. Every figure
 * comes from a banking repository's own read (which checks permission and company);
 * nothing here is sent to Gemini.
 */

const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };
const said = (
  summary: string,
  extra: Partial<Extract<AssistantAnswer, { status: "answered" }>> = {},
): AssistantAnswer => ({
  status: "answered",
  summary,
  evidence: [],
  has_more: false,
  ...extra,
});
const inaccessible = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));

const period = `(?:,? (${periodPhrase}))?`;
/** "Bank transfers from Operating to Reserve this year", "how much did we transfer from Payroll to Operating last month?" */
const pairQuestion = new RegExp(
  `^(?:(?:show|list|give|get|what (?:are|were))(?: me)? )?(?:the |our |all )?(?:total |sum of )?(?:(?:posted )?(?:bank |fund |funds |money |internal )?transfers|bank transfers?|how much (?:money )?(?:was |were |did we |have we )?(?:transfer(?:red)?|move[d]?|sen[dt]))(?: made)? from (?:the |our |my )?(.+?) (?:to|into) (?:the |our |my )?(.+?)${period}\\??$`,
  "i",
);
const fxQuestion = new RegExp(
  `^(?:(?:show|what (?:is|was|are|were)|how much (?:is|was))(?: me)? )?(?:the |our |total )*(?:fx|exchange|currency|forex|exchange rate)(?: rate)? (?:differences?|gains?(?: (?:and|or|\\/) loss(?:es)?)?|loss(?:es)?|gain/loss) (?:on|from|in) (?:the |our )?(?:bank |fund |internal )?transfers${period}\\??$`,
  "i",
);
const unrealizedQuestion =
  /\b(?:unreali[sz]ed (?:fx |exchange |currency |forex )?(?:gains?|loss(?:es)?|gain\/loss|result|position)|revaluation (?:gains?|loss(?:es)?|gain\/loss|results?)(?: by currency)?)\b/i;
// "List bank statement imports" is the directory's; these ask for the latest one per account.
const latestImportQuestion =
  /\b(?:(?:latest|last|most recent|newest) (?:bank )?statements?(?: imports?)?(?: imported| uploaded)?|statement imports? (?:per|by|for each) (?:bank )?account|when was (?:the |our )?(?:last|latest) (?:bank )?statement imported)\b/i;
const unmatchedQuestion = /\b(?:unmatched|unreconciled) (?:bank )?statement (?:lines?|rows?|entries|transactions)\b/i;
const unreconciledQuestion =
  /\b(?:unreconciled|uncleared|not (?:yet )?reconciled) (?:bank )?(?:transactions?|items?|entries|lines?|movements?)\b/i;
/** "What currency is Scale Test USD Collections in?", "currency of the Reserve account". */
const currencyQuestion =
  /^(?:(?:what|which) currency (?:is|does) (?:the |our |my )?(.+?) (?:in|use|held in|hold)|(?:what(?:'s| is) )?(?:the )?currency of (?:the |our |my )?(.+?)|(?:is|are) (?:the |our |my )?(.+?) (?:in|held in) ([a-z]{3}))\??$/i;
/** The account named after the question's head: "… for the Operating account". */
const accountAfter = (rest: string) =>
  /\b(?:for|of|on|in) (?:the |our |my )?([^?]+?)\??$/i
    .exec(rest)?.[1]
    ?.replace(/\s+(?:are there|is there|do we have|please)$/i, "");

/** An account as typed: "the Operating account" → "operating". */
const accountWords = (text: string) =>
  text
    .trim()
    .replace(/^(?:the|our|my)\s+/i, "")
    .replace(/\s+(?:bank\s+)?accounts?$/i, "")
    .replace(/\s+bank$/i, "")
    .toLowerCase();

const normal = (question: string) =>
  question
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

/** Whether the text is one of the banking questions answered here. */
export function isBankingQuestion(question: string) {
  const text = normal(question);
  return [
    pairQuestion,
    fxQuestion,
    unrealizedQuestion,
    unmatchedQuestion,
    unreconciledQuestion,
    latestImportQuestion,
    currencyQuestion,
  ].some((pattern) => pattern.test(text));
}

export async function answerBankingQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const text = normal(question);
  const after = (found: RegExpExecArray) => accountAfter(text.slice(found.index + found[0].length));
  try {
    const pair = pairQuestion.exec(text);
    if (pair) return await transfersBetween(sources, context, company, pair[1]!, pair[2]!, pair[3]?.toLowerCase());
    const fx = fxQuestion.exec(text);
    if (fx) return await exchangeDifference(sources, context, company, fx[1]?.toLowerCase());
    const currency = currencyQuestion.exec(text);
    if (currency) return await accountCurrency(sources, context, company, (currency[1] ?? currency[2] ?? currency[3])!);
    if (unrealizedQuestion.test(text)) return await unrealized(sources, context, company);
    const unmatched = unmatchedQuestion.exec(text);
    if (unmatched) return await unmatchedLines(sources, context, company, after(unmatched));
    const unreconciled = unreconciledQuestion.exec(text);
    if (unreconciled) return await unreconciledItems(sources, context, company, after(unreconciled));
    const latest = latestImportQuestion.exec(text);
    if (latest) return await latestImports(sources, context, company, after(latest));
  } catch (error) {
    if (inaccessible(error)) return unavailable;
    throw error;
  }
  return undefined;
}

// ——— Transfers ———

async function transfersBetween(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  from: string,
  to: string,
  when: string | undefined,
): Promise<AssistantAnswer> {
  const transfers = sources.bankTransfers?.assistantTotals;
  if (!transfers) return unavailable;
  const asked = when ? parsePeriod(when) : null;
  const dates = await periodWindow(sources, context, company, asked ?? undefined);
  if (!dates) return said("That period hasn't started yet, so there are no transfers in it.");
  const totals = await transfers.call(sources.bankTransfers, context, {
    company_id: company,
    group_by: "account_pair",
    from: dates.from,
    to: dates.to,
    states: ["posted"],
    order: "highest",
    limit: 100,
  });
  const [source, target] = [accountWords(from), accountWords(to)];
  const rows = totals.rows.filter((row) => {
    const [left = "", right = ""] = row.label.toLowerCase().split(" → ");
    return left.includes(source) && right.includes(target);
  });
  if (!rows.length) {
    const accounts = await sources.banking?.listAccounts(
      context,
      bankAccountDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
    );
    const known = (name: string) =>
      accounts?.items.some((account) => account.account_name.toLowerCase().includes(name));
    const missing = [from, to].filter((name, index) => accounts && !known(index ? target : source));
    if (missing.length)
      return said(
        `I couldn't find a bank account matching ${missing.map((name) => `"${name.trim()}"`).join(" or ")}. Ask "list bank accounts" to see their names.`,
      );
    return said(
      `${dates.label}, by posting date: there are no posted bank transfers from ${from.trim()} to ${to.trim()}.`,
    );
  }
  const base = totals.base_currency;
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  const amounts = new Map<string, number>();
  const baseTotal = rows.every((row) => row.base_amount !== null)
    ? rows.reduce((sum, row) => sum + Number(row.base_amount), 0)
    : null;
  for (const row of rows)
    for (const amount of row.amounts)
      amounts.set(amount.currency, (amounts.get(amount.currency) ?? 0) + Number(amount.amount));
  const sent = [...amounts].map(([currency, amount]) => formatAmount(amount.toFixed(8), currency)).join(" + ");
  return said(
    `${dates.label}, by posting date: ${count} posted bank transfer${count === 1 ? "" : "s"} ${rows
      .map((row) => row.label)
      .join(
        ", ",
      )} totalling ${sent}${baseTotal !== null && [...amounts.keys()].some((currency) => currency !== base) ? ` (${formatAmount(baseTotal.toFixed(8), base)})` : ""}.`,
    rows.length > 1
      ? {
          table: {
            caption: `Posted bank transfers by account pair, ${dates.label}`,
            columns: ["From → to", "Transfers", "Amount sent"],
            rows: rows
              .slice(0, assistantTableLimit)
              .map((row) => [
                row.label,
                String(row.count),
                row.amounts.map((amount) => formatAmount(amount.amount, amount.currency)).join("\n"),
              ]),
          },
        }
      : {},
  );
}

async function exchangeDifference(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  when: string | undefined,
): Promise<AssistantAnswer> {
  const transfers = sources.bankTransfers?.assistantTotals;
  if (!transfers) return unavailable;
  const asked = when ? parsePeriod(when) : null;
  const dates = await periodWindow(sources, context, company, asked ?? undefined);
  if (!dates) return said("That period hasn't started yet, so there are no transfers in it.");
  const query = {
    company_id: company,
    from: dates.from,
    to: dates.to,
    states: ["posted"] as const,
    order: "highest" as const,
    limit: 100,
  };
  // What left the source accounts and what arrived at the receiving ones, both in the base currency.
  const [left, arrived] = await Promise.all([
    transfers.call(sources.bankTransfers, context, { ...query, states: [...query.states], group_by: "from_account" }),
    transfers.call(sources.bankTransfers, context, { ...query, states: [...query.states], group_by: "to_account" }),
  ]);
  const base = left.base_currency;
  if (!left.count)
    return said(`${dates.label}: there are no posted bank transfers, so there is no exchange difference.`);
  if (left.base_total === null || arrived.base_total === null)
    return said(
      `${dates.label}: ${left.unrated} posted transfer${left.unrated === 1 ? " has" : "s have"} no base-currency amount, so the exchange difference can't be worked out.`,
    );
  const difference = Number(arrived.base_total) - Number(left.base_total);
  const foreign =
    left.amounts.some((amount) => amount.currency !== base) ||
    arrived.amounts.some((amount) => amount.currency !== base);
  if (Math.abs(difference) < 0.005)
    return said(
      `${dates.label}, by posting date: no exchange difference on ${left.count} posted bank transfer${left.count === 1 ? "" : "s"}${
        foreign ? "" : ", all between accounts in " + base
      }. ${formatAmount(left.base_total, base)} left the sending accounts and the same arrived.`,
    );
  return said(
    `${dates.label}, by posting date: ${formatAmount(left.base_total, base)} left the sending accounts and ${formatAmount(arrived.base_total, base)} arrived, an exchange ${difference > 0 ? "gain" : "loss"} of ${formatAmount(Math.abs(difference).toFixed(8), base)} on ${left.count} posted bank transfer${left.count === 1 ? "" : "s"}.`,
  );
}

// ——— Revaluation ———

async function unrealized(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
): Promise<AssistantAnswer> {
  const list = sources.bankRevaluations?.list;
  if (!list) return unavailable;
  const items = (
    await list.call(
      sources.bankRevaluations,
      context,
      bankRevaluationDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
    )
  ).items;
  const posted = items.filter((item) => item.state === "posted" || item.state === "reversed");
  const waiting = items.filter((item) => ["draft", "submitted", "approved"].includes(item.state));
  const pending = waiting.length
    ? ` ${waiting.length} revaluation${waiting.length === 1 ? " is" : "s are"} not posted yet (${waiting.map((item) => `${item.voucher_number} ${item.state}`).join(", ")}).`
    : "";
  if (!posted.length)
    return said(
      `No bank revaluation has been posted in this company, so no unrealized exchange gain or loss is recorded on bank balances.${pending}`,
    );
  // The latest posted revaluation of each currency is its current unrealized position.
  const latest = new Map<string, (typeof posted)[number]>();
  for (const item of posted) {
    const seen = latest.get(item.currency);
    if (!seen || item.revaluation_date > seen.revaluation_date) latest.set(item.currency, item);
  }
  const rows = [...latest.values()].sort((a, b) => a.currency.localeCompare(b.currency));
  const result = (item: (typeof rows)[number]) =>
    item.direction === "none"
      ? "None"
      : `${item.direction === "gain" ? "Gain" : "Loss"} ${formatAmount(item.gain_loss_amount.replace(/^-/, ""), item.base_currency)}`;
  const evidence: AssistantEvidence[] = rows.slice(0, 20).map((item) => ({
    source: "bank-revaluation",
    record_id: item.id,
    label: item.voucher_number,
    detail: `${item.currency} at ${item.closing_rate} ${item.base_currency} on ${item.revaluation_date} · ${result(item)}${item.state === "reversed" ? " (reversed)" : ""}`,
  }));
  return said(
    `Unrealized exchange gain or loss on bank balances, from the latest posted revaluation of each currency.${pending}`,
    {
      evidence,
      table: {
        caption: "Latest posted bank revaluation by currency",
        columns: ["Currency", "Revaluation", "Date", "Closing rate", "Unrealized result"],
        rows: rows
          .slice(0, assistantTableLimit)
          .map((item) => [
            item.currency,
            item.voucher_number,
            item.revaluation_date,
            `${item.closing_rate} ${item.base_currency}`,
            `${result(item)}${item.state === "reversed" ? " (reversed)" : ""}`,
          ]),
      },
    },
  );
}

// ——— Statements and reconciliation ———

async function imports(sources: AssistantSources, context: BankingActorContext, company: string) {
  return (
    (await sources.bankStatements?.list(
      context,
      bankStatementImportDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
    )) ?? null
  );
}

const forAccount = (items: BankStatementImportSummary[], account: string | undefined) => {
  if (!account) return items;
  const wanted = accountWords(account);
  return items.filter((item) => item.bank_account_name.toLowerCase().includes(wanted));
};
const noImports =
  "No bank statement has been imported yet. Statements are uploaded in Banking › Bank Statement; manual reconciliations (ticked from the ledger) don't need one.";

async function latestImports(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  account: string | undefined,
): Promise<AssistantAnswer> {
  const directory = await imports(sources, context, company);
  if (!directory) return unavailable;
  const items = forAccount(
    directory.items.filter((item) => item.state !== "rejected"),
    account,
  );
  if (!items.length) return said(account ? `No bank statement has been imported for ${account.trim()}.` : noImports);
  const latest = new Map<string, BankStatementImportSummary>();
  for (const item of items) {
    const seen = latest.get(item.bank_account_id);
    const key = (entry: BankStatementImportSummary) => entry.statement_date_to ?? entry.created_at.slice(0, 10);
    if (!seen || key(item) > key(seen)) latest.set(item.bank_account_id, item);
  }
  const rows = [...latest.values()].sort((a, b) => a.bank_account_name.localeCompare(b.bank_account_name));
  return said(
    `The latest bank statement import of ${rows.length === 1 ? rows[0]!.bank_account_name : `each of ${rows.length} bank accounts`}.`,
    {
      evidence: rows.slice(0, 20).map((item) => ({
        source: "bank-statement-import",
        record_id: item.id,
        label: item.statement_reference,
        detail: `${item.bank_account_name} · ${item.state} · ${item.statement_date_from ?? "?"} to ${item.statement_date_to ?? "?"} · ${item.counts.total} lines`,
      })),
      table: {
        caption: "Latest bank statement import by account",
        columns: ["Bank account", "Statement", "Dates", "Status", "Lines"],
        rows: rows
          .slice(0, assistantTableLimit)
          .map((item) => [
            item.bank_account_name,
            item.statement_reference,
            item.statement_date_from && item.statement_date_to
              ? `${item.statement_date_from} to ${item.statement_date_to}`
              : "—",
            item.state,
            `${item.counts.total} (${item.counts.error} errors)`,
          ]),
      },
    },
  );
}

async function unmatchedLines(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  account: string | undefined,
): Promise<AssistantAnswer> {
  const directory = await imports(sources, context, company);
  if (!directory || !sources.bankStatements || !sources.bankReconciliations) return unavailable;
  const finalized = forAccount(
    directory.items.filter((item) => item.state === "finalized"),
    account,
  );
  if (!finalized.length)
    return said(
      directory.items.length
        ? `No finalized bank statement${account ? ` for ${account.trim()}` : ""} is waiting to be matched. A statement is matched once it is finalized.`
        : noImports,
    );
  const reconciled = (
    await sources.bankReconciliations.list(
      context,
      bankReconciliationDirectoryQuerySchema.parse({ company_id: company, method: "statement_import", limit: 100 }),
    )
  ).items;
  const rows: string[][] = [];
  let total = 0;
  for (const item of finalized) {
    const reconciliation = reconciled.find((entry) => entry.import_id === item.id);
    let lines;
    if (reconciliation) {
      const detail = await sources.bankReconciliations.get(context, reconciliation.id);
      const matched = new Set(
        detail.matches.filter((match) => match.state === "confirmed").map((match) => match.statement_line_id),
      );
      const adjusted = new Set(
        detail.adjustments.filter((entry) => entry.state !== "reversed").map((entry) => entry.statement_line_id),
      );
      lines = detail.statement_lines.filter(
        (line) => line.inclusion_state === "included" && !matched.has(line.id) && !adjusted.has(line.id),
      );
    } else
      lines = (await sources.bankStatements.get(context, item.id)).lines.filter(
        (line) => line.inclusion_state === "included",
      );
    total += lines.length;
    for (const line of lines)
      rows.push([
        item.bank_account_name,
        `${item.statement_reference} row ${line.source_row_number}`,
        line.transaction_date ?? "—",
        line.amount
          ? `${line.direction === "money_in" ? "In" : "Out"} ${formatAmount(line.amount, line.currency)}`
          : "—",
        (line.details ?? line.reference ?? "—").slice(0, 200),
      ]);
  }
  if (!total)
    return said(
      `Every line of the finalized bank statements${account ? ` for ${account.trim()}` : ""} is matched or adjusted.`,
    );
  return said(
    `${total} bank statement line${total === 1 ? " is" : "s are"} not matched to the ledger yet${account ? ` for ${account.trim()}` : ""}${
      total > assistantTableLimit ? ` (the first ${assistantTableLimit} are shown)` : ""
    }. Match them in Banking › Reconciliation, or add an adjustment for a charge or interest ("add a bank charge adjustment").`,
    {
      table: {
        caption: "Unmatched bank statement lines",
        columns: ["Bank account", "Line", "Date", "Amount", "Details"],
        rows: rows.slice(0, assistantTableLimit),
      },
      has_more: total > assistantTableLimit,
    },
  );
}

async function unreconciledItems(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  account: string | undefined,
): Promise<AssistantAnswer> {
  const reconciliations = sources.bankReconciliations;
  if (!sources.banking || !reconciliations?.setup) return unavailable;
  const [directory, done, today] = await Promise.all([
    sources.banking.listAccounts(
      context,
      bankAccountDirectoryQuerySchema.parse({ company_id: company, state: "active", limit: 100 }),
    ),
    reconciliations.list(
      context,
      bankReconciliationDirectoryQuerySchema.parse({ company_id: company, state: "approved", limit: 100 }),
    ),
    companyToday(sources, context, company),
  ]);
  const wanted = account ? accountWords(account) : undefined;
  const items = directory.items.filter((item) => !wanted || item.account_name.toLowerCase().includes(wanted));
  if (!items.length) return said(`I couldn't find an active bank account matching "${account?.trim()}".`);
  // Banking's own reconciliation setup: posted ledger lines not yet reconciled, from the day after
  // the last approved reconciliation of the account (or from the start) up to today.
  const rows: {
    name: string;
    since: string;
    count: number | null;
    money_in: string;
    money_out: string;
    currency: string;
  }[] = [];
  for (const item of items.slice(0, 20)) {
    const last = done.items
      .filter((entry) => entry.bank_account_id === item.id)
      .map((entry) => entry.statement_date)
      .sort()
      .at(-1);
    const since = last ? nextDay(last) : earliest;
    if (since > today) {
      rows.push({ name: item.account_name, since, count: 0, money_in: "0", money_out: "0", currency: item.currency });
      continue;
    }
    try {
      const found = await reconciliations.setup(context, {
        company_id: company,
        bank_account_id: item.id,
        period_start: since,
        period_end: today,
        statement_date: today,
      });
      rows.push({
        name: item.account_name,
        since,
        count: found.available_transaction_count,
        money_in: found.available_receipts,
        money_out: found.available_payments,
        currency: found.currency,
      });
    } catch (error) {
      // More than 2,000 lines is more than Banking reads at once for one reconciliation.
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "RECONCILIATION_LEDGER_POPULATION_TOO_LARGE"
      )
        rows.push({
          name: item.account_name,
          since,
          count: null,
          money_in: "",
          money_out: "",
          currency: item.currency,
        });
      else throw error;
    }
  }
  const known = rows.filter((row) => row.count !== null);
  const total = known.reduce((sum, row) => sum + row.count!, 0);
  const large = rows.filter((row) => row.count === null).map((row) => row.name);
  const scope = wanted
    ? ` on ${rows.map((row) => row.name).join(", ")}`
    : ` across ${rows.length} active bank account${rows.length === 1 ? "" : "s"}`;
  const first = rows.find((row) => row.count)?.name ?? rows[0]!.name;
  return said(
    `${large.length ? "At least " : ""}${total} posted bank ledger line${total === 1 ? " is" : "s are"} not reconciled yet${scope}, up to ${today}${
      large.length ? ` (${large.join(", ")}: more than 2,000, so reconcile it a period at a time)` : ""
    }. To reconcile, ask "reconcile ${first} with a closing balance of …".`,
    rows.length > 1 || !wanted
      ? {
          table: {
            caption: "Posted bank ledger lines not yet reconciled",
            columns: ["Bank account", "Since", "Lines", "Money in", "Money out"],
            rows: rows
              .slice(0, assistantTableLimit)
              .map((row) => [
                row.name,
                row.since === earliest ? "Never reconciled" : row.since,
                row.count === null ? "More than 2,000" : String(row.count),
                row.count === null ? "—" : formatAmount(row.money_in, row.currency),
                row.count === null ? "—" : formatAmount(row.money_out, row.currency),
              ]),
          },
        }
      : {},
  );
}

/** The first day read for an account never reconciled. */
const earliest = "2000-01-01";
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// ——— Bank accounts ———

async function accountCurrency(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  account: string,
): Promise<AssistantAnswer> {
  if (!sources.banking) return unavailable;
  const wanted = accountWords(account);
  const directory = await sources.banking.listAccounts(
    context,
    bankAccountDirectoryQuerySchema.parse({ company_id: company, limit: 100 }),
  );
  const exact = directory.items.filter((item) => item.account_name.toLowerCase() === wanted);
  const found = exact.length
    ? exact
    : directory.items.filter((item) => item.account_name.toLowerCase().includes(wanted));
  if (!found.length)
    return said(
      `I couldn't find a bank account matching "${account.trim()}". Ask "list bank accounts" to see their names.`,
    );
  return said(
    found
      .slice(0, 10)
      .map(
        (item) =>
          `${item.account_name} is held in ${item.currency}${item.state === "active" ? "" : ` (${item.state.replace(/_/g, " ")})`}.`,
      )
      .join(" "),
    {
      evidence: found.slice(0, 20).map((item) => ({
        source: "bank-account",
        record_id: item.id,
        label: item.account_name,
        detail: `${item.currency} · ledger balance ${formatAmount(item.ledger_balance, item.currency)}`,
      })),
    },
  );
}
