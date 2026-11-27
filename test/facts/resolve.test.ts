import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ImportResolver } from "../../src/facts/resolve.js";
import { loadWorkspace } from "../../src/facts/workspace.js";

const roots: string[] = [];

function makeRepo(structure: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gk-resolve-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(structure)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("ImportResolver", () => {
  it("resolves relatives, index files, and .js to .ts", () => {
    const root = makeRepo({
      "src/a.ts": "import b from './b.js';\n",
      "src/b.ts": "export default 1;\n",
      "src/dir/index.js": "module.exports = {};",
      "src/use.js": "const x = require('./dir');\n",
    });
    const ws = loadWorkspace(root);
    const resolver = new ImportResolver(root, ws);
    expect(resolver.resolveImport("src/a.ts", "./b.js").resolved).toBe("src/b.ts");
    expect(resolver.resolveImport("src/use.js", "./dir").resolved).toBe("src/dir/index.js");
  });

  it("resolves tsconfig path aliases and workspace packages", () => {
    const root = makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@util/*": ["utils/*"] } },
      }),
      "utils/foo.ts": "export const foo = 1;\n",
      "apps/web/package.json": JSON.stringify({ name: "@acme/web", exports: { ".": "./src/index.ts" } }),
      "apps/web/src/index.ts": "export {};\n",
      "apps/web/src/page.ts": "import util from '@util/foo';\nimport web from '@acme/web/feature';\n",
      "apps/web/src/feature.ts": "export {};\n",
      "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }),
    });
    const ws = loadWorkspace(root);
    const resolver = new ImportResolver(root, ws);
    expect(resolver.resolveImport("apps/web/src/page.ts", "@util/foo").resolved).toBe("utils/foo.ts");
    expect(resolver.resolveImport("apps/web/src/page.ts", "@acme/web/feature").resolved).toBe(
      "apps/web/src/feature.ts"
    );
  });

  it("maps scoped bare packages and node built-ins", () => {
    const root = makeRepo({
      "src/x.js": "const fs = require('fs');\n",
      "package.json": JSON.stringify({ name: "x" }),
    });
    const ws = loadWorkspace(root);
    const resolver = new ImportResolver(root, ws);
    expect(resolver.resolveImport("src/x.js", "fs").external).toBe("node:fs");
    expect(resolver.resolveImport("src/x.js", "@scope/pkg").external).toBe("@scope/pkg");
  });
});