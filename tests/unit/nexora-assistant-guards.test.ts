import { describe, expect, it } from "vitest";
import { assistantAnswerSchema, assistantSuggestionLimit } from "@nexora/contracts";
import {
  generalSuggestions,
  notUnderstood,
  suggestionTopics,
  suggestionsFor,
  usesNonLatinScript,
} from "../../server/api/src/modules/assistant/guards.js";
import { parseAssistantQuestion } from "../../server/api/src/modules/assistant/question.js";

describe("Nexora assistant guards", () => {
  it("rejects non-Latin scripts and keeps Latin-script text, including accented names", () => {
    for (const question of ["میرا انوائس کہاں ہے؟", "ما هو رصيد البنك؟", "मेरा बिल कहाँ है?", "我的发票在哪里"])
      expect(usesNonLatinScript(question), question).toBe(true);
    for (const question of [
      "Show SO-032",
      "What is the email of Müller & Söhne GmbH?",
      "Café Lumière — invoice 12",
      "Mera invoice kahan hai?",
    ])
      expect(usesNonLatinScript(question), question).toBe(false);
  });

  it("only suggests questions the rule-based parser answers", () => {
    const every = new Set([...generalSuggestions, ...suggestionTopics.flatMap(({ questions }) => questions)]);
    for (const question of every) expect(parseAssistantQuestion(question, []), question).not.toBeNull();
  });

  it("suggests questions related to what was asked, within the contract limit", () => {
    expect(suggestionsFor("how much do customers owe us?")[0]).toBe("Which customer invoices are overdue?");
    expect(suggestionsFor("stock situation please")).toContain("Which items are below their reorder level?");
    expect(suggestionsFor("tell me a joke")).toEqual([...generalSuggestions].slice(0, assistantSuggestionLimit));
    for (const question of ["invoice bank stock employee budget asset supplier order", "hello"])
      expect(suggestionsFor(question).length).toBeLessThanOrEqual(assistantSuggestionLimit);
    expect(assistantAnswerSchema.parse(notUnderstood("Where do things stand?"))).toMatchObject({
      status: "not_understood",
    });
  });
});
