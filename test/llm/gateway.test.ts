import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LlmCallLog } from "../../src/contracts/types.js";
import { LlmCache } from "../../src/llm/cache.js";
import { LlmGateway, type AskInput } from "../../src/llm/gateway.js";
import { callChat, parseDurationMs } from "../../src/llm/provider.js";
import { JobQueue } from "../../src/queue/queue.js";
import { FatalError, RetryableError, type Handler } from "../../src/queue/types.js";

const KEY = "gsk_test_secret_1234567890";
const Schema = z.object({ answer: z.number() });

const fetchMock = vi.fn<typeof fetch>();
let now = 0;
const clock = () => now;
const roots: string[] = [];
const queues: JobQueue[] = [];

function reply(content: string, status = 200, headers: Record<string, string> = {}): Response {
  const body =
    status === 200
      ? JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        })
      : content;
  return new Response(body, { status, headers });
}

async function setup(options: { maxInFlight?: number; start?: boolean } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "gk-llm-"));
  roots.push(root);
  const handlers: Record<string, Handler> = {};
  const tier = { tpm: 1_000_000, rpm: 1000, maxInFlight: options.maxInFlight ?? 4 };
  const queue = new JobQueue({ root, handlers, limits: { small: tier, deep: tier }, clock });
  queues.push(queue);
  const gateway = new LlmGateway({ root, queue, clock });
  handlers.llm = gateway.handler;
  if (options.start ?? true) {
    await queue.start();
  }
  return { root, queue, gateway };
}

function input(overrides: Partial<AskInput<{ answer: number }>> = {}) {
  return {
    tier: "small" as const,
    priority: "ask" as const,
    schema: Schema,
    schemaName: "answer",
    system: "SECRET-SYSTEM-PROMPT",
    user: "SECRET-USER-PROMPT",
    ...overrides,
  };
}

function readLog(root: string): Promise<string> {
  return fs.readFile(path.join(root, ".gatekeeper", "llm-calls.jsonl"), "utf8");
}

function chat() {
  return callChat({ model: "m", messages: [], maxTokens: 10, temperature: 0, json: true });
}

beforeEach(() => {
  now = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GROQ_API_KEY", KEY);
  vi.stubEnv("GK_LLM_URL", "http://llm.test/v1");
});

