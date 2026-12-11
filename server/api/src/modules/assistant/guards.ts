import {
  assistantLanguageUnsupportedMessage,
  assistantNotUnderstoodMessage,
  assistantOutOfScopeMessage,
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

/**
 * Urdu or Hindi written in Latin letters ("aaj ka bank balance kya hai"). English
 * business words inside such a question would otherwise let the keyword fallback
 * answer it. Two or more of these common function words decide it; none of them
 * is an English word.
 */
const romanUrduWords = new Set(
  "kya hai hain hoga hogi dikhao dikhaye dikhaiye dikhana batao bataye bataiye batana mujhe mujhko humein hamein mera meri mere hamara hamari kitne kitna kitni aaj kal wala wale wali hua hui huye karo kariye kijiye chahiye nahi nahin aur ka ki ke ko se mein sab sabhi abhi jaldi yeh ye woh kaun kaise kahan kyun kyon tha thi thay liye bhi".split(
    " ",
  ),
);
export function usesRomanUrdu(question: string) {
  const words = question.toLowerCase().match(/[a-z]+/g) ?? [];
  return words.filter((word) => romanUrduWords.has(word)).length >= 2;
}

/**
 * Questions about how to use Nexora or asking for recommendations. The rule-based
 * keyword fallback would answer "How do I set a low stock level?" with the low-stock
 * list, so these go to Gemini first when it is available.
 */
const guidanceQuestion =
  /^(?:how (?:do|can|could|should|would|to) |where (?:do|can|could|would|is|are|should) |why (?:can't|cannot|can not|won't|is|does|do|did|was|am) |what (?:do|should|must) (?:i|we) |what is nexora|what can you |is there a way |what happens (?:if|when) )|\bshould (?:i|we)\b|\b(?:advice|advise|recommend(?:ation)?s?|suggest(?:ion)?s?|tips|strateg(?:y|ies)|improve|reduce|increase|grow|boost|cut (?:costs?|spending)|worried|worry)\b/;
/**
 * How to use Nexora rather than what its figures are: "how do I move stock between warehouses", "where can I
 * see the value of our inventory". Narrower than `asksForGuidance`, which also reads "where is PRD-001 stored".
 */
const howToQuestion =
  /^(?:how (?:do|can|could|should|would) (?:i|we|you)|how to|where (?:can|could|do|should|would) (?:i|we) (?:see|find|view|check|look|go|compare|enter|record|add|create|log|set|change|make|get|run))\b/i;
/**
 * General know-how that names nothing of the company's own (Step 7): "what are good interview questions for a
 * sales manager?". A people word keeps such a question away from Gemini, so it is judged out of scope here.
 */
export function generalKnowledge(question: string) {
  const text = question.trim();
  return (
    /^(?:what (?:are|is) (?:some |the )?(?:good|best|great|common|typical|top)\b|(?:give|suggest) (?:me )?(?:some |a few )?(?:good |best )?(?:tips|ideas|examples)\b)/i.test(
      text,
    ) && !/\b(?:our|my|we|us|company|nexora|[A-Z]{2,4}-\d{2,})\b/i.test(text)
  );
}
export function asksHowTo(question: string) {
  return howToQuestion.test(question.trim());
}
export function asksForGuidance(question: string) {
  return guidanceQuestion.test(question.trim().toLowerCase());
}

export const languageUnsupported: AssistantAnswer = {
  status: "language_unsupported",
  message: assistantLanguageUnsupportedMessage,
};

export const outOfScope: AssistantAnswer = { status: "out_of_scope", message: assistantOutOfScopeMessage };

// ——— Greetings (test report 2026-12-10, issue 11) ———

const greetingWord = String.raw`(?:hi|hello|hey|hiya|hullo|greetings|salaam|salam|assalam[ -]?o?[ -]?alaikum|aoa|good (?:morning|afternoon|evening|day))(?: there| nexora| assistant)?`;
const capability = String.raw`(?:(?:so |and )?(?:what|how) (?:can|could|do) you (?:do|help(?: me)?(?: with)?)(?: for me| here)?|what (?:are|is) you(?:r)? (?:able to do|capabilities|features)|what do you do|who are you|what can i ask(?: you)?|how can you help(?: me)?|help me|help)`;
const greetingPattern = new RegExp(String.raw`^(?:${greetingWord}(?:[,!.]? ${capability})?|${capability})[!.?]*$`, "i");

export const capabilitiesMessage = [
  "Hello! I'm the Nexora assistant. I answer from your company's live Nexora records, so every figure comes from posted entries. I can:",
  "• Give totals and counts: cash and bank balances, sales, purchases, receivables and payables, inventory value, payroll, fixed assets, budgets, fleet fuel and manufacturing orders.",
  "• List what needs attention: overdue customer invoices, supplier bills due for payment, items out of stock or below their reorder level, and purchase orders waiting for approval.",
  "• Rank and compare: the customers who owe the most, top customers by sales, the vehicles that use the most fuel.",
  "• Prepare records for you to check and confirm: customers, suppliers, products, bank payments, journals, purchase orders, fixed assets, budgets, vehicles, manufacturing orders and employees (always as drafts first).",
  "• Explain how to do something in Nexora and open the right page.",
  'Try "What is the cash position today?" or "Which supplier bills are due for payment?".',
].join("\n");

/** "Hello", "Hi, what can you do?", "What can you do?": answered with what the assistant can do, without Gemini. */
export const isGreeting = (question: string) => greetingPattern.test(question.trim().replace(/\s+/g, " "));

/** A greeting read by Gemini gets the same short list of what the assistant can do as one read by the rules. */
export const greeting: AssistantAnswer = { status: "help", message: capabilitiesMessage, links: [] };

/**
 * Suggested questions, by topic, that the rule-based parser answers as written.
 * A unit test parses every one of them, so a suggestion can never lead to
 * another "not understood" reply.
 */
export const suggestionTopics: readonly { topic: RegExp; questions: readonly string[] }[] = [
  {
    topic: /invoice|receivable|overdue|unpaid|owe|collect|debtor/,
    questions: [
      "Which customer invoices are overdue?",
      "Show me all unpaid invoices.",
      "Which customer has the highest total sales?",
    ],
  },
  {
    topic: /sale|order|quotation|quote|customer|revenue/,
    questions: [
      "Which sales orders were created this month?",
      "Which customer has the highest total sales?",
      "Which customer invoices are overdue?",
    ],
  },
  {
    topic: /purchas|supplier|vendor|\bpo\b|procure|requisition|bill/,
    questions: [
      "Which purchase orders are waiting for approval?",
      "List all suppliers.",
      "What is the total inventory value?",
    ],
  },
  {
    topic: /stock|inventor|product|item|warehouse|reorder/,
    questions: [
      "Which items are below their reorder level?",
      "What is the total inventory value?",
      "List all warehouses.",
    ],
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
