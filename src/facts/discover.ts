import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import ignore from "ignore";

const INDEX_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/coverage/**",
  "**/out/**",
  "**/.turbo/**",
];

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) {
        break;
      }
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

function isSourceIgnored(relative: string): boolean {
  if (relative.includes("/__tests__/") || relative.includes("/__mocks__/")) {
    return true;
  }
  if (relative.endsWith("make-expected.cjs")) {
    return true;
  }
  return /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(relative);
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

async function loadGitignore(repoRoot: string): Promise<ignore.Ignore> {
  const ig = ignore();
  try {
    const text = await fs.readFile(path.join(repoRoot, ".gitignore"), "utf8");
    ig.add(text);
  } catch {
    /* no root gitignore */
  }
  return ig;
}

async function headLooksGenerated(absPath: string): Promise<boolean> {
  const handle = await fs.open(absPath, "r");
  try {
    const buf = Buffer.alloc(300);
    const { bytesRead } = await handle.read(buf, 0, 300, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8");
    return head.includes("@generated") || head.includes("auto-generated");
  } finally {
    await handle.close();
  }
}

export interface RepositoryScan {
  fileIndex: Set<string>;
  sourceFiles: string[];
}

export async function scanRepository(repoRoot: string): Promise<RepositoryScan> {
  const ig = await loadGitignore(repoRoot);
  const entries = await fg(
    ["**/*.{ts,tsx,js,jsx,mjs,cjs}", "**/*.d.ts", "**/*.json", "**/*.{css,scss}"],
    {
    cwd: repoRoot,
    absolute: true,
    dot: false,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: INDEX_IGNORE,
  });

  const fileIndex = new Set<string>();
  const codePaths: string[] = [];

  for (const abs of entries) {
    const relative = toPosix(path.relative(repoRoot, abs));
    if (ig.ignores(relative)) {
      continue;
    }
    fileIndex.add(relative);
    if (/\.(?:d\.ts|json|css|scss)$/i.test(relative)) {
      continue;
    }
    codePaths.push(abs);
  }

  const sourceFiles: string[] = [];
  const generatedFlags = await mapConcurrent(codePaths, 64, async (abs) => {
    try {
      return await headLooksGenerated(abs);
    } catch {
      return true;
    }
  });
  for (let i = 0; i < codePaths.length; i += 1) {
    const abs = codePaths[i];
    const relative = toPosix(path.relative(repoRoot, abs));
    if (isSourceIgnored(relative) || generatedFlags[i]) {
      continue;
    }
    sourceFiles.push(relative);
  }

  const rootPackage = path.join(repoRoot, "package.json");
  try {
    await fs.access(rootPackage);
    fileIndex.add("package.json");
    if (!sourceFiles.includes("package.json")) {
      sourceFiles.push("package.json");
    }
  } catch {
    /* no package.json */
  }

  sourceFiles.sort();
  return { fileIndex, sourceFiles };
}

export async function listSourceFiles(repoRoot: string): Promise<string[]> {
  return (await scanRepository(repoRoot)).sourceFiles;
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}