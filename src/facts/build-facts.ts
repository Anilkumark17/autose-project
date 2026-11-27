import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { FileFact as FileFactSchema, ImportFact as ImportFactSchema, type FileFact } from "../contracts/types.js";

type ImportFact = import("zod").infer<typeof ImportFactSchema>;
import { listSourceFiles, sha256Text } from "./discover.js";
import { mapPackageToSystem } from "./externals.js";
import { initParseCompat, parseFile } from "./parse.js";
import { applyMountPrefix, collectRouteMountPrefixes } from "./route-mounts.js";
import { ImportResolver } from "./resolve.js";
import { loadWorkspace } from "./workspace.js";

export interface BuildFactsStats {
  files: number;
  skipped: number;
  ms: number;
  imports: number;
  internal: number;
  external: number;
  unresolved: number;
  unresolvedPct: number;
  topUnresolved: Array<{ spec: string; count: number }>;
}

export interface BuildFactsResult {
  facts: FileFact[];
  stats: BuildFactsStats;
}

interface ParsedEntry {
  path: string;
  parsed: ReturnType<typeof parseFile>;
}

async function readText(abs: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(abs);
    if (buf.includes(0)) {
      return null;
    }
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

async function parseChunk(items: Array<{ path: string; text: string }>): Promise<ParsedEntry[]> {
  const workerUrl = new URL("./parse-worker.ts", import.meta.url);
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: { items },
      execArgv: process.execArgv,
    });
    worker.once("message", (msg: ParsedEntry[]) => resolve(msg));
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`parse worker exited ${code}`));
      }
    });
  });
}

async function parseAll(paths: string[], texts: Map<string, string>): Promise<ParsedEntry[]> {
  const items = paths.map((p) => ({ path: p, text: texts.get(p) ?? "" }));
  const parallel = Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1);
  if (items.length <= 300 || parallel <= 1) {
    return items.map((item) => ({ path: item.path, parsed: parseFile(item.path, item.text) }));
  }

  const chunkSize = Math.ceil(items.length / parallel);
  const chunks: Array<Array<{ path: string; text: string }>> = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  const parts = await Promise.all(chunks.map((chunk) => parseChunk(chunk)));
  return parts.flat();
}

function emptyPackageFact(rel: string, text: string): FileFact {
  return {
    path: rel,
    lang: "js",
    sha256: sha256Text(text),
    lines: text.split(/\r?\n/).length,
    imports: [],
    exports: [],
    routes: [],
    externals: [],
  };
}

export async function buildFacts(
  repoRoot: string,
  options: { files?: string[] } = {}
): Promise<BuildFactsResult> {
  const start = Date.now();
  await initParseCompat();
  const root = path.resolve(repoRoot);
  let files = options.files ?? (await listSourceFiles(root));
  files = [...files].sort();

  const ws = loadWorkspace(root);
  const resolver = new ImportResolver(root, ws);

  const texts = new Map<string, string>();
  let skipped = 0;
  for (const rel of files) {
    const text = await readText(path.join(root, rel));
    if (text == null) {
      skipped += 1;
      continue;
    }
    texts.set(rel, text);
  }

  const parseTargets = files.filter((f) => texts.has(f) && f !== "package.json");
  const parsed = await parseAll(parseTargets, texts);
  const parsedMap = new Map(parsed.map((p) => [p.path, p.parsed]));

  const mountPrefixes = collectRouteMountPrefixes(root, texts);

  const unresolvedCounts = new Map<string, number>();
  let importsTotal = 0;
  let internal = 0;
  let external = 0;
  let unresolved = 0;

  const facts: FileFact[] = [];

  for (const rel of files) {
    const text = texts.get(rel);
    if (!text) {
      continue;
    }
    if (rel === "package.json") {
      facts.push(FileFactSchema.parse(emptyPackageFact(rel, text)));
      continue;
    }

    const raw = parsedMap.get(rel) ?? parseFile(rel, text);
    const imports: ImportFact[] = [];
    const systems = new Set<string>();
    for (const imp of raw.imports) {
      importsTotal += 1;
      const { resolved, external: ext } = resolver.resolveImport(rel, imp.spec);
      if (resolved) {
        internal += 1;
      } else if (ext) {
        external += 1;
        const sys = mapPackageToSystem(ext);
        const includeFileExternal =
          sys &&
          (!ext.startsWith("node:") || ext === "node:http" || ext === "node:https" || ext === "node:net");
        if (includeFileExternal) {
          systems.add(sys);
        }
      } else {
        unresolved += 1;
        unresolvedCounts.set(imp.spec, (unresolvedCounts.get(imp.spec) ?? 0) + 1);
      }
      imports.push({
        spec: imp.spec,
        resolved,
        external: ext,
        line: imp.line,
      });
    }

    const prefix = mountPrefixes.get(rel);
    const routes = raw.routes.map((r) => ({
      ...r,
      path: applyMountPrefix(r.path, prefix),
    }));

    const fact: FileFact = {
      path: rel,
      lang: raw.lang,
      sha256: raw.sha256,
      lines: raw.lines,
      imports,
      exports: raw.exports,
      routes,
      externals: [...systems].sort(),
    };
    facts.push(FileFactSchema.parse(fact));
  }

  const unresolvedPct = importsTotal === 0 ? 0 : (unresolved / importsTotal) * 100;
  const topUnresolved = [...unresolvedCounts.entries()]
    .map(([spec, count]) => ({ spec, count }))
    .sort((a, b) => b.count - a.count || a.spec.localeCompare(b.spec))
    .slice(0, 10);

  return {
    facts,
    stats: {
      files: facts.length,
      skipped,
      ms: Date.now() - start,
      imports: importsTotal,
      internal,
      external,
      unresolved,
      unresolvedPct,
      topUnresolved,
    },
  };
}

export function factsToInternalEdges(facts: FileFact[]): Array<{ from: string; to: string; line: number }> {
  const edges: Array<{ from: string; to: string; line: number }> = [];
  for (const f of facts) {
    for (const imp of f.imports) {
      if (imp.resolved) {
        edges.push({ from: f.path, to: imp.resolved, line: imp.line });
      }
    }
  }
  return edges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
}

export function factsToExternals(facts: FileFact[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of facts) {
    if (f.externals.length) {
      out[f.path] = [...f.externals].sort();
    }
  }
  return out;
}

export function factsToRoutes(
  facts: FileFact[]
): Array<{ file: string; method: string; path: string; line: number }> {
  return facts
    .flatMap((f) => f.routes.map((r) => ({ file: f.path, method: r.method, path: r.path, line: r.line })))
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}