import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCandidates, limitCandidates } from "../../src/bootstrap/candidates.js";
import { makeCards } from "../../src/bootstrap/cards.js";
import { runPlan } from "../../src/bootstrap/run.js";
import { cardsPath, subsystemsPath, type Gateway } from "../../src/bootstrap/store.js";
import { mergeSchema, minimalGlobs } from "../../src/bootstrap/subsystems.js";
import { FileCard, Subsystem, type FileFact } from "../../src/contracts/types.js";
import { buildFacts } from "../../src/facts/build-facts.js";
import { collectRouteMountPrefixes } from "../../src/facts/route-mounts.js";
import { LlmGateway } from "../../src/llm/gateway.js";
import { JobQueue } from "../../src/queue/queue.js";
import type { Handler } from "../../src/queue/types.js";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "shop-api"
);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.map((r) => fs.rm(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  );
  roots.length = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gk-boot-"));
  roots.push(dir);
  return dir;
}

/** A private copy, so tests never write .gatekeeper/ into the fixture. */
async function copyFixture(): Promise<string> {
  const dir = await tempDir();
  await fs.cp(fixture, dir, {
    recursive: true,
    filter: (source) => !source.includes(".gatekeeper"),
  });
  return dir;
}

function cardPaths(user: string): string[] {
  return [...user.matchAll(/^=== FILE (.+)$/gm)].map((m) => m[1]);
}

/** Deterministic answers; naming returns the candidate key as the subsystem id. */
function fakeGateway() {
  const calls: string[] = [];
  const gateway: Gateway = {
    ask: async (input) => {
      calls.push(input.schemaName);
      let answer: unknown;
      if (input.schemaName === "file-cards") {
        answer = {
          cards: cardPaths(input.user).map((p) => ({ path: p, purpose: `About ${p}`, role: "other" })),
        };
      } else if (input.schemaName === "subsystem-name") {
        const key = /^candidate: (\S+)/.exec(input.user)![1];
        answer = { name: key, purpose: `Owns ${key}` };
      } else {
        const keys = input.user.split("\n").map((line) => JSON.parse(line).key as string);
        answer = {
          subsystems: keys.map((key) => ({ id: key, name: key, purpose: key, candidateKeys: [key] })),
        };
      }
      return {
        value: input.schema.parse(answer),
        cached: false,
        log: {
          tier: input.tier,
          priority: input.priority,
          inputHash: "fake",
          cached: false,
          promptTokens: 2,
          completionTokens: 1,
          ms: 0,
        },
      };
    },
  };
  return { gateway, calls };
}

function fact(file: string, imports: string[] = []): FileFact {
  return {
    path: file,
    lang: "ts",
    sha256: `sha-${file}`,
    lines: 1,
    imports: imports.map((resolved) => ({ spec: resolved, resolved, external: null, line: 1 })),
    exports: [],
    routes: [],
    externals: [],
  };
}

describe("candidates", () => {
  it("finds the shop-api features and a shared group", async () => {
    const { facts } = await buildFacts(fixture);
    const candidates = buildCandidates(facts);

    expect(candidates.map((c) => c.key)).toEqual([
      "auth",
      "chat",
      "notify",
      "orders",
      "payment",
      "shared",
    ]);
    const shared = candidates.find((c) => c.key === "shared")!;
    expect(shared.files).toContain("src/middleware/auth.middleware.js");
    expect(candidates.find((c) => c.key === "orders")!.internalEdgesTo.payment).toBeGreaterThan(0);
  });

  it("splits a candidate over 400 files by its next folder level", () => {
    const facts = [
      ...Array.from({ length: 250 }, (_, i) => fact(`packages/lib/auth/f${i}.ts`)),
      ...Array.from({ length: 200 }, (_, i) => fact(`packages/lib/billing/f${i}.ts`)),
      fact("packages/lib/root.ts"),
    ];

    const candidates = buildCandidates(facts);

    expect(candidates.map((c) => [c.key, c.files.length])).toEqual([
      ["lib", 1],
      ["lib/auth", 250],
      ["lib/billing", 200],
    ]);
  });

  it("orders signals: feature folder, then route mount, then shared basename", () => {
    const mounts = collectRouteMountPrefixes(
      "",
      new Map([
        ["src/app.js", 'const r = require("./web/pay");\napp.use("/api/v1/payments", r);'],
      ])
    );
    const candidates = buildCandidates(
      [
        fact("src/modules/user/user.model.ts"),
        fact("src/web/pay.js"),
        fact("src/lib/cart.service.ts"),
        fact("src/web/cart.view.ts"),
        fact("src/jobs/nightly/run.ts"),
      ],
      mounts
    );

    expect(candidates.map((c) => [c.key, c.signals])).toEqual([
      ["cart", ["feature-key"]],
      ["payments", ["route-mount"]],
      ["src/jobs", ["folder"]],
      ["user", ["feature-folder"]],
    ]);
  });

  it("merges down to 60 candidates deterministically", () => {
    const facts = Array.from({ length: 90 }, (_, i) => fact(`area${i % 3}/part${i}/x${i}.ts`));
    const candidates = buildCandidates(facts);

    const limited = limitCandidates(facts, candidates);

    expect(candidates).toHaveLength(90);
    expect(limited.length).toBeLessThanOrEqual(60);
    expect(limited.flatMap((c) => c.files)).toHaveLength(90);
    expect(limitCandidates(facts, candidates)).toEqual(limited);
  });
});

