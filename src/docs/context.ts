import fs from "node:fs/promises";
import path from "node:path";
import {
  APP_ID,
  brokenRule,
  codeFlags,
  crossEdges,
  makeFlag,
  publicFiles,
  sortFlags,
  type DependencyEdge,
  type Flag,
} from "../bootstrap/rules.js";
import { subsystemsPath, type Gateway, type SubsystemMap } from "../bootstrap/store.js";
import type { FileCard, FileFact } from "../contracts/types.js";

/** Bump to force every gk section to be rewritten after a template change. */
export const TEMPLATE_VERSION = 1;

export const ARCHITECTURE_DOC = "gatekeeper/ARCHITECTURE.md";
export const readmeDoc = (id: string) => `gatekeeper/systems/${id}/README.md`;
export const componentsDoc = (id: string) => `gatekeeper/systems/${id}/components.md`;

/** subsystems.json, or undefined when it is missing or predates observed dependencies. */
export async function loadMap(repoRoot: string): Promise<SubsystemMap | undefined> {
  let text: string;
  try {
    text = await fs.readFile(subsystemsPath(repoRoot), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
  const map = JSON.parse(text) as Partial<SubsystemMap>;
  return map.subsystems && map.fileToSubsystem && map.observedDeps && map.flagged
    ? (map as SubsystemMap)
    : undefined;
}

export interface DocContext {
  repoRoot: string;
  systemName: string;
  map: SubsystemMap;
  facts: FileFact[];
  cards: Map<string, FileCard>;
  gateway: Gateway;
  edges: DependencyEdge[];
  /** Flags that still apply to the current code and the current allowed dependencies. */
  flags: Flag[];
  allows(from: string, to: string): boolean;
  status(edge: DependencyEdge): "ok" | "not allowed";
}

async function systemName(repoRoot: string): Promise<string> {
  try {
    const { name } = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
    if (typeof name === "string" && name) {
      return name;
    }
  } catch {
    // no readable package.json
  }
  return path.basename(repoRoot);
}

export async function makeContext(
  repoRoot: string,
  map: SubsystemMap,
  facts: FileFact[],
  cards: Map<string, FileCard>,
  gateway: Gateway
): Promise<DocContext> {
  const edges = crossEdges(facts, map.fileToSubsystem);
  const isPublic = publicFiles(cards.values());
  const allowedById = new Map(map.subsystems.map((s) => [s.id, new Set(s.allowedDeps)]));
  const allows = (from: string, to: string) => allowedById.get(from)?.has(to) ?? false;
  // A matrix entry allows a pair. It never lifts R3, which is about the imported file.
  const status = (edge: DependencyEdge) =>
    edge.fromId === APP_ID ||
    (allows(edge.fromId, edge.toId) && brokenRule(edge, isPublic) !== "R3")
      ? ("ok" as const)
      : ("not allowed" as const);

  const reason = (from: string, to: string, rule: string) =>
    map.flagged.find((f) => f.from === from && f.to === to && f.rule === rule)?.reason;
  const fromCode = codeFlags(edges, isPublic)
    .filter((f) => !(f.rule === "R1" && allows(f.from, f.to)))
    .map((f) => ({ ...f, reason: reason(f.from, f.to, f.rule) ?? f.reason }));
  const cycles = map.flagged.flatMap((f) => {
    const current = edges.filter(
      (e) => e.fromId === f.from && e.toId === f.to && !brokenRule(e, isPublic)
    );
    return f.rule === "R2" && current.length > 0 && !allows(f.from, f.to)
      ? [makeFlag("R2", f.from, f.to, current, f.reason)]
      : [];
  });

  return {
    repoRoot,
    systemName: await systemName(repoRoot),
    map,
    facts,
    cards,
    gateway,
    edges,
    flags: sortFlags([...fromCode, ...cycles]),
    allows,
    status,
  };
}
