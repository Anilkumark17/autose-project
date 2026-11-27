import fs from "node:fs";
import path from "node:path";
import type { WorkspaceInfo } from "./workspace.js";

export interface ResolveResult {
  resolved: string | null;
  external: string | null;
}

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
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

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function repoRel(repoRoot: string, abs: string): string {
  return toPosix(path.relative(repoRoot, abs));
}

function isFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function isDir(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

function tryResolveFile(absPath: string): string | null {
  if (isFile(absPath)) {
    return absPath;
  }
  for (const ext of EXTENSIONS) {
    const withExt = absPath + ext;
    if (isFile(withExt)) {
      return withExt;
    }
  }
  if (isDir(absPath)) {
    for (const ext of EXTENSIONS) {
      const index = path.join(absPath, `index${ext}`);
      if (isFile(index)) {
        return index;
      }
    }
  }
  const base = absPath.replace(/\.(js|jsx|mjs|cjs)$/, "");
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function nearestTsconfig(fromFile: string, ws: WorkspaceInfo): (typeof ws.tsconfigs)[number] | null {
  const parts = fromFile.split("/");
  let best: (typeof ws.tsconfigs)[number] | null = null;
  let bestDepth = -1;
  for (const ts of ws.tsconfigs) {
    const dir = ts.dir === "." ? "" : ts.dir;
    if (dir && !fromFile.startsWith(`${dir}/`) && fromFile !== dir) {
      continue;
    }
    const depth = dir.split("/").filter(Boolean).length;
    if (depth >= bestDepth) {
      bestDepth = depth;
      best = ts;
    }
  }
  return best;
}

function resolvePathAlias(spec: string, fromFile: string, ws: WorkspaceInfo, repoRoot: string): string | null {
  const ts = nearestTsconfig(fromFile, ws);
  if (!ts?.paths) {
    return null;
  }
  for (const [key, targets] of Object.entries(ts.paths)) {
    const pattern = key.replace(/\*/g, "(.+)");
    const re = new RegExp(`^${pattern}$`);
    const m = spec.match(re);
    if (!m) {
      continue;
    }
    const star = m[1] ?? "";
    for (const target of targets) {
      const mapped = target.replace(/\*/g, star);
      const baseDir = path.join(repoRoot, ts.dir, ts.baseUrl);
      const abs = path.resolve(baseDir, mapped);
      const hit = tryResolveFile(abs);
      if (hit) {
        return repoRel(repoRoot, hit);
      }
    }
  }
  return null;
}

function readPackageEntry(dir: string): Record<string, unknown> | null {
  try {
    const text = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function resolvePackageExport(pkgDir: string, subpath: string): string | null {
  const pkg = readPackageEntry(pkgDir);
  if (!pkg) {
    return null;
  }
  const exports = pkg.exports as Record<string, unknown> | undefined;
  if (exports && typeof exports === "object") {
    const key = subpath ? `./${subpath}` : ".";
    const mapped = exports[key];
    if (typeof mapped === "string") {
      return tryResolveFile(path.join(pkgDir, mapped));
    }
    if (mapped && typeof mapped === "object" && typeof (mapped as { default?: string }).default === "string") {
      return tryResolveFile(path.join(pkgDir, (mapped as { default: string }).default));
    }
  }
  const main = pkg.main;
  if (!subpath && typeof main === "string") {
    return tryResolveFile(path.join(pkgDir, main));
  }
  const types = pkg.types;
  if (!subpath && typeof types === "string") {
    return tryResolveFile(path.join(pkgDir, types));
  }
  if (subpath) {
    const direct = tryResolveFile(path.join(pkgDir, subpath));
    if (direct) {
      return direct;
    }
    return tryResolveFile(path.join(pkgDir, "src", subpath));
  }
  const index = tryResolveFile(path.join(pkgDir, "index"));
  return index;
}

function resolveWorkspace(spec: string, ws: WorkspaceInfo, repoRoot: string): string | null {
  const parts = spec.split("/");
  const scoped = spec.startsWith("@");
  const pkgName = scoped ? `${parts[0]}/${parts[1]}` : parts[0];
  const sub = scoped ? parts.slice(2).join("/") : parts.slice(1).join("/");
  const pkgDirRel = ws.packages.get(pkgName);
  if (!pkgDirRel) {
    return null;
  }
  const pkgDir = path.join(repoRoot, pkgDirRel);
  const hit = resolvePackageExport(pkgDir, sub);
  return hit ? repoRel(repoRoot, hit) : null;
}

function barePackageName(spec: string): string {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split("/")[0];
}

export class ImportResolver {
  private readonly repoRoot: string;
  private readonly ws: WorkspaceInfo;
  private readonly dirListings = new Map<string, string[]>();
  private readonly memo = new Map<string, ResolveResult>();

  constructor(repoRoot: string, ws: WorkspaceInfo) {
    this.repoRoot = path.resolve(repoRoot);
    this.ws = ws;
  }

  resolveImport(fromFile: string, spec: string): ResolveResult {
    const key = `${fromFile}::${spec}`;
    const hit = this.memo.get(key);
    if (hit) {
      return hit;
    }

    const result = this.resolveImportInner(fromFile, spec);
    this.memo.set(key, result);
    return result;
  }

  private resolveImportInner(fromFile: string, spec: string): ResolveResult {
    if (spec.startsWith(".")) {
      const fromDir = path.dirname(path.join(this.repoRoot, fromFile));
      const abs = path.resolve(fromDir, spec);
      const resolved = tryResolveFile(abs);
      return {
        resolved: resolved ? repoRel(this.repoRoot, resolved) : null,
        external: null,
      };
    }

    const alias = resolvePathAlias(spec, fromFile, this.ws, this.repoRoot);
    if (alias) {
      return { resolved: alias, external: null };
    }

    const workspace = resolveWorkspace(spec, this.ws, this.repoRoot);
    if (workspace) {
      return { resolved: workspace, external: null };
    }

    const bare = barePackageName(spec);
    const builtinName = spec.replace(/^node:/, "").split("/")[0];
    if (BUILTINS.has(builtinName)) {
      return { resolved: null, external: `node:${builtinName}` };
    }
    if (!spec.startsWith(".") && !spec.startsWith("/")) {
      return { resolved: null, external: bare };
    }

    return { resolved: null, external: null };
  }
}