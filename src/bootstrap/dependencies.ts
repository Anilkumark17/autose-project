import { z } from "zod";
import type { FileCard, FileFact, Subsystem } from "../contracts/types.js";
import {
  APP_ID,
  RULE_TEXT,
  brokenRule,
  codeFlags,
  crossEdges,
  isFeature,
  makeFlag,
  observe,
  publicFiles,
  reaches,
  sortFlags,
  type Flag,
  type Graph,
  type ObservedDeps,
} from "./rules.js";
import { compare, type Gateway } from "./store.js";

const SYSTEM = `You propose the allowed dependencies between the subsystems of a codebase.
Rules:
${Object.entries(RULE_TEXT)
  .map(([id, text]) => `${id} ${text}`)
  .join("\n")}
Return {"allowed": {"<id>": ["<id>"]}, "flagged": [{"from": string, "to": string, "rule": "R1"|"R2"|"R3", "reason": string}]}.
"candidates" lists the dependencies still permitted after R1 and R3. Keep every candidate, except that you
must remove enough of them that "allowed" has no cycle. Remove a candidate only if it is part of a cycle,
and add it to "flagged" with rule "R2". Add no dependency that is not a candidate (app is the exception).
Also give a one-sentence "reason" in "flagged" for each entry of "violations".`;

function answerSchema(ids: string[], candidates: Graph) {
  return z
    .object({
      allowed: z.record(z.string(), z.array(z.string())),
      flagged: z.array(
        z.object({
          from: z.string(),
          to: z.string(),
          rule: z.enum(["R1", "R2", "R3"]),
          reason: z.string().min(1).max(300),
        })
      ),
    })
    .superRefine(({ allowed, flagged }, ctx) => {
      const issue = (message: string) => ctx.addIssue({ code: "custom", message });
      // app is always allowed everything, so only the other subsystems are checked.
      const graph: Graph = {};
      for (const id of ids) {
        if (id !== APP_ID) {
          graph[id] = allowed[id] ?? [];
        }
      }
      for (const [from, targets] of Object.entries(graph)) {
        for (const to of targets) {
          if (!candidates[from]?.includes(to)) {
            issue(`"${from}" -> "${to}" is not a candidate`);
          } else if (reaches(graph, to, from)) {
            issue(`"allowed" has a cycle through "${from}" -> "${to}"`);
          }
        }
      }
      for (const [from, targets] of Object.entries(candidates)) {
        for (const to of targets) {
          if (from === APP_ID || graph[from]?.includes(to)) {
            continue;
          }
          if (!reaches(candidates, to, from)) {
            issue(`"${from}" -> "${to}" is in no cycle, so it must stay allowed`);
          } else if (!flagged.some((f) => f.from === from && f.to === to && f.rule === "R2")) {
            issue(`removed "${from}" -> "${to}" needs a "flagged" entry with rule R2`);
          }
        }
      }
    });
}

export interface DependencyProposal {
  allowed: Record<string, string[]>;
  flagged: Flag[];
  observedDeps: ObservedDeps;
}

export async function proposeDependencies(
  subsystems: Subsystem[],
  facts: FileFact[],
  cards: FileCard[],
  owner: Record<string, string>,
  gateway: Gateway
): Promise<DependencyProposal> {
  const ids = subsystems.map((s) => s.id);
  const edges = crossEdges(facts, owner);
  const observedDeps = observe(edges);
  const isPublic = publicFiles(cards);
  const violations = codeFlags(edges, isPublic);

  // A pair stays a candidate when at least one of its imports breaks neither R1 nor R3.
  const candidates: Graph = {};
  for (const edge of edges) {
    const targets = (candidates[edge.fromId] ??= []);
    const legal = !brokenRule(edge, isPublic) && !(edge.fromId !== APP_ID && edge.toId === APP_ID);
    // A dependency on app stays a candidate only so that R2 can name the cycle it closes.
    if ((legal || edge.toId === APP_ID) && !targets.includes(edge.toId)) {
      targets.push(edge.toId);
    }
  }
  if ((candidates[APP_ID]?.length ?? 0) > 0) {
    candidates[APP_ID] = ids.filter((id) => id !== APP_ID);
  }

  const allowed: Record<string, string[]> = Object.fromEntries(ids.map((id) => [id, []]));
  let reasons: Array<{ from: string; to: string; rule: string; reason: string }> = [];
  if (edges.length > 0) {
    const cardsById = (id: string) => cards.filter((c) => owner[c.path] === id);
    const { value } = await gateway.ask({
      tier: "deep",
      priority: "bootstrap",
      schema: answerSchema(ids, candidates),
      schemaName: "subsystem-dependencies",
      system: SYSTEM,
      user: JSON.stringify({
        subsystems: subsystems.map((s) => ({
          id: s.id,
          purpose: s.purpose,
          kind: isFeature(s.id) ? "feature" : s.id,
          roles: [...new Set(cardsById(s.id).map((c) => c.role))].sort(compare),
        })),
        observed: observedDeps,
        candidates,
        violations: violations.map(({ from, to, rule, evidence }) => ({ from, to, rule, evidence })),
      }),
      maxTokens: 4000,
    });
    reasons = value.flagged;
    for (const id of ids) {
      allowed[id] = [...new Set(value.allowed[id] ?? [])].sort(compare);
    }
  }
  if (ids.includes(APP_ID)) {
    allowed[APP_ID] = ids.filter((id) => id !== APP_ID).sort(compare);
  }

  const reasonFor = (from: string, to: string, rule: string) =>
    reasons.find((r) => r.from === from && r.to === to && r.rule === rule)?.reason;
  const flagged = violations.map((flag) => ({
    ...flag,
    reason: reasonFor(flag.from, flag.to, flag.rule) ?? flag.reason,
  }));
  for (const [from, targets] of Object.entries(candidates)) {
    for (const to of targets) {
      if (from !== APP_ID && !allowed[from].includes(to)) {
        const cycle = edges.filter(
          (e) => e.fromId === from && e.toId === to && !brokenRule(e, isPublic)
        );
        flagged.push(makeFlag("R2", from, to, cycle, reasonFor(from, to, "R2")));
      }
    }
  }
  return { allowed, flagged: sortFlags(flagged), observedDeps };
}
