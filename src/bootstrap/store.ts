import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { FileCard, Subsystem } from "../contracts/types.js";
import type { LlmGateway } from "../llm/gateway.js";
import type { Flag, ObservedDeps } from "./rules.js";

/** The part of LlmGateway that bootstrap uses. */
export type Gateway = Pick<LlmGateway, "ask">;

export interface SubsystemMap {
  subsystems: Subsystem[];
  fileToSubsystem: Record<string, string>;
  /** What the code imports now. */
  observedDeps: ObservedDeps;
  /** Observed dependencies that break rules R1 to R3. */
  flagged: Flag[];
}

// These JSON files are a rebuildable working cache, not the user-facing documentation.
export function cardsPath(repoRoot: string): string {
  return path.join(repoRoot, ".gatekeeper", "cards.json");
}

export function subsystemsPath(repoRoot: string): string {
  return path.join(repoRoot, ".gatekeeper", "subsystems.json");
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/** Cards keyed by path. A missing or corrupt file, or an invalid entry, is a cache miss. */
export async function readCards(repoRoot: string): Promise<Map<string, FileCard>> {
  const cards = new Map<string, FileCard>();
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(cardsPath(repoRoot), "utf8"));
  } catch (err) {
    if (err instanceof SyntaxError || (err as NodeJS.ErrnoException).code === "ENOENT") {
      return cards;
    }
    throw err;
  }
  for (const [file, value] of Object.entries(raw ?? {})) {
    const parsed = FileCard.safeParse(value);
    if (parsed.success) {
      cards.set(file, parsed.data);
    }
  }
  return cards;
}

export async function writeCards(repoRoot: string, cards: Iterable<FileCard>): Promise<void> {
  const sorted = [...cards].sort((a, b) => compare(a.path, b.path));
  await writeJson(cardsPath(repoRoot), Object.fromEntries(sorted.map((c) => [c.path, c])));
}

/** Locale-independent ordering, so prompts (and therefore cache keys) are stable. */
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
