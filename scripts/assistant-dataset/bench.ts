import { PassThrough } from "node:stream";
import { Redis } from "ioredis";
import pg from "pg";
import request from "supertest";
import { createLogger, createMetrics } from "../../packages/observability/src/index.js";
import { createApp } from "../../server/api/src/app.js";
import { createAssistantRateLimiter } from "../../server/api/src/modules/assistant/rate-limit.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { RedisLoginThrottleStore } from "../../server/api/src/modules/auth/redis-throttle-store.js";
import { SourceTenantAuthenticationRepository } from "../../server/api/src/modules/auth/source-repository.js";
import type { TenantAuthApiService, TenantSessionApiService } from "../../server/api/src/modules/auth/tenant-router.js";
import { loadActors } from "./actors.js";
import { assistantSources } from "./assistant-sources.js";
import { closePools, pool } from "./guard.js";
import { readRunRecord } from "./run-record.js";

/**
 * Assistant latency on the seeded company: every question is asked once to warm
 * up, then `--rounds=N` more times (default 5). Prints p50/p95 over all timed
 * answers, the slowest questions, and the SQL statements that took the most
 * time, so they can be checked with EXPLAIN ANALYZE. Rule-based answers only
 * (no HTTP, session or Gemini). Usage:
 *   tsx scripts/assistant-dataset/bench.ts [--run=full] [--rounds=5]
 */
const questions = [
  // Records by code and by name
  "Show SO-600",
  "What is the total of INV-700?",
  "Who is the customer on SO-123?",
  "What is the status of PO-250?",
  "Show purchase request PRQ-300",
  "Show bank payment BP-2026-00000318",
  "Show journal MJ-2026-000251",
  "Show fleet vehicle VEH-001",
  "Show customer Summit Foods & Co",
  "Email of Summit Foods & Co",
  "What is the phone number of supplier Lahore Solar & Co 1001?",
  "Which department is Noah Iqbal in?",
  "How many units of Pro LED Panel are in stock?",
  "Show product PRD-001",
  "Compare SO-001 and SO-002 by total.",
  "SUP-003",
  "INV-001",
  "Show XYZ-999",
  // Directories: counts and lists, with and without filters
  "How many sales orders are there?",
  "How many approved sales orders are there?",
  "How many draft quotations are there?",
  "How many sales invoices dated between 2025-07-01 and 2026-06-30?",
  "How many products do we have?",
  "How many inactive customers are there?",
  "How many approved purchase requests are there?",
  "How many bank payments are there?",
  "How many journal entries are there?",
  "How many fleet fuel entries are there?",
  "How many employees are in the Sales department?",
  "List approved sales orders",
  "Show draft quotations",
  "Show sales orders for customer Summit Foods & Co",
  "Show bank payments dated between 2026-01-01 and 2026-01-31",
  "Who works in Sales?",
  // Topics
  "Which items are below their reorder level?",
  "Which customer invoices are overdue?",
  "Which invoices are unpaid?",
  "Which customer has the highest total sales?",
  "Which purchase orders are waiting for approval?",
  "What is the current balance of each bank account?",
  "How many employees are registered?",
  "Which sales orders were created this month?",
  "How many customers do we have?",
  // Reports
  "What is our financial position?",
  "What is the total inventory value?",
  "What is the value of our fixed assets?",
  "Which budgets are exceeded?",
  "Show the P&L for last fiscal year",
  "What was revenue this fiscal year?",
  "Total sales last month",
  "What is our profit this quarter?",
  // Not understood
  "Tell me something interesting",
];

type Statement = { count: number; total: number; max: number };
const statements = new Map<string, Statement>();
let recording = false;
let statementsThisAnswer = 0;
// Time every statement the repositories run (they all go through pg.Client#query).
const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
  const result = query.apply(this, args);
  const config = args[0];
  const text = typeof config === "string" ? config : (config as { text?: string } | undefined)?.text;
  if (!recording || !text || !(result instanceof Promise) || /^\s*(begin|commit|rollback|select set_config)/i.test(text))
    return result;
  statementsThisAnswer++;
  const started = performance.now();
  const key = text.replace(/\s+/g, " ").trim().slice(0, 160);
  return result.finally(() => {
    const ms = performance.now() - started;
    const entry = statements.get(key) ?? { count: 0, total: 0, max: 0 };
    entry.count++;
    entry.total += ms;
    entry.max = Math.max(entry.max, ms);
    statements.set(key, entry);
  });
} as typeof pg.Client.prototype.query;

const option = (name: string) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split("=")[1];
const label = option("run") ?? "full";
const rounds = Number(option("rounds") ?? 5);
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};

