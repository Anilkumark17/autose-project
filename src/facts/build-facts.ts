import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { FileFact as FileFactSchema, ImportFact as ImportFactSchema, type FileFact } from "../contracts/types.js";

type ImportFact = import("zod").infer<typeof ImportFactSchema>;
import { scanRepository, sha256Text } from "./discover.js";
import { mapPackageToSystem } from "./externals.js";
import { initParseCompat, parseFile } from "./parse.js";
import type { WorkerParsed } from "./parse-worker.js";
import { applyMountPrefix, collectRouteMountPrefixes } from "./route-mounts.js";
import { ImportResolver } from "./resolve.js";
import { loadWorkspace } from "./workspace.js";

export interface BuildFactsStats {
  files: number;
  skipped: number;
  ms: number;
  discoverMs: number;
  workspaceMs: number;
  parseMs: number;
  resolveMs: number;
  validateMs: number;
  imports: number;
  internal: number;
  external: number;
  unresolved: number;
  unresolvedPct: number;
  topUnresolved: Array<{ spec: string; count: number }>;
  workersUsed?: number;
  fileIndexSize?: number;
}

export interface BuildFactsResult {
  facts: FileFact[];
  stats: BuildFactsStats;
}

const CHUNK_SIZE = 200;
const WORKER_THRESHOLD = 300;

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

type PoolWorker = {
  worker: Worker;
  busy: boolean;
};

const poolWaiters: Array<(w: PoolWorker) => void> = [];

function createWorkerPool(repoRoot: string, validateAll: boolean, size: number): PoolWorker[] {
  const workerUrl = new URL("./parse-worker.ts", import.meta.url);
  return Array.from({ length: size }, () => {
    const worker = new Worker(workerUrl, {
      workerData: { repoRoot, paths: [], validateAll, pool: true },
      execArgv: process.execArgv,
    });
    return { worker, busy: false };
  });
}

async function acquirePoolWorker(pool: PoolWorker[]): Promise<PoolWorker> {
  const idle = pool.find((p) => !p.busy);
  if (idle) {
    idle.busy = true;
    return idle;
  }
  return new Promise((resolve) => {
    poolWaiters.push(resolve);
  });
}

function releasePoolWorker(slot: PoolWorker): void {
  const next = poolWaiters.shift();
  if (next) {
    slot.busy = true;
    next(slot);
    return;
  }
  slot.busy = false;
}

async function runWorkerChunk(slot: PoolWorker, paths: string[]): Promise<WorkerParsed[]> {
  return new Promise((resolve, reject) => {
    const onMessage = (msg: WorkerParsed[]) => {
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      resolve(msg);
    };
    const onError = (err: Error) => {
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      reject(err);
    };
    slot.worker.once("message", onMessage);
    slot.worker.once("error", onError);
    slot.worker.postMessage(paths);
  });
}

async function terminatePool(pool: PoolWorker[]): Promise<void> {
  await Promise.all(pool.map((p) => p.worker.terminate()));
}

