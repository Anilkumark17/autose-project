import { reaches, type Graph } from "../../src/bootstrap/rules.js";
import type { Gateway } from "../../src/bootstrap/store.js";

export function cardPaths(user: string): string[] {
  return [...user.matchAll(/^=== FILE (.+)$/gm)].map((m) => m[1]);
}

function roleOf(file: string): string {
  const suffix = /\.(controller|service|model|middleware|client)\.[^.]+$/.exec(file)?.[1];
  return suffix ?? (/\.routes\./.test(file) ? "route" : "other");
}

/** Breaks cycles the way the call flow suggests: payment must not call back into orders. */
function breakCycles(candidates: Graph) {
  const allowed: Graph = structuredClone(candidates);
  const flagged: Array<{ from: string; to: string; rule: string; reason: string }> = [];
  const order = [
    "payment>orders",
    ...Object.entries(allowed).flatMap(([f, t]) => t.map((to) => `${f}>${to}`)),
  ];
  for (const pair of order) {
    const [from, to] = pair.split(">");
    if (from !== "app" && allowed[from]?.includes(to) && reaches(allowed, to, from)) {
      allowed[from] = allowed[from].filter((t) => t !== to);
      flagged.push({ from, to, rule: "R2", reason: `${to} already calls ${from}.` });
    }
  }
  return { allowed, flagged };
}

/** Deterministic answers; naming returns the candidate key as the subsystem id. */
export function fakeGateway() {
  const calls: string[] = [];
  const gateway: Gateway = {
    ask: async (input) => {
      calls.push(input.schemaName);
      const answers: Record<string, () => unknown> = {
        "file-cards": () => ({
          cards: cardPaths(input.user).map((p) => ({
            path: p,
            purpose: `About ${p}`,
            role: roleOf(p),
          })),
        }),
        "subsystem-name": () => {
          const key = /^candidate: (\S+)/.exec(input.user)![1];
          return { name: key, purpose: `Owns ${key}` };
        },
        "subsystem-merge": () => ({
          subsystems: input.user.split("\n").map((line) => {
            const key = JSON.parse(line).key as string;
            return { id: key, name: key, purpose: `Owns ${key}`, candidateKeys: [key] };
          }),
        }),
        "subsystem-dependencies": () => breakCycles(JSON.parse(input.user).candidates),
        "architecture-summary": () => ({ summary: Array(150).fill("word").join(" ") }),
        "subsystem-quality": () => {
          const { id } = JSON.parse(input.user);
          const line = (n: string) => `${id} keeps ${n} within 1 limit.`;
          return {
            nfrs: {
              modularity: line("modularity"),
              changeability: line("changeability"),
              analysability: line("analysability"),
              testability: line("testability"),
            },
            decision: { title: `Layering in ${id}`, context: "Layers.", decision: "Keep them." },
          };
        },
        "backlog-fixes": () => ({
          fixes: JSON.parse(input.user).map((f: { key: string }) => ({
            key: f.key,
            fix: `Remove the import behind ${f.key}.`,
          })),
        }),
      };
      return {
        value: input.schema.parse(answers[input.schemaName]()),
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
