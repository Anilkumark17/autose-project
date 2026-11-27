import fs from "node:fs/promises";
import path from "node:path";
import type { FileFact } from "../contracts/types.js";

const ENTRY_PATTERNS = [
  /\bexpress\s*\(\s*\)/,
  /\bapp\.listen\s*\(/,
  /\bhttp\.createServer\s*\(/,
  // app.use('/path', router): a bare identifier, so express.static(...) does not match
  /\bapp\.use\s*\(\s*(['"`])\/[^'"`]*\1\s*,\s*[A-Za-z_$][\w$]*\s*\)/,
];
const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

async function packageMain(repoRoot: string): Promise<string | undefined> {
  try {
    const { main } = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
    return typeof main === "string" ? path.posix.normalize(main) : undefined;
  } catch {
    return undefined;
  }
}

/** Files that start the application: they create or serve it, or mount its routers. */
export async function findEntryFiles(repoRoot: string, facts: FileFact[]): Promise<Set<string>> {
  const main = await packageMain(repoRoot);
  const entries = new Set<string>();
  for (const { path: file } of facts) {
    if (file === "package.json" || TEST_FILE.test(file)) {
      continue;
    }
    if (file === main) {
      entries.add(file);
      continue;
    }
    const text = stripComments(await fs.readFile(path.join(repoRoot, file), "utf8"));
    if (ENTRY_PATTERNS.some((pattern) => pattern.test(text))) {
      entries.add(file);
    }
  }
  return entries;
}