describe("subsystem helpers", () => {
  it("emits a folder glob only when the whole folder belongs to the subsystem", () => {
    const all = ["src/a/one.ts", "src/a/two.ts", "src/b/own.ts", "src/b/other.ts"];

    expect(minimalGlobs(["src/a/one.ts", "src/a/two.ts", "src/b/own.ts"], all)).toEqual([
      "src/a/**",
      "src/b/own.ts",
    ]);
  });

  it("requires every candidate key exactly once", () => {
    const schema = mergeSchema(["a", "b"]);
    const answer = (...keys: string[]) => ({
      subsystems: [{ id: "one", name: "One", purpose: "p", candidateKeys: keys }],
    });

    expect(schema.safeParse(answer("a", "b")).success).toBe(true);
    for (const keys of [["a"], ["a", "b", "b"], ["a", "b", "c"]]) {
      expect(schema.safeParse(answer(...keys)).success).toBe(false);
    }
  });
});

describe("runPlan on shop-api", () => {
  it("maps every file to one subsystem matching the oracle globs", async () => {
    const root = await copyFixture();
    const { gateway } = fakeGateway();

    const { stats } = await runPlan(root, { gateway });

    const saved = JSON.parse(await fs.readFile(subsystemsPath(root), "utf8"));
    const oracle = JSON.parse(await fs.readFile(path.join(fixture, "expected.json"), "utf8"));
    const { facts } = await buildFacts(root);
    expect(saved.version).toBe(1);
    expect(Object.keys(saved.fileToSubsystem).sort()).toEqual(facts.map((f) => f.path).sort());
    saved.subsystems.forEach((s: unknown) => Subsystem.parse(s));

    const matches = (file: string, glob: string) =>
      glob.endsWith("/**") ? file.startsWith(glob.slice(0, -2)) : file === glob;
    for (const { path: file } of facts) {
      const owners = saved.subsystems.filter((s: Subsystem) =>
        s.globs.some((g) => matches(file, g))
      );
      expect(owners.map((s: Subsystem) => s.id)).toEqual([saved.fileToSubsystem[file]]);
    }
    for (const [id, globs] of Object.entries(oracle.subsystems as Record<string, string[]>)) {
      const expected = facts.map((f) => f.path).filter((f) => globs.some((g) => matches(f, g)));
      // The oracle does not list package.json; it belongs to the shared group.
      if (id === "shared") {
        expected.push("package.json");
      }
      const actual = Object.keys(saved.fileToSubsystem).filter(
        (f) => saved.fileToSubsystem[f] === id
      );
      expect(actual.sort()).toEqual(expected.sort());
    }

    const cards = Object.values(JSON.parse(await fs.readFile(cardsPath(root), "utf8")));
    expect(cards).toHaveLength(facts.length);
    for (const card of cards) {
      expect(FileCard.parse(card).subsystem).toBe(saved.fileToSubsystem[(card as FileCard).path]);
    }
    expect(stats).toMatchObject({
      files: facts.length,
      cards: facts.length,
      cardsCached: 0,
      candidates: 6,
      subsystems: 6,
    });
    expect(stats.tokens).toBe(stats.llmCalls * 3);
  });

  it("reuses cards on the second run", async () => {
    const root = await copyFixture();
    await runPlan(root, { gateway: fakeGateway().gateway });
    const second = fakeGateway();

    const { stats } = await runPlan(root, { gateway: second.gateway });

    expect(second.calls).not.toContain("file-cards");
    expect(stats.cardsCached).toBe(stats.files);
  });

  it("only re-describes a changed file", async () => {
    const root = await copyFixture();
    await runPlan(root, { gateway: fakeGateway().gateway });
    await fs.appendFile(path.join(root, "src/shared/logger.js"), "\n// changed\n");
    const second = fakeGateway();

    const { stats } = await runPlan(root, { gateway: second.gateway });

    expect(second.calls.filter((c) => c === "file-cards")).toHaveLength(1);
    expect(stats.cardsCached).toBe(stats.files - 1);
  });
});

describe("cards repair through the real gateway", () => {
  async function setup(answers: Array<(paths: string[]) => string[]>) {
    const root = await tempDir();
    await fs.writeFile(path.join(root, "a.ts"), "export const a = 1;\n");
    await fs.writeFile(path.join(root, "b.ts"), "export const b = 2;\n");
    vi.stubEnv("GROQ_API_KEY", "gsk_test");
    const requests: Array<{ messages: Array<{ content: string }> }> = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const paths = answers[requests.push(body) - 1](cardPaths(body.messages[1].content));
      const content = JSON.stringify({
        cards: paths.map((p) => ({ path: p, purpose: "x", role: "util" })),
      });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const handlers: Record<string, Handler> = {};
    const tier = { tpm: 1_000_000, rpm: 1000, maxInFlight: 2 };
    const queue = new JobQueue({ root, handlers, limits: { small: tier, deep: tier } });
    const gateway = new LlmGateway({ root, queue });
    handlers.llm = gateway.handler;
    await queue.start();
    const facts = [fact("a.ts"), fact("b.ts")];
    return { root, queue, gateway, facts, requests };
  }

  it("repairs a response with a missing path", async () => {
    const { root, queue, gateway, facts, requests } = await setup([
      (paths) => paths.slice(1),
      (paths) => paths,
    ]);

    const cards = await makeCards(root, facts, gateway);
    await queue.stop();

    expect(cards.map((c) => c.path)).toEqual(["a.ts", "b.ts"]);
    expect(requests).toHaveLength(2);
    expect(requests[1].messages.at(-1)!.content).toContain("Missing card paths: a.ts");
  });

  it("fails when the path is still missing", async () => {
    const drop = (paths: string[]) => paths.slice(1);
    const { root, queue, gateway, facts } = await setup([drop, drop]);

    await expect(makeCards(root, facts, gateway)).rejects.toThrow("schema");
    await queue.stop();
  });
});
