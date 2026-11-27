import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expandCandidates, ImportResolver } from "../../src/facts/resolve.js";
import { loadWorkspace } from "../../src/facts/workspace.js";

const roots: string[] = [];

function makeRepo(structure: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gk-resolve-"));
  roots.push(root);
  const fileIndex = new Set<string>();
  for (const [rel, content] of Object.entries(structure)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
    fileIndex.add(rel.replace(/\\/g, "/"));
  }
  return root;
}

function resolverFor(root: string, structure: Record<string, string>): ImportResolver {
  const fileIndex = new Set(Object.keys(structure).map((k) => k.replace(/\\/g, "/")));
  const ws = loadWorkspace(root);
  return new ImportResolver(ws, fileIndex);
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("ImportResolver", () => {
  it("resolves relatives, index files, .js to .ts, and .d.ts", () => {
    const structure = {
      "src/a.ts": "export default 1;\n",
      "src/b.ts": "export default 1;\n",
      "src/dir/index.js": "module.exports = {};",
      "src/use.js": "const x = require('./dir');\n",
      "src/types.d.ts": "export type T = 1;\n",
      "src/view.ts": 'import { T } from "./types";\n',
      "package.json": JSON.stringify({ name: "x" }),
    };
    const root = makeRepo(structure);
    const resolver = resolverFor(root, structure);
    expect(resolver.resolveImport("src/a.ts", "./b.js").resolved).toBe("src/b.ts");
    expect(resolver.resolveImport("src/use.js", "./dir").resolved).toBe("src/dir/index.js");
    expect(resolver.resolveImport("src/view.ts", "./types").resolved).toBe("src/types.d.ts");
  });

  it("resolves tsconfig path aliases and workspace packages", () => {
    const structure = {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@util/*": ["utils/*"] } },
      }),
      "utils/foo.ts": "export const foo = 1;\n",
      "apps/web/package.json": JSON.stringify({ name: "@acme/web", exports: { ".": "./src/index.ts", "./feature": "./src/feature.ts" } }),
      "apps/web/src/index.ts": "export {};\n",
      "apps/web/src/feature.ts": "export {};\n",
      "apps/web/src/page.ts": "import util from '@util/foo';\nimport web from '@acme/web/feature';\n",
      "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }),
    };
    const root = makeRepo(structure);
    const resolver = resolverFor(root, structure);
    expect(resolver.resolveImport("apps/web/src/page.ts", "@util/foo").resolved).toBe("utils/foo.ts");
    expect(resolver.resolveImport("apps/web/src/page.ts", "@acme/web/feature").resolved).toBe(
      "apps/web/src/feature.ts"
    );
  });

  it("maps scoped bare packages and node built-ins", () => {
    const structure = {
      "src/x.js": "const fs = require('fs');\n",
      "package.json": JSON.stringify({ name: "x" }),
    };
    const root = makeRepo(structure);
    const resolver = resolverFor(root, structure);
    expect(resolver.resolveImport("src/x.js", "fs").external).toBe("node:fs");
    expect(resolver.resolveImport("src/x.js", "@scope/pkg").external).toBe("@scope/pkg");
  });

  it("performs no fs sync calls during resolveImport", () => {
    const structure = {
      "src/a.js": "const b = require('./b');\n",
      "src/b.js": "module.exports = {};\n",
      "package.json": JSON.stringify({ name: "x" }),
    };
    const root = makeRepo(structure);
    const resolver = resolverFor(root, structure);
    const statSpy = vi.spyOn(fs, "statSync");
    const existsSpy = vi.spyOn(fs, "existsSync");
    const readSpy = vi.spyOn(fs, "readFileSync");
    resolver.resolveImport("src/a.js", "./b");
    resolver.resolveImport("src/a.js", "./missing");
    expect(statSpy).not.toHaveBeenCalled();
    expect(existsSpy).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
    statSpy.mockRestore();
    existsSpy.mockRestore();
    readSpy.mockRestore();
  });

  it("expandCandidates includes d.ts and index variants", () => {
    const hits = expandCandidates("pkg/types");
    expect(hits).toContain("pkg/types.d.ts");
    expect(hits).toContain("pkg/types/index.ts");
  });
});