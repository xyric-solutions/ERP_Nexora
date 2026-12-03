import type { AssistantAi } from "../records.js";
import { GeminiClient, type GeminiLogEvent } from "./client.js";
import { answerAdvice } from "./advice.js";
import { answerHelp } from "./help.js";
import { extractActionRequest } from "../actions/requests.js";
import { understand } from "./understand.js";

export { GeminiClient, GeminiError } from "./client.js";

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
    help: (input) => answerHelp(client, input),
    advise: (input) => answerAdvice(client, input),
    extract: (definition, question) => extractActionRequest(client, definition, question),
  };
}
