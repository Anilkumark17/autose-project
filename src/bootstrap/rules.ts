import type { FileCard, FileFact } from "../contracts/types.js";
import { compare } from "./store.js";

export const APP_ID = "app";
export const SHARED_ID = "shared";
/** Subsystems that rule R1 keeps free of feature dependencies. */
const BASE_IDS = new Set([SHARED_ID, "config"]);
const MAX_EVIDENCE = 5;

export const RULE_TEXT = {
  R1: "shared and config depend on no feature subsystem",
  R2: "no cycles between subsystems; for a 2-cycle keep the direction that matches the call flow",
  R3: "a feature may depend on another feature only through that feature's service or client files",
  R4: "app may depend on everything",
} as const;

export type RuleId = "R1" | "R2" | "R3";

export interface Evidence {
  /** The importing file. */
  file: string;
  line: number;
  /** The imported file. */
  to: string;
}

export interface ObservedDep {
  count: number;
  evidence: Evidence[];
}

export type ObservedDeps = Record<string, Record<string, ObservedDep>>;

export interface Flag {
  from: string;
  to: string;
  rule: RuleId;
  reason: string;
  evidence: Evidence[];
}

export interface DependencyEdge extends Evidence {
  fromId: string;
  toId: string;
}

export function crossEdges(facts: FileFact[], owner: Record<string, string>): DependencyEdge[] {
  const edges: DependencyEdge[] = [];
  for (const fact of facts) {
    const fromId = owner[fact.path];
    for (const { resolved, line } of fact.imports) {
      const toId = resolved ? owner[resolved] : undefined;
      if (fromId && toId && fromId !== toId) {
        edges.push({ fromId, toId, file: fact.path, line, to: resolved! });
      }
    }
  }
  return edges.sort((a, b) => compare(a.file, b.file) || a.line - b.line || compare(a.to, b.to));
}

const toEvidence = ({ file, line, to }: DependencyEdge): Evidence => ({ file, line, to });

export function observe(edges: DependencyEdge[]): ObservedDeps {
  const observed: ObservedDeps = {};
  for (const edge of edges) {
    const dep = ((observed[edge.fromId] ??= {})[edge.toId] ??= { count: 0, evidence: [] });
    dep.count += 1;
    if (dep.evidence.length < MAX_EVIDENCE) {
      dep.evidence.push(toEvidence(edge));
    }
  }
  return observed;
}

export const isFeature = (id: string): boolean => id !== APP_ID && !BASE_IDS.has(id);

/** Returns a test for "this file is a service or client", the public face of a feature. */
export function publicFiles(cards: Iterable<FileCard>): (file: string) => boolean {
  const roles = new Map([...cards].map((c) => [c.path, c.role]));
  return (file) =>
    roles.get(file) === "service" ||
    roles.get(file) === "client" ||
    /\.(service|client)\.[^/]+$/.test(file);
}

/** The R1 or R3 rule that one import breaks. Both are decided from the code alone. */
export function brokenRule(
  edge: DependencyEdge,
  isPublic: (file: string) => boolean
): "R1" | "R3" | undefined {
  if (BASE_IDS.has(edge.fromId) && isFeature(edge.toId)) {
    return "R1";
  }
  if (isFeature(edge.fromId) && isFeature(edge.toId) && !isPublic(edge.to)) {
    return "R3";
  }
  return undefined;
}

export const DEFAULT_REASON: Record<RuleId, string> = {
  R1: "A base subsystem imports a feature subsystem.",
  R2: "This direction closes a dependency cycle.",
  R3: "A feature imports a file of another feature that is not a service or client.",
};

export function makeFlag(
  rule: RuleId,
  from: string,
  to: string,
  edges: DependencyEdge[],
  reason: string = DEFAULT_REASON[rule]
): Flag {
  return { from, to, rule, reason, evidence: edges.slice(0, MAX_EVIDENCE).map(toEvidence) };
}

/** One flag per (from, to, rule) for every import that breaks R1 or R3. */
export function codeFlags(edges: DependencyEdge[], isPublic: (file: string) => boolean): Flag[] {
  const groups = new Map<string, { rule: "R1" | "R3"; edges: DependencyEdge[] }>();
  for (const edge of edges) {
    const rule = brokenRule(edge, isPublic);
    if (rule) {
      const key = `${edge.fromId}>${edge.toId}>${rule}`;
      const group = groups.get(key) ?? { rule, edges: [] };
      group.edges.push(edge);
      groups.set(key, group);
    }
  }
  return [...groups.values()].map((g) =>
    makeFlag(g.rule, g.edges[0].fromId, g.edges[0].toId, g.edges)
  );
}

export type Graph = Record<string, string[]>;

export function reaches(graph: Graph, from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const next of graph[node] ?? []) {
      if (next === target) {
        return true;
      }
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

export function sortFlags(flags: Flag[]): Flag[] {
  return [...flags].sort(
    (a, b) => compare(a.rule, b.rule) || compare(a.from, b.from) || compare(a.to, b.to)
  );
}
