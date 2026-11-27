import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { FileCard, FileFact, Subsystem } from "../contracts/types.js";
import { collectRouteMountPrefixes } from "../facts/route-mounts.js";
import { buildCandidates, limitCandidates, type Candidate } from "./candidates.js";
import {
  compare,
  subsystemsPath,
  writeCards,
  writeJson,
  type Gateway,
  type SubsystemMap,
} from "./store.js";

const MAX_CARD_LINES = 40;
const MAX_SUBSYSTEMS = 15;
const MOUNT_FILE = /(^|\/)(app|server|index|main)\.[cm]?[jt]sx?$/;

const NameSchema = z.object({ name: z.string().min(1), purpose: z.string().min(1).max(300) });

const NAME_SYSTEM = `You name one candidate subsystem of a codebase from its file summaries.
Return {"name": string, "purpose": string}. "name" is short. "purpose" is at most 300 characters.`;

const MERGE_SYSTEM = `You group candidate subsystems into the final architecture of a codebase.
Return {"subsystems":[{"id":string,"name":string,"purpose":string,"candidateKeys":string[]}]}.
Rules: at most ${MAX_SUBSYSTEMS} subsystems. "id" is unique kebab-case. "purpose" is at most 300 characters.
Use every candidate key exactly once, copied unchanged. Keep distinct features separate.`;

export function mergeSchema(keys: string[]) {
  return z
    .object({
      subsystems: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "id must be kebab-case"),
            name: z.string().min(1),
            purpose: z.string().min(1).max(300),
            candidateKeys: z.array(z.string()).min(1),
          })
        )
        .min(1)
        .max(MAX_SUBSYSTEMS),
    })
    .superRefine(({ subsystems }, ctx) => {
      const problem = (label: string, list: string[]) => {
        if (list.length > 0) {
          ctx.addIssue({ code: "custom", message: `${label}: ${list.join(", ")}` });
        }
      };
      const ids = subsystems.map((s) => s.id);
      const used = subsystems.flatMap((s) => s.candidateKeys);
      problem("Duplicate ids", ids.filter((id, i) => ids.indexOf(id) !== i));
      problem("Candidate keys used more than once", used.filter((k, i) => used.indexOf(k) !== i));
      problem("Unused candidate keys", keys.filter((k) => !used.includes(k)));
      problem("Unknown candidate keys", used.filter((k) => !keys.includes(k)));
    });
}

async function readMounts(repoRoot: string, facts: FileFact[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const { path: file } of facts) {
    if (MOUNT_FILE.test(file)) {
      texts.set(file, await fs.readFile(path.join(repoRoot, file), "utf8"));
    }
  }
  return collectRouteMountPrefixes(repoRoot, texts);
}

/**
 * The fewest globs that match exactly the given files: a folder becomes "folder/**" only
 * when every file under it belongs to this subsystem; other files are listed by path.
 */
export function minimalGlobs(files: string[], allFiles: string[]): string[] {
  const own = new Set(files);
  const mixed = new Set<string>();
  for (const file of allFiles) {
    if (!own.has(file)) {
      const dirs = file.split("/");
      for (let i = 1; i < dirs.length; i += 1) {
        mixed.add(dirs.slice(0, i).join("/"));
      }
    }
  }
  const globs = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    let glob = file;
    for (let i = 1; i < parts.length; i += 1) {
      const folder = parts.slice(0, i).join("/");
      if (!mixed.has(folder)) {
        glob = `${folder}/**`;
        break;
      }
    }
    globs.add(glob);
  }
  return [...globs].sort(compare);
}

export interface SubsystemOptions {
  onCandidates?: (count: number) => void;
  onProgress?: (phase: "candidates" | "naming" | "merging", done: number, total: number) => void;
}

async function nameCandidate(
  candidate: Candidate,
  cardByPath: Map<string, FileCard>,
  gateway: Gateway
): Promise<z.infer<typeof NameSchema>> {
  const lines = candidate.files.slice(0, MAX_CARD_LINES).map((file) => {
    const card = cardByPath.get(file);
    return `${file}: ${card?.role ?? "other"}: ${card?.purpose ?? ""}`;
  });
  const { value } = await gateway.ask({
    tier: "deep",
    priority: "bootstrap",
    schema: NameSchema,
    schemaName: "subsystem-name",
    system: NAME_SYSTEM,
    user: [
      `candidate: ${candidate.key} (${candidate.files.length} files)`,
      `externals: ${candidate.externals.join(", ")}`,
      `imports from other candidates: ${JSON.stringify(candidate.internalEdgesTo)}`,
      "files:",
      ...lines,
    ].join("\n"),
  });
  return value;
}

