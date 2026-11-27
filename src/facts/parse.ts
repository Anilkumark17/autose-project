import { RouteFact as RouteFactSchema } from "../contracts/types.js";

type RouteFact = import("zod").infer<typeof RouteFactSchema>;
import { sha256Text } from "./discover.js";

export interface RawImport {
  spec: string;
  line: number;
}

export interface ParseResult {
  imports: RawImport[];
  exports: string[];
  routes: RouteFact[];
  lines: number;
  sha256: string;
  lang: "ts" | "js";
}

const ROUTE_RE =
  /(?:\b(app|router|[A-Za-z_][\w]*Router)\.(get|post|put|patch|delete|all|use))\s*\(\s*['"`]([^'"`]+)['"`]/gi;

const EXPORT_RE =
  /^\s*export\s+(?:default\s+|(?:const|let|var|function|async\s+function|class|type|interface)\s+)([\w$]+)/gm;

const CJS_EXPORT_RE = /^\s*(?:module\.exports\s*=|exports\.([\w$]+)\s*=)/gm;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === "\n") {
      line += 1;
    }
  }
  return line;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function loadPreProcess():
  Promise<((source: string, a?: boolean, b?: boolean) => { importedFiles: string[] }) | null> {
  try {
    const mod = await import("typescript");
    const ts = mod.default ?? mod;
    if (typeof (ts as { preProcessFile?: unknown }).preProcessFile === "function") {
      return (
        ts as unknown as {
          preProcessFile: (source: string, a?: boolean, b?: boolean) => { importedFiles: string[] };
        }
      ).preProcessFile;
    }
  } catch {
    /* use regex fallback */
  }
  return null;
}

let cachedPreProcess: Awaited<ReturnType<typeof loadPreProcess>> | undefined;

function collectSpecsWithPreProcess(text: string): string[] {
  const specs = new Set<string>();
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[^'";]+\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  if (cachedPreProcess) {
    for (const spec of cachedPreProcess(text, true, true).importedFiles) {
      specs.add(spec);
    }
    if (specs.size) {
      return [...specs];
    }
  }
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      specs.add(m[1]);
    }
  }
  return [...specs];
}

export async function initParseCompat(): Promise<void> {
  if (cachedPreProcess === undefined) {
    cachedPreProcess = await loadPreProcess();
  }
}

function lineForSpec(text: string, spec: string): number {
  const patterns = [
    new RegExp(`require\\s*\\(\\s*['"\`]${escapeRegExp(spec)}['"\`]\\s*\\)`),
    new RegExp(`from\\s*['"\`]${escapeRegExp(spec)}['"\`]`),
    new RegExp(`import\\s*\\(\\s*['"\`]${escapeRegExp(spec)}['"\`]\\s*\\)`),
    new RegExp(`import\\s+['"\`]${escapeRegExp(spec)}['"\`]`),
  ];
  let best = Number.POSITIVE_INFINITY;
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.index != null) {
      best = Math.min(best, lineAt(text, m.index));
    }
  }
  return Number.isFinite(best) ? best : 1;
}

export function parseFile(filePath: string, text: string): ParseResult {
  const lang: "ts" | "js" = /\.(?:tsx?|mts|cts)$/i.test(filePath) ? "ts" : "js";
  const specs = collectSpecsWithPreProcess(text);
  const imports: RawImport[] = specs.map((spec) => ({
    spec,
    line: lineForSpec(text, spec),
  }));

  const exports: string[] = [];
  let m: RegExpExecArray | null;
  EXPORT_RE.lastIndex = 0;
  while ((m = EXPORT_RE.exec(text)) !== null) {
    if (m[1]) {
      exports.push(m[1]);
    }
  }
  CJS_EXPORT_RE.lastIndex = 0;
  while ((m = CJS_EXPORT_RE.exec(text)) !== null) {
    if (m[1]) {
      exports.push(m[1]);
    } else {
      exports.push("default");
    }
  }

  const routes: RouteFact[] = [];
  ROUTE_RE.lastIndex = 0;
  while ((m = ROUTE_RE.exec(text)) !== null) {
    const target = m[1];
    const method = m[2].toLowerCase();
    if (method === "use" && target === "app") {
      continue;
    }
    routes.push({
      method: m[2].toUpperCase(),
      path: m[3],
      line: lineAt(text, m.index),
    });
  }

  const lines = text.split(/\r?\n/).length;
  return {
    imports,
    exports: [...new Set(exports)],
    routes,
    lines,
    sha256: sha256Text(text),
    lang,
  };
}