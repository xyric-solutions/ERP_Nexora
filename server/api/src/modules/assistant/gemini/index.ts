import type { AssistantAi } from "../records.js";
import { GeminiClient, type GeminiLogEvent } from "./client.js";
import { answerAdvice } from "./advice.js";
import { answerHelp } from "./help.js";
import { extractActionRequest } from "../actions/requests.js";
import { understand } from "./understand.js";

export { GeminiClient, GeminiError } from "./client.js";

type Help = AssistantAi["help"];
const helpTtlMs = 60 * 60 * 1000;
const helpCacheSize = 300;
/**
 * Test report 2026-12-10 (issue 13): help answers are built only from Nexora's own guides (never from a
 * company's records or the user), so the same question gets the same answer for an hour without
 * another model call. Only answered help is kept; a failure or "no guidance" is asked again.
 */
export function cachedHelp(help: Help): Help {
  const cache = new Map<string, { at: number; answer: Awaited<ReturnType<Help>> }>();
  return async (input) => {
    const key = `${input.query ?? ""}|${input.question
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[.?!]+$/, "")}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < helpTtlMs) return hit.answer;
    const answer = await help(input);
    if (answer?.status === "help" && answer.links.length) {
      if (cache.size >= helpCacheSize) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), answer });
    }
    return answer;
  };
}

/**
 * The assistant's Gemini layer. Without an API key it is not created and the
 * assistant answers with its rule-based path only.
 */
export function createGeminiAssistant(options: {
  apiKey: string | null;
  model: string;
  log?: (event: GeminiLogEvent) => void;
  fetch?: typeof fetch;
}): (AssistantAi & { client: GeminiClient }) | undefined {
  if (!options.apiKey) return undefined;
  const client = new GeminiClient({
    apiKey: options.apiKey,
    model: options.model,
    ...(options.log ? { log: options.log } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    client,
    understand: (input) => understand(client, input),
    help: cachedHelp((input) => answerHelp(client, input)),
    advise: (input) => answerAdvice(client, input),
    extract: (definition, question) => extractActionRequest(client, definition, question),
  };
}
