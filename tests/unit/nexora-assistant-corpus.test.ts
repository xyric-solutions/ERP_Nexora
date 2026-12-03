import { describe, expect, it } from "vitest";
import { parseAssistantQuestion } from "../../server/api/src/modules/assistant/question.js";
import { phrasingCorpus } from "../fixtures/assistant/phrasing-corpus.js";

describe("Nexora assistant phrasing corpus", () => {
  it("has at least 300 realistic phrasings", () => {
    expect(phrasingCorpus.length).toBeGreaterThanOrEqual(300);
  });

  it.each(phrasingCorpus.map((entry) => [entry[0], entry] as const))("%s", (_question, [question, expected, prior]) => {
    const intent = parseAssistantQuestion(question, prior ?? []);
    if (expected === null) expect(intent).toBeNull();
    else expect(intent).toMatchObject(expected);
  });
});
