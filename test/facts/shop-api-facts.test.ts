import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildFacts,
  factsToExternals,
  factsToInternalEdges,
  factsToRoutes,
} from "../../src/facts/build-facts.js";
import { listSourceFiles } from "../../src/facts/discover.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "shop-api");
const oracle = JSON.parse(fs.readFileSync(path.join(repoRoot, "expected.json"), "utf8")) as {
  files: string[];
  internalEdges: Array<{ from: string; to: string; line: number }>;
  routes: Array<{ file: string; method: string; path: string; line: number }>;
  externals: Record<string, string[]>;
  planted: Array<{ id: string; file: string; line: number; target?: string }>;
};

describe("buildFacts on fixtures/shop-api", () => {
  it("discovers the oracle file list", async () => {
    const files = await listSourceFiles(repoRoot);
    expect(files).toEqual(oracle.files);
  });

  it("matches expected internal edges, routes, and externals", async () => {
    const { facts, stats } = await buildFacts(repoRoot, { validateAll: true });
    expect(stats.unresolved).toBe(0);
    expect(stats.unresolvedPct).toBe(0);

    expect(factsToInternalEdges(facts)).toEqual(oracle.internalEdges);
    expect(factsToRoutes(facts)).toEqual(oracle.routes);
    expect(factsToExternals(facts)).toEqual(oracle.externals);
  });

  it("includes planted dependency edges at oracle lines", async () => {
    const { facts } = await buildFacts(repoRoot, { validateAll: true });
    const edges = factsToInternalEdges(facts);
    const want = oracle.planted.filter((p) => p.target && p.id !== "P5" && p.id !== "P6");
    for (const p of want) {
      const expectedLine = oracle.internalEdges.find((e) => e.from === p.file && e.to === p.target)?.line;
      const hit = edges.find(
        (e) => e.from === p.file && e.to === p.target && e.line === expectedLine
      );
      expect(hit, `${p.id} ${p.file} -> ${p.target} @${expectedLine}`).toBeTruthy();
    }
  });

  it("honours files filter", async () => {
    const pick = ["src/app.js", "src/server.js"];
    const { facts, stats } = await buildFacts(repoRoot, { files: pick, validateAll: true });
    expect(stats.files).toBe(2);
    expect(facts.map((f) => f.path).sort()).toEqual(pick);
  });
});