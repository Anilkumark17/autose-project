import fs from "node:fs";
import path from "node:path";
import fg from "fast-glob";

export interface TsConfigInfo {
  dir: string;
  baseUrl: string;
  paths: Record<string, string[]>;
}

export interface PackageMeta {
  name: string;
  dir: string;
  main?: string;
  types?: string;
  exports: Record<string, string>;
}

export interface WorkspaceInfo {
  packages: Map<string, string>;
  packageMeta: Map<string, PackageMeta>;
  tsconfigs: TsConfigInfo[];
}

const TSCONFIG_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/coverage/**",
  "**/out/**",
  "**/.turbo/**",
];

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function stripJsonc(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/,(\s*[}\]])/g, "$1");
}

function parseJsonFile(abs: string): Record<string, unknown> | null {
  try {
    return JSON.parse(stripJsonc(fs.readFileSync(abs, "utf8"))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function flattenExports(raw: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") {
    return out;
  }
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === "string") {
      out[key] = val;
    } else if (val && typeof val === "object") {
      const def = (val as { default?: string; types?: string }).default;
      const types = (val as { types?: string }).types;
      if (typeof def === "string") {
        out[key] = def;
      } else if (typeof types === "string") {
        out[key] = types;
      }
    }
  }
  return out;
}

function loadPackageMeta(absDir: string, repoRoot: string): PackageMeta | null {
  const pkg = parseJsonFile(path.join(absDir, "package.json"));
  if (!pkg || typeof pkg.name !== "string") {
    return null;
  }
  return {
    name: pkg.name,
    dir: toPosix(path.relative(repoRoot, absDir)),
    main: typeof pkg.main === "string" ? pkg.main : undefined,
    types: typeof pkg.types === "string" ? pkg.types : undefined,
    exports: flattenExports(pkg.exports as Record<string, unknown> | undefined),
  };
}

function mergeCompilerOptions(base: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...base, ...next };
  if (base.paths || next.paths) {
    merged.paths = { ...(base.paths as object), ...(next.paths as object) };
  }
  return merged;
}

function loadTsConfigChain(abs: string, seen = new Set<string>()): { baseUrl: string; paths: Record<string, string[]> } {
  if (seen.has(abs)) {
    return { baseUrl: ".", paths: {} };
  }
  seen.add(abs);
  const raw = parseJsonFile(abs);
  if (!raw) {
    return { baseUrl: ".", paths: {} };
  }
  let compiler: Record<string, unknown> = (raw.compilerOptions as Record<string, unknown>) ?? {};
  const extendsVal = raw.extends;
  if (typeof extendsVal === "string" && !extendsVal.includes("node_modules")) {
    const parent = path.resolve(path.dirname(abs), extendsVal);
    const parentAbs = fs.existsSync(parent) ? parent : `${parent}.json`;
    if (fs.existsSync(parentAbs)) {
      const inherited = loadTsConfigChain(parentAbs, seen);
      compiler = mergeCompilerOptions(
        { baseUrl: inherited.baseUrl, paths: inherited.paths },
        compiler
      );
    }
  }
  const baseUrl = typeof compiler.baseUrl === "string" ? compiler.baseUrl : ".";
  const paths =
    compiler.paths && typeof compiler.paths === "object"
      ? (compiler.paths as Record<string, string[]>)
      : {};
  return { baseUrl, paths };
}

function expandWorkspaceGlobs(repoRoot: string, patterns: string[]): string[] {
  const dirs: string[] = [];
  for (const pattern of patterns) {
    const matches = fg.sync(pattern, {
      cwd: repoRoot,
      absolute: true,
      onlyDirectories: true,
      suppressErrors: true,
      ignore: TSCONFIG_IGNORE,
    });
    dirs.push(...matches);
  }
  return dirs;
}

function registerPackageDir(
  packages: Map<string, string>,
  packageMeta: Map<string, PackageMeta>,
  absDir: string,
  repoRoot: string
): void {
  const meta = loadPackageMeta(absDir, repoRoot);
  if (!meta) {
    return;
  }
  packages.set(meta.name, meta.dir);
  packageMeta.set(meta.name, meta);
}

export function loadWorkspace(repoRoot: string): WorkspaceInfo {
  const packages = new Map<string, string>();
  const packageMeta = new Map<string, PackageMeta>();

  const rootPkg = parseJsonFile(path.join(repoRoot, "package.json"));
  if (rootPkg) {
    registerPackageDir(packages, packageMeta, repoRoot, repoRoot);
    const workspaces = rootPkg.workspaces;
    if (Array.isArray(workspaces)) {
      for (const dir of expandWorkspaceGlobs(repoRoot, workspaces as string[])) {
        registerPackageDir(packages, packageMeta, dir, repoRoot);
      }
    } else if (workspaces && typeof workspaces === "object" && Array.isArray((workspaces as { packages?: string[] }).packages)) {
      for (const dir of expandWorkspaceGlobs(repoRoot, (workspaces as { packages: string[] }).packages)) {
        registerPackageDir(packages, packageMeta, dir, repoRoot);
      }
    }
  }

  const pnpmPath = path.join(repoRoot, "pnpm-workspace.yaml");
  if (fs.existsSync(pnpmPath)) {
    const text = fs.readFileSync(pnpmPath, "utf8");
    const globs = [...text.matchAll(/^\s*-\s*['"]?([^'"\n]+)['"]?\s*$/gm)].map((m) => m[1].trim());
    for (const dir of expandWorkspaceGlobs(repoRoot, globs)) {
      registerPackageDir(packages, packageMeta, dir, repoRoot);
    }
  }

  const tsconfigFiles = fg.sync("**/tsconfig.json", {
    cwd: repoRoot,
    absolute: true,
    ignore: TSCONFIG_IGNORE,
  });

  const tsconfigs: TsConfigInfo[] = [];
  for (const abs of tsconfigFiles) {
    const chain = loadTsConfigChain(abs);
    tsconfigs.push({
      dir: toPosix(path.dirname(path.relative(repoRoot, abs)) || "."),
      baseUrl: chain.baseUrl,
      paths: chain.paths,
    });
  }

  return { packages, packageMeta, tsconfigs };
}