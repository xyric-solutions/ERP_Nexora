import { expect } from "vitest";
import type { AssistantEvidence } from "@nexora/contracts";
import { answerAssistantQuestion, type AssistantSources } from "../../server/api/src/modules/assistant/service.js";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";

export async function expectAssistantEvidence(
  sources: AssistantSources,
  actor: BankingActorContext,
  company: string,
  question: string,
  source: AssistantEvidence["source"],
  id: string,
  detail: string,
  load?: (recordId: string) => Promise<{ id: string }>,
) {
  const result = await answerAssistantQuestion(sources, actor, { company_id: company, question });
  expect(result, question).toMatchObject({
    status: "answered",
    evidence: [{ source, record_id: id, detail }],
  });
  if (result.status === "answered" && load) {
    expect(await load(result.evidence[0]!.record_id)).toMatchObject({ id });
  }
}