try {
  const record = await readRunRecord(label);
  const { maker } = await loadActors(record.companyId);
  const sources = assistantSources();
  const http = process.argv.includes("--http") ? await httpAsk(sources, maker, record.companyId) : undefined;
  const ask = (question: string) =>
    http ? http.ask(question) : answerAssistantQuestion(sources, maker, { company_id: record.companyId, question });
  const statuses = new Map<string, string>();
  for (const question of questions) statuses.set(question, (await ask(question)).status);
  recording = true;
  const timings = new Map<string, number[]>(questions.map((question) => [question, []]));
  const perAnswer = new Map<string, number>();
  for (let round = 0; round < rounds; round++)
    for (const question of questions) {
      statementsThisAnswer = 0;
      const started = performance.now();
      await ask(question);
      timings.get(question)!.push(performance.now() - started);
      perAnswer.set(question, statementsThisAnswer);
    }
  recording = false;
  const all = [...timings.values()].flat();
  console.log(`${questions.length} questions × ${rounds} rounds: p50 ${percentile(all, 50).toFixed(0)} ms, p95 ${percentile(all, 95).toFixed(0)} ms, max ${Math.max(...all).toFixed(0)} ms\n`);
  console.log("Slowest questions (p95 of rounds):");
  for (const [question, values] of [...timings].sort((a, b) => percentile(b[1], 95) - percentile(a[1], 95)).slice(0, 12))
    console.log(`  ${percentile(values, 95).toFixed(0).padStart(5)} ms  [${statuses.get(question)}] ${question}`);
  console.log("\nMost SQL statements per answer (excluding transaction control):");
  for (const [question, count] of [...perAnswer].sort((a, b) => b[1] - a[1]).slice(0, 8))
    console.log(`  ${String(count).padStart(5)}  ${question}`);
  console.log("\nSQL by total time (count, total ms, max ms):");
  for (const [text, entry] of [...statements].sort((a, b) => b[1].total - a[1].total).slice(0, 15))
    console.log(`  ${String(entry.count).padStart(4)} ${entry.total.toFixed(0).padStart(7)} ${entry.max.toFixed(0).padStart(5)}  ${text}`);
  await http?.close();
} finally {
  await closePools();
}

/**
 * `--http`: each question goes through the real Express app (origin check, session
 * and account loading, the Redis rate limiter, validation, JSON). Only the
 * cookie-to-session lookup is stubbed; the limiter's allowance is raised so the
 * benchmark exercises Redis without being refused.
 */
async function httpAsk(sources: AssistantSources, maker: Awaited<ReturnType<typeof loadActors>>["maker"], company: string) {
  const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const auth = new SourceTenantAuthenticationRepository(pool);
  const app = createApp({
    config: { allowedOrigins: new Set<string>() },
    logger: createLogger(new PassThrough()),
    metrics: createMetrics(),
    readiness: {},
    authService: {
      loadAuthenticatedAccount: (tenantId: string, userId: string) => auth.loadAuthenticatedAccount(tenantId, userId, new Date()),
    } as unknown as TenantAuthApiService,
    sessionService: {
      get: async () => ({ tenantId: maker.tenantId, userId: maker.actor.userId, activeCompanyId: company }),
    } as unknown as TenantSessionApiService,
    assistantRateLimiter: createAssistantRateLimiter(
      new RedisLoginThrottleStore(redis, `nexora:assistant:bench:${Date.now()}`),
      "b".repeat(32),
      1_000_000,
    ),
    ...Object.fromEntries(Object.entries(serverDependencies(sources))),
  });
  return {
    async ask(question: string) {
      const response = await request(app)
        .post("/api/v1/assistant/questions")
        .set("cookie", "nexora_session=bench")
        .send({ company_id: company, question });
      if (response.status !== 200) throw new Error(`HTTP ${response.status} for "${question}"`);
      return response.body as { status: string };
    },
    close: () => redis.quit(),
  };
}

/** The app dependencies that createApp passes to the assistant as its sources. */
function serverDependencies(sources: AssistantSources) {
  return {
    salesRepository: sources.sales,
    procurementRepository: sources.purchases,
    inventoryRepository: sources.inventory,
    stockRepository: sources.stock,
    bankingRepository: sources.banking,
    bankingPaymentRepository: sources.payments,
    bankingReceiptRepository: sources.receipts,
    bankingTransferRepository: sources.bankTransfers,
    hrRepository: sources.people,
    subledgerRepository: sources.subledger,
    manufacturingRepository: sources.manufacturing,
    fleetRepository: sources.fleet,
    fixedAssetsService: sources.assets,
    budgetRepository: sources.budget,
    taxRepository: sources.tax,
    financeJournalRepository: sources.journals,
    financeNominalRepository: sources.nominals,
    referenceMasterRepository: sources.masters,
    companyClock: sources.clock,
  } as unknown as Partial<Parameters<typeof createApp>[0]>;
}
