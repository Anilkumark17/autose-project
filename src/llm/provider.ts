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
  headers: RateLimitHeaders;
}

export interface RateLimitHeaders {
  remainingTokens?: string;
  remainingRequests?: string;
  resetTokens?: string;
}

/** Attached to errors thrown after fetch was attempted. */
export interface ProviderErrorDetails {
  usage: CallChatResult["usage"];
  /** Absent when no response arrived. */
  headers?: RateLimitHeaders;
}

export type ProviderError = (RetryableError | FatalError) & { provider?: ProviderErrorDetails };

function readUsage(body: string): CallChatResult["usage"] {
  try {
    const usage = JSON.parse(body)?.usage;
    return { prompt: usage?.prompt_tokens ?? 0, completion: usage?.completion_tokens ?? 0 };
  } catch {
    return { prompt: 0, completion: 0 };
  }
}

function readRateLimit(headers: Headers): RateLimitHeaders {
  return {
    remainingTokens: headers.get("x-ratelimit-remaining-tokens") ?? undefined,
    remainingRequests: headers.get("x-ratelimit-remaining-requests") ?? undefined,
    resetTokens: headers.get("x-ratelimit-reset-tokens") ?? undefined,
  };
}

function withDetails(error: ProviderError, provider: ProviderErrorDetails): ProviderError {
  error.provider = provider;
  return error;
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

/** Set once the provider rejects the parameter; it is then left out for the whole process. */
let reasoningRejected = false;

/** callChat receives a model, not a tier. If both tiers share a model, the small effort applies. */
function reasoningEffort(model: string, config: LlmConfig): string | undefined {
  if (reasoningRejected) {
    return undefined;
  }
  if (model === config.models.small) {
    return config.reasoning.small;
  }
  return model === config.models.deep ? config.reasoning.deep : undefined;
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

  const effort = reasoningEffort(input.model, config);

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
        reasoning_effort: effort,
      }),
      signal,
    });
    body = await response.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw withDetails(new RetryableError(redact(`LLM request failed: ${reason}`, apiKey)), {
      usage: { prompt: 0, completion: 0 },
    });
  }

  const { status } = response;
  if (status === 400 && effort !== undefined && body.includes("reasoning_effort")) {
    reasoningRejected = true;
    return callChat(input, config);
  }
  const details = { usage: readUsage(body), headers: readRateLimit(response.headers) };
  if (status === 429) {
    throw withDetails(
      new RetryableError("LLM rate limited (429)", retryAfterMs(response.headers)),
      details
    );
  }
  if (status >= 500 || status === 408) {
    throw withDetails(new RetryableError(`LLM server error (${status})`), details);
  }
  if (!response.ok) {
    // Redact before truncating so a key cut in half cannot slip through.
    const excerpt = redact(body, apiKey).slice(0, 300);
    throw withDetails(new FatalError(`LLM request rejected (${status}): ${excerpt}`), details);
  }

  let data: { choices?: Array<{ message?: { content?: string | null } }> };
  try {
    data = JSON.parse(body);
  } catch {
    throw withDetails(new RetryableError("LLM returned a non-JSON response body"), details);
  }

  return {
    text: data?.choices?.[0]?.message?.content ?? "",
    usage: details.usage,
    headers: details.headers,
  };
}
