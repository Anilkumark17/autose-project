import path from "node:path";
import type { PackageMeta, WorkspaceInfo } from "./workspace.js";

export interface ResolveResult {
  resolved: string | null;
  external: string | null;
}

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".d.ts", ".json", ".css", ".scss"];

const BUILTINS = new Set([
  "assert",
  "buffer",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "dns",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
]);

function posixDirname(file: string): string {
  const idx = file.lastIndexOf("/");
  return idx <= 0 ? (idx === 0 ? "/" : "") : file.slice(0, idx);
}

function posixJoin(...parts: string[]): string {
  const joined = parts.filter(Boolean).join("/").replace(/\\/g, "/");
  const chunks = joined.split("/");
  const out: string[] = [];
  for (const chunk of chunks) {
    if (chunk === "" || chunk === ".") {
      continue;
    }
    if (chunk === "..") {
      out.pop();
      continue;
    }
    out.push(chunk);
  }
  return out.join("/") || ".";
}

function normalizePosix(p: string): string {
  return posixJoin(...p.split("/"));
}

function stripQuery(spec: string): string {
  return spec.split("?")[0] ?? spec;
}

function hasExtension(filePath: string): boolean {
  return RESOLVE_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

export function expandCandidates(basePath: string): string[] {
  const out = new Set<string>();
  const add = (p: string) => {
    if (p) {
      out.add(normalizePosix(p));
    }
  };
  add(basePath);
  if (!hasExtension(basePath)) {
    for (const ext of RESOLVE_EXTENSIONS) {
      add(basePath + ext);
    }
    for (const ext of RESOLVE_EXTENSIONS) {
      add(posixJoin(basePath, `index${ext}`));
    }
  }
  const jsLike = basePath.match(/^(.*)\.(js|jsx|mjs|cjs)$/);
  if (jsLike) {
    const stem = jsLike[1];
    for (const ext of [".ts", ".tsx", ".d.ts", ".js", ".jsx"]) {
      add(stem + ext);
    }
  }
  return [...out];
}

function pickFromIndex(candidates: string[], fileIndex: Set<string>): string | null {
  for (const candidate of candidates) {
    if (fileIndex.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function nearestTsconfig(fromFile: string, ws: WorkspaceInfo): (typeof ws.tsconfigs)[number] | null {
  let best: (typeof ws.tsconfigs)[number] | null = null;
  let bestDepth = -1;
  for (const ts of ws.tsconfigs) {
    const dir = ts.dir === "." ? "" : ts.dir;
    if (dir) {
      if (!fromFile.startsWith(`${dir}/`) && fromFile !== dir) {
        continue;
      }
    }
    const depth = dir.split("/").filter(Boolean).length;
    if (depth >= bestDepth) {
      bestDepth = depth;
      best = ts;
    }
  }
  return best;
}

function barePackageName(spec: string): string {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split("/")[0];
}

export class ImportResolver {
  private readonly ws: WorkspaceInfo;
  private readonly fileIndex: Set<string>;
  private readonly memo = new Map<string, ResolveResult>();

  constructor(ws: WorkspaceInfo, fileIndex: Set<string>) {
    this.ws = ws;
    this.fileIndex = fileIndex;
  }

  resolveImport(fromFile: string, spec: string): ResolveResult {
    const importerDir = posixDirname(fromFile);
    const key = `${importerDir}::${spec}`;
    const hit = this.memo.get(key);
    if (hit) {
      return hit;
    }
    const result = this.resolveImportInner(fromFile, stripQuery(spec));
    this.memo.set(key, result);
    return result;
  }

  private resolveRelative(fromFile: string, spec: string): string | null {
    const fromDir = posixDirname(fromFile);
    const joined = normalizePosix(posixJoin(fromDir, spec));
    return pickFromIndex(expandCandidates(joined), this.fileIndex);
  }

  private resolvePathAlias(spec: string, fromFile: string): string | null {
    const ts = nearestTsconfig(fromFile, this.ws);
    if (!ts?.paths) {
      return null;
    }
    for (const [key, targets] of Object.entries(ts.paths)) {
      const pattern = `^${key.replace(/\./g, "\\.").replace(/\*/g, "(.+)")}$`;
      const m = spec.match(new RegExp(pattern));
      if (!m) {
        continue;
      }
      const star = m[1] ?? "";
      for (const target of targets) {
        const mapped = target.replace(/\*/g, star);
        const base = normalizePosix(posixJoin(ts.dir === "." ? "" : ts.dir, ts.baseUrl, mapped));
        const hit = pickFromIndex(expandCandidates(base), this.fileIndex);
        if (hit) {
          return hit;
        }
      }
    }
    return null;
  }

  private resolveWorkspace(spec: string): string | null {
    const parts = spec.split("/");
    const scoped = spec.startsWith("@");
    const pkgName = scoped ? `${parts[0]}/${parts[1]}` : parts[0];
    const sub = scoped ? parts.slice(2).join("/") : parts.slice(1).join("/");
    const meta = this.ws.packageMeta.get(pkgName);
    if (!meta) {
      return null;
    }
    const exportKey = sub ? `./${sub}` : ".";
    const mapped = meta.exports[exportKey];
    const candidates: string[] = [];
    if (mapped) {
      candidates.push(...expandCandidates(normalizePosix(posixJoin(meta.dir, mapped))));
    }
    if (!sub && meta.main) {
      candidates.push(...expandCandidates(normalizePosix(posixJoin(meta.dir, meta.main))));
    }
    if (!sub && meta.types) {
      candidates.push(...expandCandidates(normalizePosix(posixJoin(meta.dir, meta.types))));
    }
    if (sub) {
      candidates.push(
        ...expandCandidates(normalizePosix(posixJoin(meta.dir, sub))),
        ...expandCandidates(normalizePosix(posixJoin(meta.dir, "src", sub)))
      );
    }
    candidates.push(...expandCandidates(normalizePosix(posixJoin(meta.dir, "index"))));
    return pickFromIndex(candidates, this.fileIndex);
  }

  private resolveImportInner(fromFile: string, spec: string): ResolveResult {
    if (spec.startsWith(".")) {
      return { resolved: this.resolveRelative(fromFile, spec), external: null };
    }

    const alias = this.resolvePathAlias(spec, fromFile);
    if (alias) {
      return { resolved: alias, external: null };
    }

    const workspace = this.resolveWorkspace(spec);
    if (workspace) {
      return { resolved: workspace, external: null };
    }

    const builtinName = spec.replace(/^node:/, "").split("/")[0];
    if (BUILTINS.has(builtinName)) {
      return { resolved: null, external: `node:${builtinName}` };
    }
    if (!spec.startsWith("/")) {
      return { resolved: null, external: barePackageName(spec) };
    }

    return { resolved: null, external: null };
  }
}