async function parseInWorkers(
  repoRoot: string,
  paths: string[],
  validateAll: boolean
): Promise<{ parsed: WorkerParsed[]; workersUsed: number }> {
  if (paths.length <= WORKER_THRESHOLD) {
    const parsed: WorkerParsed[] = [];
    for (const rel of paths) {
      const text = await readText(path.join(repoRoot, rel));
      if (!text) {
        parsed.push({ path: rel, skipped: true });
        continue;
      }
      const pf = parseFile(rel, text);
      parsed.push({
        path: rel,
        parsed: pf,
        text: /\/app\.(t|j)sx?$/.test(rel) ? text : undefined,
      });
    }
    return { parsed, workersUsed: 0 };
  }

  const parallel = Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1);
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += CHUNK_SIZE) {
    chunks.push(paths.slice(i, i + CHUNK_SIZE));
  }
  const workersUsed = Math.min(parallel, chunks.length);
  const pool = createWorkerPool(repoRoot, validateAll, workersUsed);
  try {
    const parsed: WorkerParsed[] = [];
    await Promise.all(
      chunks.map(async (chunk) => {
        const slot = await acquirePoolWorker(pool);
        try {
          const part = await runWorkerChunk(slot, chunk);
          parsed.push(...part);
        } finally {
          releasePoolWorker(slot);
        }
      })
    );
    return { parsed, workersUsed };
  } finally {
    await terminatePool(pool);
  }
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
  options: { files?: string[]; validateAll?: boolean } = {}
): Promise<BuildFactsResult> {
  const start = Date.now();
  await initParseCompat();
  const root = path.resolve(repoRoot);
  const validateAll = options.validateAll ?? process.env.GATEKEEPER_VALIDATE_ALL === "1";

  const t0 = Date.now();
  const scan = options.files
    ? {
        fileIndex: new Set<string>(),
        sourceFiles: [...options.files].sort(),
      }
    : await scanRepository(root);
  if (options.files) {
    const full = await scanRepository(root);
    scan.fileIndex = full.fileIndex;
  }
  const files = scan.sourceFiles;
  const discoverMs = Date.now() - t0;

  const t1 = Date.now();
  const ws = loadWorkspace(root);
  const workspaceMs = Date.now() - t1;
  const resolver = new ImportResolver(ws, scan.fileIndex);

  const parseTargets = files.filter((f) => f !== "package.json");
  const t2 = Date.now();
  const { parsed: workerResults, workersUsed } = await parseInWorkers(root, parseTargets, validateAll);
  const parseMs = Date.now() - t2;

  const parsedMap = new Map<string, ReturnType<typeof parseFile>>();
  const mountTexts = new Map<string, string>();
  let skipped = 0;
  for (const row of workerResults) {
    if (row.skipped || !row.parsed) {
      skipped += 1;
      continue;
    }
    parsedMap.set(row.path, row.parsed);
    if (row.text) {
      mountTexts.set(row.path, row.text);
    }
  }

  const mountPrefixes = collectRouteMountPrefixes(root, mountTexts);

  let pkgText: string | null = null;
  if (files.includes("package.json")) {
    pkgText = await readText(path.join(root, "package.json"));
    if (!pkgText) {
      skipped += 1;
    }
  }

  const unresolvedCounts = new Map<string, number>();
  let importsTotal = 0;
  let internal = 0;
  let external = 0;
  let unresolved = 0;

  const t3 = Date.now();
  const resolvedByFile = new Map<string, { imports: ImportFact[]; systems: Set<string> }>();
  for (const rel of files) {
    if (rel === "package.json" || !parsedMap.has(rel)) {
      continue;
    }
    const raw = parsedMap.get(rel)!;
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
      imports.push({ spec: imp.spec, resolved, external: ext, line: imp.line });
    }
    resolvedByFile.set(rel, { imports, systems });
  }
  const resolveMs = Date.now() - t3;

  const t4 = Date.now();
  const facts: FileFact[] = [];
  for (const rel of files) {
    if (rel === "package.json") {
      if (!pkgText) {
        continue;
      }
      const pkgFact = emptyPackageFact(rel, pkgText);
      facts.push(validateAll ? FileFactSchema.parse(pkgFact) : pkgFact);
      continue;
    }
    const raw = parsedMap.get(rel);
    if (!raw) {
      continue;
    }
    const bundle = resolvedByFile.get(rel);
    if (!bundle) {
      continue;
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
      imports: bundle.imports,
      exports: raw.exports,
      routes,
      externals: [...bundle.systems].sort(),
    };
    facts.push(validateAll ? FileFactSchema.parse(fact) : fact);
  }
  const validateMs = Date.now() - t4;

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
      discoverMs,
      workspaceMs,
      parseMs,
      resolveMs,
      validateMs,
      imports: importsTotal,
      internal,
      external,
      unresolved,
      unresolvedPct,
      topUnresolved,
      workersUsed,
      fileIndexSize: scan.fileIndex.size,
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