import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import ignore from "ignore";

const DEFAULT_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/coverage/**",
  "**/out/**",
  "**/.turbo/**",
  "**/*.d.ts",
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "**/__mocks__/**",
  "**/make-expected.cjs",
];

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

async function loadGitignore(repoRoot: string): Promise<ignore.Ignore> {
  const ig = ignore();
  try {
    const gitignorePath = path.join(repoRoot, ".gitignore");
    const text = await fs.readFile(gitignorePath, "utf8");
    ig.add(text);
  } catch {
    /* no root gitignore */
  }
  return ig;
}

function isGeneratedHead(text: string): boolean {
  const head = text.slice(0, 300);
  return head.includes("@generated") || head.includes("auto-generated");
}

export async function listSourceFiles(repoRoot: string): Promise<string[]> {
  const ig = await loadGitignore(repoRoot);
  const entries = await fg(["**/*.{ts,tsx,js,jsx,mjs,cjs}"], {
    cwd: repoRoot,
    absolute: true,
    dot: false,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: DEFAULT_IGNORE,
  });

  const rel: string[] = [];
  for (const abs of entries) {
    const relative = toPosix(path.relative(repoRoot, abs));
    if (ig.ignores(relative)) {
      continue;
    }
    let text: string;
    try {
      text = await fs.readFile(abs, "utf8");
    } catch {
      continue;
    }
    if (isGeneratedHead(text)) {
      continue;
    }
    rel.push(relative);
  }

  const rootPackage = path.join(repoRoot, "package.json");
  try {
    await fs.access(rootPackage);
    if (!rel.includes("package.json")) {
      rel.push("package.json");
    }
  } catch {
    /* no package.json */
  }

  return rel.sort();
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}