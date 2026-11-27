import { readFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { FileFact as FileFactSchema } from "../contracts/types.js";
import { parseFile } from "./parse.js";

export interface WorkerRequest {
  repoRoot: string;
  paths: string[];
  validateAll: boolean;
  pool?: boolean;
}

export interface WorkerParsed {
  path: string;
  parsed?: ReturnType<typeof parseFile>;
  text?: string;
  skipped?: boolean;
}

function processPaths(repoRoot: string, paths: string[], validateAll: boolean): WorkerParsed[] {
  const results: WorkerParsed[] = [];
  for (const rel of paths) {
    const abs = path.join(repoRoot, rel);
    try {
      const buf = readFileSync(abs);
      if (buf.includes(0)) {
        results.push({ path: rel, skipped: true });
        continue;
      }
      const text = buf.toString("utf8");
      const parsed = parseFile(rel, text);
      if (validateAll) {
        FileFactSchema.parse({
          path: rel,
          lang: parsed.lang,
          sha256: parsed.sha256,
          lines: parsed.lines,
          imports: [],
          exports: parsed.exports,
          routes: parsed.routes,
          externals: [],
        });
      }
      const includeText = /\/app\.(t|j)sx?$/.test(rel);
      results.push({ path: rel, parsed, text: includeText ? text : undefined });
    } catch {
      results.push({ path: rel, skipped: true });
    }
  }
  return results;
}

const input = workerData as WorkerRequest;

if (input.pool && parentPort) {
  parentPort.on("message", (paths: string[]) => {
    parentPort!.postMessage(processPaths(input.repoRoot, paths, input.validateAll));
  });
} else {
  parentPort?.postMessage(processPaths(input.repoRoot, input.paths, input.validateAll));
}