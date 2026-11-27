import type { FileFact } from "../contracts/types.js";
import { APP_ID } from "./rules.js";
import { compare } from "./store.js";

const MAX_FILES = 400;

const FEATURE_MARKERS = new Set([
  "modules",
  "features",
  "domains",
  "services",
  "apps",
  "packages",
  "api",
  "routes",
  "controllers",
]);
const CROSS_CUTTING = new Set(["config", "shared", "common", "utils", "lib", "middleware", "core"]);
/** Basenames too common to name a feature. */
const GENERIC_NAMES = new Set([
  "",
  "index",
  "types",
  "utils",
  "constants",
  "config",
  "schema",
  "page",
  "layout",
  "route",
  "package",
  "tsconfig",
]);
const ENTRY_POINT = /^(src\/)?(app|server|main|index)\.[cm]?[jt]sx?$/;

export type Signal = "entry-point" | "feature-folder" | "route-mount" | "feature-key" | "cross-cutting" | "folder";

export interface Candidate {
  key: string;
  files: string[];
  signals: Signal[];
  externals: string[];
  internalEdgesTo: Record<string, number>;
}

export interface Group {
  key: string;
  files: string[];
  signals: Set<Signal>;
}

function folders(file: string): string[] {
  return file.split("/").slice(0, -1);
}

/** "src/modules/payment/x.js" -> "src/modules/payment" */
function featureFolder(file: string): string | undefined {
  const dirs = folders(file);
  const marker = dirs.findIndex((s) => FEATURE_MARKERS.has(s));
  // The segment after the marker must itself be a folder.
  return marker >= 0 && marker + 1 < dirs.length ? dirs.slice(0, marker + 2).join("/") : undefined;
}

/** "/api/v1/payments" -> "payments" */
function mountKey(prefix: string): string | undefined {
  return prefix
    .split("/")
    .filter((s) => s && s !== "api" && !/^v\d+$/.test(s) && !s.startsWith(":"))
    .at(-1);
}

function featureKey(file: string): string {
  return file.split("/").at(-1)?.split(".")[0] ?? "";
}

function assign(
  facts: FileFact[],
  mounts: Map<string, string>,
  entries: Set<string>
): Map<string, Group> {
  const groups = new Map<string, Group>();
  const add = (name: string, file: string, signal: Signal) => {
    // The key "app" is reserved for entry points.
    const key = name === APP_ID && signal !== "entry-point" ? "app-feature" : name;
    const group = groups.get(key) ?? { key, files: [], signals: new Set<Signal>() };
    group.files.push(file);
    group.signals.add(signal);
    groups.set(key, group);
  };
  const files = facts.map((f) => f.path).sort(compare);
  // Entry points outrank every other signal.
  files.filter((f) => entries.has(f)).forEach((f) => add(APP_ID, f, "entry-point"));

  // a) feature folders. A folder is named by its last segment unless two folders share it.
  const foldersByName = new Map<string, Set<string>>();
  for (const file of files) {
    const folder = featureFolder(file);
    if (folder) {
      const name = folder.split("/").at(-1)!;
      foldersByName.set(name, (foldersByName.get(name) ?? new Set()).add(folder));
    }
  }
  let rest: string[] = [];
  for (const file of files.filter((f) => !entries.has(f))) {
    const folder = featureFolder(file);
    if (!folder) {
      rest.push(file);
      continue;
    }
    const name = folder.split("/").at(-1)!;
    add(foldersByName.get(name)!.size === 1 ? name : folder, file, "feature-folder");
  }

  // c) mounted route files
  rest = rest.filter((file) => {
    const key = mountKey(mounts.get(file) ?? "");
    if (key) {
      add(key, file, "route-mount");
    }
    return !key;
  });

  // b) shared basename, counted only among files no stronger signal claimed
  const shared = new Map<string, number>();
  for (const file of rest) {
    shared.set(featureKey(file), (shared.get(featureKey(file)) ?? 0) + 1);
  }
  rest = rest.filter((file) => {
    const key = featureKey(file);
    const claims = !GENERIC_NAMES.has(key) && shared.get(key)! >= 2;
    if (claims) {
      add(key, file, "feature-key");
    }
    return !claims;
  });

  // d) cross-cutting folders, root files and entry points; then leftovers by folder
  for (const file of rest) {
    const dirs = folders(file);
    if (dirs.length === 0 || ENTRY_POINT.test(file) || dirs.some((s) => CROSS_CUTTING.has(s))) {
      add("shared", file, "cross-cutting");
    } else {
      add(dirs.slice(0, 2).join("/"), file, "folder");
    }
  }
  return groups;
}

