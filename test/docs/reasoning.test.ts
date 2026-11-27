import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/llm/config.js";

const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup(env: NodeJS.ProcessEnv = {}) {
  // A fresh module, because a rejection is remembered for the whole process.
  vi.resetModules();
  const { callChat } = await import("../../src/llm/provider.js");
  const bodies: Array<Record<string, unknown>> = [];
  const replies: Array<() => Response> = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return (replies.shift() ?? ok)();
  });
  const config = loadConfig({ GROQ_API_KEY: "gsk_x", ...env });
  const chat = (tier: "small" | "deep") =>
    callChat(
      { model: config.models[tier], messages: [], maxTokens: 1, temperature: 0, json: true },
      config
    );
  return { bodies, replies, chat };
}

describe("reasoning_effort", () => {
  it("defaults to low for small and medium for deep, and reads the environment", async () => {
    const defaults = await setup();
    await defaults.chat("small");
    await defaults.chat("deep");
    expect(defaults.bodies.map((b) => b.reasoning_effort)).toEqual(["low", "medium"]);

    const custom = await setup({ GK_REASONING_SMALL: "medium", GK_REASONING_DEEP: "high" });
    await custom.chat("small");
    await custom.chat("deep");
    expect(custom.bodies.map((b) => b.reasoning_effort)).toEqual(["medium", "high"]);
  });

  it("retries once without it after a 400 that mentions it, and remembers", async () => {
    const { bodies, replies, chat } = await setup();
    replies.push(() => new Response("unknown field reasoning_effort", { status: 400 }));

    await chat("deep");
    await chat("small");

    expect(bodies.map((b) => "reasoning_effort" in b)).toEqual([true, false, false]);
  });

  it("does not retry other 400 errors", async () => {
    const { bodies, replies, chat } = await setup();
    replies.push(() => new Response("bad request", { status: 400 }));

    await expect(chat("deep")).rejects.toThrow("400");
    expect(bodies).toHaveLength(1);
  });
});
