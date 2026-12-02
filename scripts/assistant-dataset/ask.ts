import { loadConfig } from "../../server/api/src/config.js";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import { SourceSalesRepository } from "../../server/api/src/modules/sales/source-repository.js";
import { SourceBankingRepository } from "../../server/api/src/modules/banking/source-repository.js";
import { BankingIdentifierCrypto } from "../../server/api/src/modules/banking/crypto.js";
import { SourceHrRepository } from "../../server/api/src/modules/hr/source-repository.js";
import { SubledgerReports } from "../../server/api/src/modules/finance/subledger/reports.js";
import { FixedAssetsService } from "../../server/api/src/modules/fixed-assets/service.js";
import { BudgetReporting } from "../../server/api/src/modules/budget/reporting.js";
import { SourceBudgetRepository } from "../../server/api/src/modules/budget/source-repository.js";
import { loadActors } from "./actors.js";
import { closePools, pool } from "./guard.js";
import { createRepositories } from "./masters.js";
import { readRunRecord } from "./run-record.js";

/**
 * Asks the assistant questions against a seeded company with the real
 * repositories (no HTTP), printing each answer. Usage:
 *   tsx scripts/assistant-dataset/ask.ts [--run=full] "question" ["question" …]
 */
const label = process.argv.find((argument) => argument.startsWith("--run="))?.slice("--run=".length) ?? "full";
const questions = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));

try {
  const record = await readRunRecord(label);
  const { maker } = await loadActors(record.companyId);
  const repos = createRepositories();
  const config = loadConfig();
  const assets = new FixedAssetsService(pool);
  const sources: AssistantSources = {
    sales: new SourceSalesRepository(pool),
    purchases: repos.procurement,
    inventory: repos.inventory,
    stock: repos.stock,
    banking: new SourceBankingRepository(pool, new BankingIdentifierCrypto(config.bankingDataEncryptionKey, config.bankingDataEncryptionKeyVersion)),
    people: new SourceHrRepository(pool),
    subledger: repos.subledger,
    financeReports: new SubledgerReports(repos.subledger),
    assets,
    assetReports: assets.reports,
    budgetReports: new BudgetReporting(new SourceBudgetRepository(pool)),
  };
  for (const question of questions) {
    const started = performance.now();
    const answer = await answerAssistantQuestion(sources, maker, { company_id: record.companyId, question });
    const ms = Math.round(performance.now() - started);
    console.log(`\nQ: ${question}  (${ms} ms)`);
    if (answer.status !== "answered") {
      console.log(`  [${answer.status}] ${answer.message}${"suggestions" in answer ? ` → ${answer.suggestions.join(" | ")}` : ""}`);
      continue;
    }
    if (answer.summary) console.log(`  ${answer.summary}`);
    for (const entry of answer.evidence.slice(0, 3)) console.log(`  · ${entry.label}: ${entry.detail}`);
    console.log(`  (${answer.evidence.length} evidence rows${answer.has_more ? ", more available" : ""})`);
  }
} finally {
  await closePools();
}