afterEach(async () => {
  for (const queue of queues) {
    await queue.stop();
  }
  queues.length = 0;
  await Promise.all(
    roots.map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  );
  roots.length = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("LlmGateway", () => {
  it("returns the value, logs usage and writes the cache", async () => {
    const { root, gateway } = await setup();
    fetchMock.mockImplementation(async () => {
      now += 250;
      return reply('```json\n{"answer": 42}\n```');
    });

    const result = await gateway.ask(input());

    expect(result.value).toEqual({ answer: 42 });
    expect(result.cached).toBe(false);
    expect(result.log).toMatchObject({ promptTokens: 11, completionTokens: 7, ms: 250 });
    const cached = await new LlmCache(root).get(result.log.inputHash);
    expect(cached).toEqual({ value: { answer: 42 } });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://llm.test/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].content).toMatch(/^Respond with a single JSON object only\./);
  });

  it("serves a second identical call from the cache without a job", async () => {
    const { queue, gateway } = await setup();
    fetchMock.mockImplementation(async () => reply('{"answer": 1}'));
    await gateway.ask(input());
    const enqueue = vi.spyOn(queue, "enqueue");

    const second = await gateway.ask(input());

    expect(second.cached).toBe(true);
    expect(second.log.cached).toBe(true);
    expect(second.value).toEqual({ answer: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("shares one job between concurrent identical calls", async () => {
    const { gateway } = await setup();
    fetchMock.mockImplementation(async () => reply('{"answer": 5}'));

    const [a, b] = await Promise.all([gateway.ask(input()), gateway.ask(input())]);

    expect(a.value).toEqual({ answer: 5 });
    expect(b.value).toEqual({ answer: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("repairs invalid output once and counts tokens from both calls", async () => {
    const { gateway } = await setup();
    fetchMock
      .mockResolvedValueOnce(reply("not json"))
      .mockResolvedValueOnce(reply('{"answer": 3}'));

    const result = await gateway.ask(input());

    expect(result.value).toEqual({ answer: 3 });
    expect(result.log).toMatchObject({ promptTokens: 22, completionTokens: 14 });
    const repair = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(repair.messages.at(-2)).toEqual({ role: "assistant", content: "not json" });
    expect(repair.messages.at(-1).content).toContain("corrected JSON");
  });

  it("fails with 'schema' when the repair is also invalid", async () => {
    const { gateway } = await setup();
    fetchMock.mockImplementation(async () => reply('{"answer": "no"}'));

    const error = await gateway.ask(input()).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FatalError);
    expect((error as Error).message).toBe("schema");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const repair = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(repair.messages.at(-1).content).toContain("Zod issues");
  });

  it("lets the queue retry a 500", async () => {
    const { gateway } = await setup();
    vi.spyOn(Math, "random").mockReturnValue(0); // zero backoff
    fetchMock
      .mockResolvedValueOnce(reply("boom", 500))
      .mockResolvedValueOnce(reply('{"answer": 9}'));

    const result = await gateway.ask(input());

    expect(result.value).toEqual({ answer: 9 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  const logLines = async (root: string) =>
    (await readLog(root))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  it("logs a 429 then a success as retry and ok", async () => {
    const { root, gateway } = await setup();
    fetchMock
      .mockResolvedValueOnce(reply("slow down", 429, { "retry-after": "0" }))
      .mockResolvedValueOnce(reply('{"answer": 4}'));

    await gateway.ask(input());

    const lines = await logLines(root);
    expect(lines.map((line) => line.outcome)).toEqual(["retry", "ok"]);
    expect(lines[0]).toMatchObject({ promptTokens: 0, completionTokens: 0 });
    expect(lines[1]).toMatchObject({ promptTokens: 11, completionTokens: 7 });
    for (const line of lines) {
      LlmCallLog.parse(line);
    }
  });

  it("logs schema and fatal attempts, with usage when present", async () => {
    const { root, gateway } = await setup();
    fetchMock.mockImplementation(async () => reply("nope"));
    await expect(gateway.ask(input())).rejects.toThrow("schema");
    fetchMock.mockImplementation(async () =>
      reply(JSON.stringify({ usage: { prompt_tokens: 5 } }), 400)
    );
    await expect(gateway.ask(input({ user: "other" }))).rejects.toThrow("400");

    const lines = await logLines(root);
    expect(lines.map((line) => line.outcome)).toEqual(["schema", "schema", "fatal"]);
    expect(lines[2]).toMatchObject({ promptTokens: 5, completionTokens: 0 });
  });

  it("syncs the tier buckets after a 429 and after a success", async () => {
    const { queue, gateway } = await setup();
    const sync = vi.spyOn(queue, "syncTier");
    const headers = {
      "x-ratelimit-remaining-tokens": "900000",
      "x-ratelimit-remaining-requests": "40",
      "x-ratelimit-reset-tokens": "0ms",
    };
    fetchMock
      .mockResolvedValueOnce(reply("slow down", 429, { ...headers, "retry-after": "0" }))
      .mockResolvedValueOnce(reply('{"answer": 4}', 200, headers));

    await gateway.ask(input());

    const expected = { remainingTokens: 900_000, remainingRequests: 40, resetMs: 0 };
    expect(sync.mock.calls).toEqual([
      ["small", expected],
      ["small", expected],
    ]);
  });

  it("drops an llm job left in the journal by an earlier process", async () => {
    const first = await setup({ start: false });
    void first.gateway.ask(input());
    await vi.waitFor(async () =>
      expect(await fs.readFile(first.queue.journalPath, "utf8")).toContain('"llm"')
    );
    const handlers: Record<string, Handler> = {};
    const tier = { tpm: 1000, rpm: 10, maxInFlight: 1 };
    const queue = new JobQueue({ root: first.root, handlers, limits: { small: tier, deep: tier } });
    queues.push(queue);
    handlers.llm = new LlmGateway({ root: first.root, queue }).handler;
    await queue.start();

    expect(queue.listDeadAndFailed()).toMatchObject([{ error: "orphaned after restart" }]);
    expect(queue.stats().tiers.small.breaker).toBe("closed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails on 401 without leaking the key", async () => {
    const { queue, gateway } = await setup();
    fetchMock.mockImplementation(async () => reply(`bad key ${KEY}`, 401));

    const error = await gateway.ask(input()).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FatalError);
    expect((error as Error).message).toContain("401");
    expect((error as Error).message).not.toContain(KEY);
    const journal = await fs.readFile(queue.journalPath, "utf8");
    expect(journal).not.toContain(KEY);
  });

  it("is disabled without a key and never calls fetch", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const { gateway } = await setup();

    await expect(gateway.ask(input())).rejects.toThrow("LLM disabled: GROQ_API_KEY missing");
    await expect(chat()).rejects.toBeInstanceOf(FatalError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes schema-valid log lines and keeps prompts and key off disk", async () => {
    const { root, queue, gateway } = await setup();
    fetchMock.mockImplementation(async () => reply('{"answer": 1}'));
    await gateway.ask(input());
    await gateway.ask(input());

    const text = await readLog(root);
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      LlmCallLog.parse(JSON.parse(line));
    }
    const journal = await fs.readFile(queue.journalPath, "utf8");
    for (const secret of ["SECRET-SYSTEM-PROMPT", "SECRET-USER-PROMPT", KEY]) {
      expect(text).not.toContain(secret);
      expect(journal).not.toContain(secret);
    }
  });

  it("finishes an ask call before 20 earlier bootstrap calls", async () => {
    const { queue, gateway } = await setup({ maxInFlight: 1, start: false });
    fetchMock.mockImplementation(async () => reply('{"answer": 1}'));
    const finished: string[] = [];
    const run = (priority: "ask" | "bootstrap", user: string) =>
      gateway.ask(input({ priority, user })).then(() => finished.push(priority));

    const bootstrap = Array.from({ length: 20 }, (_, i) => run("bootstrap", `b-${i}`));
    await vi.waitFor(() => expect(queue.stats().totalQueued).toBe(20));
    const ask = run("ask", "urgent");
    await vi.waitFor(() => expect(queue.stats().totalQueued).toBe(21));
    await queue.start();
    await Promise.all([...bootstrap, ask]);

    expect(finished).toHaveLength(21);
    expect(finished[0]).toBe("ask");
  }, 20_000);
});

describe("callChat", () => {
  it("maps 429 retry-after to retryAfterMs", async () => {
    fetchMock.mockResolvedValue(reply("slow down", 429, { "retry-after": "2" }));

    const error = await chat().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as RetryableError).retryAfterMs).toBe(2000);
  });

  it("falls back to x-ratelimit-reset-tokens", async () => {
    fetchMock.mockResolvedValue(reply("slow down", 429, { "x-ratelimit-reset-tokens": "1m3.5s" }));

    await expect(chat()).rejects.toMatchObject({ name: "RetryableError", retryAfterMs: 63_500 });
  });

  it("parses duration forms", () => {
    expect(parseDurationMs("7.66s")).toBe(7660);
    expect(parseDurationMs("2m59.56s")).toBe(179_560);
    expect(parseDurationMs("120ms")).toBe(120);
    expect(parseDurationMs("soon")).toBeUndefined();
  });

  it("returns rate limit headers", async () => {
    fetchMock.mockResolvedValue(
      reply("{}", 200, { "x-ratelimit-remaining-tokens": "900", "x-ratelimit-reset-tokens": "1s" })
    );

    await expect(chat()).resolves.toMatchObject({
      usage: { prompt: 11, completion: 7 },
      headers: { remainingTokens: "900", resetTokens: "1s" },
    });
  });

  it("treats network errors as retryable and 400/403/404 as fatal", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(chat()).rejects.toBeInstanceOf(RetryableError);
    for (const status of [400, 403, 404]) {
      fetchMock.mockResolvedValueOnce(reply("x".repeat(500), status));
      const error = (await chat().catch((err: unknown) => err)) as Error;
      expect(error).toBeInstanceOf(FatalError);
      expect(error.message).toContain(`(${status})`);
      expect(error.message.length).toBeLessThan(350);
    }
  });
});
