import { answerAssistantQuestion } from "../../server/api/src/modules/assistant/service.js";
import { loadActors } from "./actors.js";
import { assistantSources } from "./assistant-sources.js";
import { closePools } from "./guard.js";
import { readRunRecord } from "./run-record.js";

/**
 * Asks the assistant questions against a seeded company with the real
 * repositories (no HTTP), printing each answer. Usage:
 *   tsx scripts/assistant-dataset/ask.ts [--run=full] [--ai] "question" ["question" …]
 * With --ai, questions the rule-based grammar does not cover go to Gemini.
 */
const label = process.argv.find((argument) => argument.startsWith("--run="))?.slice("--run=".length) ?? "full";
const questions = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));

try {
  const record = await readRunRecord(label);
  const { maker } = await loadActors(record.companyId);
  const sources = assistantSources({ ai: process.argv.includes("--ai") });
  for (const question of questions) {
    const started = performance.now();
    const answer = await answerAssistantQuestion(sources, maker, { company_id: record.companyId, question });
    const ms = Math.round(performance.now() - started);
    console.log(`\nQ: ${question}  (${ms} ms)`);
    if (answer.status !== "answered") {
      console.log(
        `  [${answer.status}] ${answer.message}${"suggestions" in answer ? ` → ${answer.suggestions.join(" | ")}` : ""}`,
      );
      continue;
    }
    if (answer.summary) console.log(`  ${answer.summary}`);
    for (const entry of answer.evidence.slice(0, 3)) console.log(`  · ${entry.label}: ${entry.detail}`);
    console.log(`  (${answer.evidence.length} evidence rows${answer.has_more ? ", more available" : ""})`);
  }
} finally {
  await closePools();
}
