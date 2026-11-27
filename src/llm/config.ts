import type { LlmTier } from "../contracts/types.js";
import type { z } from "zod";

export const DISABLED_MESSAGE = "LLM disabled: GROQ_API_KEY missing";

export interface LlmConfig {
  url: string;
  models: Record<z.infer<typeof LlmTier>, string>;
  /** reasoning_effort sent for each tier. */
  reasoning: Record<z.infer<typeof LlmTier>, string>;
  /** Undefined means the LLM is disabled. Never log or return this value. */
  apiKey?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const read = (name: string): string | undefined => env[name]?.trim() || undefined;
  return {
    url: (read("GK_LLM_URL") ?? "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
    models: {
      small: read("GK_LLM_MODEL_SMALL") ?? "openai/gpt-oss-20b",
      deep: read("GK_LLM_MODEL_DEEP") ?? "openai/gpt-oss-120b",
    },
    reasoning: {
      small: read("GK_REASONING_SMALL") ?? "low",
      deep: read("GK_REASONING_DEEP") ?? "medium",
    },
    apiKey: read("GROQ_API_KEY"),
  };
}

export function redact(text: string, apiKey?: string): string {
  const withoutKey = apiKey ? text.split(apiKey).join("[REDACTED]") : text;
  return withoutKey
    .replace(/gsk_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]");
}