export async function buildSubsystems(
  repoRoot: string,
  facts: FileFact[],
  cards: FileCard[],
  gateway: Gateway,
  options: SubsystemOptions = {}
): Promise<SubsystemMap> {
  if (facts.length === 0) {
    throw new Error("No source files found");
  }
  options.onProgress?.("candidates", 0, 1);
  const mounts = await readMounts(repoRoot, facts);
  const candidates = limitCandidates(facts, buildCandidates(facts, mounts));
  options.onCandidates?.(candidates.length);
  options.onProgress?.("candidates", 1, 1);

  const cardByPath = new Map(cards.map((c) => [c.path, c]));
  let done = 0;
  options.onProgress?.("naming", done, candidates.length);
  const results = await Promise.allSettled(
    candidates.map(async (candidate) => {
      const named = await nameCandidate(candidate, cardByPath, gateway);
      done += 1;
      options.onProgress?.("naming", done, candidates.length);
      return named;
    })
  );
  const names = results.map((result) => {
    if (result.status === "rejected") {
      throw result.reason;
    }
    return result.value;
  });

  options.onProgress?.("merging", 0, 1);
  const { value } = await gateway.ask({
    tier: "deep",
    priority: "bootstrap",
    schema: mergeSchema(candidates.map((c) => c.key)),
    schemaName: "subsystem-merge",
    system: MERGE_SYSTEM,
    user: candidates
      .map((c, i) =>
        JSON.stringify({
          key: c.key,
          name: names[i].name,
          purpose: names[i].purpose,
          files: c.files.length,
          importsFrom: c.internalEdgesTo,
        })
      )
      .join("\n"),
    maxTokens: 4000,
  });

  const candidateByKey = new Map(candidates.map((c) => [c.key, c]));
  const merged = value.subsystems.map((s) => ({
    ...s,
    members: s.candidateKeys.map((key) => candidateByKey.get(key)!),
  }));
  const owner = new Map<string, string>();
  for (const subsystem of merged) {
    for (const file of subsystem.members.flatMap((c) => c.files)) {
      if (owner.has(file)) {
        throw new Error(`File mapped to two subsystems: ${file}`);
      }
      owner.set(file, subsystem.id);
    }
  }
  const allFiles = facts.map((f) => f.path).sort(compare);
  const unmapped = allFiles.filter((f) => !owner.has(f));
  if (unmapped.length > 0) {
    throw new Error(`${unmapped.length} files are not mapped to a subsystem: ${unmapped[0]}`);
  }

  const dependencies = new Map<string, Set<string>>();
  for (const fact of facts) {
    const from = owner.get(fact.path)!;
    for (const { resolved } of fact.imports) {
      const to = resolved ? owner.get(resolved) : undefined;
      if (to && to !== from) {
        dependencies.set(from, (dependencies.get(from) ?? new Set()).add(to));
      }
    }
  }

  const subsystems: Subsystem[] = merged
    .map((s) => ({
      id: s.id,
      name: s.name,
      purpose: s.purpose,
      globs: minimalGlobs(
        s.members.flatMap((c) => c.files),
        allFiles
      ),
      externals: [...new Set(s.members.flatMap((c) => c.externals))].sort(compare),
      allowedDeps: [...(dependencies.get(s.id) ?? [])].sort(compare),
      confirmed: false,
    }))
    .sort((a, b) => compare(a.id, b.id));

  const fileToSubsystem = Object.fromEntries(allFiles.map((f) => [f, owner.get(f)!]));
  await writeJson(subsystemsPath(repoRoot), { version: 1, subsystems, fileToSubsystem });
  await writeCards(
    repoRoot,
    cards.map((card) => ({ ...card, subsystem: fileToSubsystem[card.path] ?? "" }))
  );
  options.onProgress?.("merging", 1, 1);
  return { subsystems, fileToSubsystem };
}
