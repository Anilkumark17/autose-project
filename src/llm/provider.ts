import { FatalError, RetryableError } from "../queue/types.js";
import { DISABLED_MESSAGE, loadConfig, redact, type LlmConfig } from "./config.js";

const REQUEST_TIMEOUT_MS = 60_000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CallChatInput {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  json: true;
  signal?: AbortSignal;
}

export interface CallChatResult {
  text: string;
  usage: { prompt: number; completion: number };
  headers: { remainingTokens?: string; resetTokens?: string };
}

const UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };

/** Parses durations such as "7.66s", "2m59.56s" or "120ms". */
export function parseDurationMs(value: string): number | undefined {
  const text = value.trim();
  if (!/^(\d+(\.\d+)?(ms|h|m|s))+$/.test(text)) {
    return undefined;
  }
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    total += Number(amount) * UNIT_MS[unit];
  }
  return Math.round(total);
}

function retryAfterMs(headers: Headers): number | undefined {
  const retryAfter = headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
  }
  const reset = headers.get("x-ratelimit-reset-tokens");
  return reset ? parseDurationMs(reset) : undefined;
}

export async function callChat(
  input: CallChatInput,
  config: LlmConfig = loadConfig()
): Promise<CallChatResult> {
  const { apiKey } = config;
  if (!apiKey) {
    throw new FatalError(DISABLED_MESSAGE);
  }

  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;

  let response: Response;
  let body: string;
  try {
    response = await fetch(`${config.url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        max_tokens: input.maxTokens,
        temperature: input.temperature,
        response_format: { type: "json_object" },
      }),
      signal,
    });
    body = await response.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new RetryableError(redact(`LLM request failed: ${reason}`, apiKey));
  }

  const { status } = response;
  if (status === 429) {
    throw new RetryableError("LLM rate limited (429)", retryAfterMs(response.headers));
  }
  if (status >= 500 || status === 408) {
    throw new RetryableError(`LLM server error (${status})`);
  }
  if (!response.ok) {
    // Redact before truncating so a key cut in half cannot slip through.
    throw new FatalError(`LLM request rejected (${status}): ${redact(body, apiKey).slice(0, 300)}`);
  }

  let data: {
    choices?: Array<{ message?: { content?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    data = JSON.parse(body);
  } catch {
    throw new RetryableError("LLM returned a non-JSON response body");
  }

  return {
    text: data?.choices?.[0]?.message?.content ?? "",
    usage: {
      prompt: data?.usage?.prompt_tokens ?? 0,
      completion: data?.usage?.completion_tokens ?? 0,
    },
    headers: {
      remainingTokens: response.headers.get("x-ratelimit-remaining-tokens") ?? undefined,
      resetTokens: response.headers.get("x-ratelimit-reset-tokens") ?? undefined,
    },
  };
}
