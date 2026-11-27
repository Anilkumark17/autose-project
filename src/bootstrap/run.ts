import path from "node:path";
import { buildFacts } from "../facts/build-facts.js";
import { makeCards } from "./cards.js";
import type { Gateway } from "./store.js";
import { buildSubsystems } from "./subsystems.js";

export type Phase = "facts" | "cards" | "candidates" | "naming" | "merging" | "writing" | "done" | "error";

export interface PlanStats {
  files: number;
  cards: number;
  cardsCached: number;
  candidates: number;
  subsystems: number;
  /** Uncached gateway requests that succeeded. A repaired request counts once. */
  llmCalls: number;
  /** Tokens of those requests; tokens of failed attempts are only in llm-calls.jsonl. */
  tokens: number;
  ms: number;
}

export interface Progress {
  phase: Phase;
  done: number;
  total: number;
  stats: PlanStats;
}

export interface PlanDeps {
  gateway: Gateway;
  onProgress?: (progress: Progress) => void;
}

export async function runPlan(repoRoot: string, deps: PlanDeps): Promise<{ stats: PlanStats }> {
  const startedAt = Date.now();
  const root = path.resolve(repoRoot);
  const stats: PlanStats = {
    files: 0,
    cards: 0,
    cardsCached: 0,
    candidates: 0,
    subsystems: 0,
    llmCalls: 0,
    tokens: 0,
    ms: 0,
  };
  const report = (phase: Phase, done: number, total: number) => {
    stats.ms = Date.now() - startedAt;
    deps.onProgress?.({ phase, done, total, stats: { ...stats } });
  };
  const gateway: Gateway = {
    ask: async (input) => {
      const result = await deps.gateway.ask(input);
      if (!result.cached) {
        stats.llmCalls += 1;
        stats.tokens += result.log.promptTokens + result.log.completionTokens;
      }
      return result;
    },
  };

  report("facts", 0, 1);
  const { facts } = await buildFacts(root);
  stats.files = facts.length;
  report("facts", 1, 1);

  const cards = await makeCards(root, facts, gateway, {
    onCached: (count) => (stats.cardsCached = count),
    onProgress: (done, total) => {
      stats.cards = done;
      report("cards", done, total);
    },
  });

  const { subsystems } = await buildSubsystems(root, facts, cards, gateway, {
    onCandidates: (count) => (stats.candidates = count),
    onProgress: report,
  });
  stats.subsystems = subsystems.length;
  report("done", 1, 1);
  return { stats: { ...stats } };
}
