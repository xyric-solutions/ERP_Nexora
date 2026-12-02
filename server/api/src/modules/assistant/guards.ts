import {
  assistantLanguageUnsupportedMessage,
  assistantNotUnderstoodMessage,
  assistantSuggestionLimit,
  type AssistantAnswer,
} from "@nexora/contracts";

/**
 * Rule-based guards that run before question parsing. Script detection is
 * certain, so non-Latin text (Arabic, Urdu, Devanagari, Chinese…) is rejected
 * immediately. Latin-script languages such as Roman Urdu need the model and
 * are classified in a later phase.
 */
const letter = /\p{L}/u;
const latin = /\p{Script=Latin}/u;

export function usesNonLatinScript(question: string) {
  for (const character of question) if (letter.test(character) && !latin.test(character)) return true;
  return false;
}

export const languageUnsupported: AssistantAnswer = {
  status: "language_unsupported",
  message: assistantLanguageUnsupportedMessage,
};

/**
 * Suggested questions, by topic, that the rule-based parser answers as written.
 * A unit test parses every one of them, so a suggestion can never lead to
 * another "not understood" reply.
 */
export const suggestionTopics: readonly { topic: RegExp; questions: readonly string[] }[] = [
  {
    topic: /invoice|receivable|overdue|unpaid|owe|collect|debtor/,
    questions: ["Which customer invoices are overdue?", "Show me all unpaid invoices.", "Which customer has the highest total sales?"],
  },
  {
    topic: /sale|order|quotation|quote|customer|revenue/,
    questions: ["Which sales orders were created this month?", "Which customer has the highest total sales?", "Which customer invoices are overdue?"],
  },
  {
    topic: /purchas|supplier|vendor|\bpo\b|procure|requisition|bill/,
    questions: ["Which purchase orders are waiting for approval?", "List all suppliers.", "What is the total inventory value?"],
  },
  {
    topic: /stock|inventor|product|item|warehouse|reorder/,
    questions: ["Which items are below their reorder level?", "What is the total inventory value?", "List all warehouses."],
  },
  {
    topic: /bank|cash|balance|liquid|fund/,
    questions: ["What is the current balance of each bank account?", "What is the company's financial position?"],
  },
  {
    topic: /employee|staff|people|headcount|department|hr\b|hire/,
    questions: ["How many employees are registered?", "List all employees."],
  },
  {
    topic: /asset|depreciat|equipment|vehicle/,
    questions: ["What is the total value of our fixed assets?", "List all fleet vehicles."],
  },
  {
    topic: /budget|spend|overspen|allocation/,
    questions: ["Which budgets have exceeded their approved allocations?"],
  },
];

export const generalSuggestions = [
  "Which customer invoices are overdue?",
  "What is the current balance of each bank account?",
  "Which items are below their reorder level?",
  "Which purchase orders are waiting for approval?",
] as const;

/** Picks suggestions related to what the user mentioned, falling back to general examples. */
export function suggestionsFor(question: string): string[] {
  const text = question.toLowerCase();
  const related = suggestionTopics.filter(({ topic }) => topic.test(text)).flatMap(({ questions }) => questions);
  const unique = [...new Set([...related, ...generalSuggestions])];
  return unique.slice(0, assistantSuggestionLimit);
}

export function notUnderstood(question: string): AssistantAnswer {
  return { status: "not_understood", message: assistantNotUnderstoodMessage, suggestions: suggestionsFor(question) };
}
