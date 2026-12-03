/**
 * A minimal Gemini `generateContent` client for structured JSON output.
 *
 * - The API key stays on the server and is sent only in the `x-goog-api-key` header.
 * - Redirects are refused, calls time out (7 s by default), one candidate is
 *   requested and only a `STOP` finish is accepted.
 * - Failures are counted by a circuit breaker: after `failureThreshold`
 *   consecutive failures calls are refused for `openMs`, then one trial call is
 *   allowed. While open, the assistant answers with its rule-based path only.
 * - Logs carry the outcome, status and timing, never prompts, replies or the key.
 * - Personal data (emails, phones, national IDs, tax and bank numbers) is redacted
 *   from everything sent (see redact.ts).
 */
import { redactPersonalData } from "./redact.js";
export type GeminiFailure = "timeout" | "http" | "blocked" | "invalid" | "unavailable" | "circuit_open";

export class GeminiError extends Error {
  constructor(
    readonly failure: GeminiFailure,
    readonly status?: number,
  ) {
    super(`Gemini request failed: ${failure}${status ? ` (${status})` : ""}`);
  }
}

export interface GeminiLogEvent {
  outcome: "ok" | GeminiFailure;
  status?: number;
  latencyMs: number;
  model: string;
}

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  failureThreshold?: number;
  openMs?: number;
  fetch?: typeof fetch;
  log?: (event: GeminiLogEvent) => void;
  now?: () => number;
}

export interface GeminiJsonRequest<T> {
  /** System instruction: the assistant's rules. */
  system: string;
  /** The user turn. Untrusted text inside it must already be fenced by the caller. */
  user: string;
  /** JSON Schema for the reply (Gemini structured output). */
  schema: Record<string, unknown>;
  /** Validates the parsed reply; throwing marks the reply invalid. */
  parse: (value: unknown) => T;
  maxOutputTokens?: number;
  temperature?: number;
}

const endpoint = "https://generativelanguage.googleapis.com/v1beta/models";

export class GeminiClient {
  private failures = 0;
  private openUntil = 0;
  private readonly timeoutMs: number;
  private readonly failureThreshold: number;
  private readonly openMs: number;
  private readonly request: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: GeminiClientOptions) {
    if (!/^[a-z0-9][a-z0-9.-]{0,127}$/.test(options.model)) throw new Error("Invalid Gemini model ID");
    this.timeoutMs = options.timeoutMs ?? 7_000;
    this.failureThreshold = options.failureThreshold ?? 5;
    this.openMs = options.openMs ?? 30_000;
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  get model() {
    return this.options.model;
  }

  /** Whether a call would be attempted now (the circuit is closed or ready for a trial). */
  get available() {
    return this.now() >= this.openUntil;
  }

  async generateJson<T>(input: GeminiJsonRequest<T>): Promise<T> {
    const started = this.now();
    if (!this.available) {
      this.log("circuit_open", started);
      throw new GeminiError("circuit_open");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.request(`${endpoint}/${this.options.model}:generateContent`, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: { "content-type": "application/json", "x-goog-api-key": this.options.apiKey },
          body: JSON.stringify({
            // Personal data never leaves Nexora: both parts are redacted here, the only way out.
            systemInstruction: { parts: [{ text: redactPersonalData(input.system) }] },
            contents: [{ role: "user", parts: [{ text: redactPersonalData(input.user) }] }],
            generationConfig: {
              candidateCount: 1,
              temperature: input.temperature ?? 0,
              maxOutputTokens: input.maxOutputTokens ?? 1024,
              responseMimeType: "application/json",
              responseJsonSchema: input.schema,
            },
          }),
        });
      } catch {
        throw new GeminiError(controller.signal.aborted ? "timeout" : "unavailable");
      }
      if (!response.ok) throw new GeminiError("http", response.status);
      let body: {
        candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
        promptFeedback?: { blockReason?: string };
      };
      try {
        body = (await response.json()) as typeof body;
      } catch {
        throw new GeminiError(controller.signal.aborted ? "timeout" : "invalid", response.status);
      }
      const candidate = body.candidates?.[0];
      if (body.promptFeedback?.blockReason || (candidate && candidate.finishReason !== "STOP"))
        throw new GeminiError(candidate?.finishReason === "MAX_TOKENS" ? "invalid" : "blocked", response.status);
      const text = candidate?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
      let parsed: T;
      try {
        parsed = input.parse(JSON.parse(text));
      } catch {
        throw new GeminiError("invalid", response.status);
      }
      this.failures = 0;
      this.log("ok", started, response.status);
      return parsed;
    } catch (error) {
      const failure = error instanceof GeminiError ? error : new GeminiError("unavailable");
      // A refused or unreadable reply is the model's answer, not an outage: only
      // transport and server failures open the circuit.
      if (
        failure.failure !== "invalid" &&
        failure.failure !== "blocked" &&
        !(failure.status && failure.status < 500 && failure.status !== 429)
      ) {
        this.failures++;
        if (this.failures >= this.failureThreshold) {
          this.openUntil = this.now() + this.openMs;
          this.failures = 0;
        }
      }
      this.log(failure.failure, started, failure.status);
      throw failure;
    } finally {
      clearTimeout(timer);
    }
  }

  private log(outcome: GeminiLogEvent["outcome"], started: number, status?: number) {
    this.options.log?.({
      outcome,
      ...(status ? { status } : {}),
      latencyMs: this.now() - started,
      model: this.options.model,
    });
  }
}