export function commonFolder(files: string[]): string[] {
  let common = folders(files[0] ?? "");
  for (const file of files) {
    const dirs = folders(file);
    let i = 0;
    while (i < common.length && common[i] === dirs[i]) {
      i += 1;
    }
    common = common.slice(0, i);
  }
  return common;
}

/** Splits a group over MAX_FILES by its next folder level. A flat folder stays whole. */
function split(group: Group): Group[] {
  if (group.files.length <= MAX_FILES) {
    return [group];
  }
  const depth = commonFolder(group.files).length;
  const parts = new Map<string, string[]>();
  for (const file of group.files) {
    const next = folders(file)[depth];
    const key = next === undefined ? group.key : `${group.key}/${next}`;
    parts.set(key, [...(parts.get(key) ?? []), file]);
  }
  if (parts.size === 1) {
    return [group];
  }
  return [...parts].flatMap(([key, files]) => {
    const part = { key, files, signals: group.signals };
    // The files left directly in the folder cannot be split further.
    return key === group.key ? [part] : split(part);
  });
}

/** Adds externals and edge counts to file groups. */
export function describeGroups(facts: FileFact[], groups: Group[]): Candidate[] {
  const factByPath = new Map(facts.map((f) => [f.path, f]));
  const owner = new Map(groups.flatMap((g) => g.files.map((f) => [f, g.key] as const)));
  return groups
    .map((group) => {
      const externals = new Set<string>();
      const edges = new Map<string, number>();
      for (const file of group.files) {
        const fact = factByPath.get(file)!;
        fact.externals.forEach((e) => externals.add(e));
        for (const { resolved } of fact.imports) {
          const target = resolved ? owner.get(resolved) : undefined;
          if (target && target !== group.key) {
            edges.set(target, (edges.get(target) ?? 0) + 1);
          }
        }
      }
      return {
        key: group.key,
        files: [...group.files].sort(compare),
        signals: [...group.signals].sort(),
        externals: [...externals].sort(compare),
        internalEdgesTo: Object.fromEntries([...edges].sort(([a], [b]) => compare(a, b))),
      };
    })
    .sort((a, b) => compare(a.key, b.key));
}

/**
 * @param mounts mounted route file -> URL prefix, from app.use() calls
 * @param entries application entry files, which form the "app" candidate
 */
export function buildCandidates(
  facts: FileFact[],
  mounts: Map<string, string> = new Map(),
  entries: Set<string> = new Set()
): Candidate[] {
  const groups = [...assign(facts, mounts, entries).values()];
  return describeGroups(facts, groups.flatMap(split));
}

/**
 * Deterministically merges candidates that share a folder until at most `max` remain,
 * trying the deepest shared folders first.
 */
export function limitCandidates(facts: FileFact[], candidates: Candidate[], max = 60): Candidate[] {
  if (candidates.length <= max) {
    return candidates;
  }
  let groups: Group[] = candidates.map((c) => ({
    key: c.key,
    files: c.files,
    signals: new Set(c.signals),
  }));
  const merge = (key: string, members: Group[]) => {
    groups = groups.filter((g) => !members.includes(g));
    const clash = groups.some((g) => g.key === key);
    groups.push({
      key: clash ? `${key}/*` : key,
      files: members.flatMap((g) => g.files),
      signals: new Set(members.flatMap((g) => [...g.signals])),
    });
  };

  const deepest = Math.max(...groups.map((g) => commonFolder(g.files).length));
  for (let depth = deepest; depth >= 1 && groups.length > max; depth -= 1) {
    const byFolder = new Map<string, Group[]>();
    for (const group of groups) {
      const dirs = commonFolder(group.files);
      if (dirs.length >= depth) {
        const folder = dirs.slice(0, depth).join("/");
        byFolder.set(folder, [...(byFolder.get(folder) ?? []), group]);
      }
    }
    const mergeable = [...byFolder]
      .filter(([, members]) => members.length > 1)
      .sort(([a, x], [b, y]) => y.length - x.length || compare(a, b));
    for (const [folder, members] of mergeable) {
      if (groups.length <= max) {
        break;
      }
      merge(folder, members);
    }
  }

  if (groups.length > max) {
    const smallestFirst = [...groups].sort(
      (a, b) => a.files.length - b.files.length || compare(a.key, b.key)
    );
    merge("other", smallestFirst.slice(0, groups.length - max + 1));
  }
  return describeGroups(facts, groups);
}
