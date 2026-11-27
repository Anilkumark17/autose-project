import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runPlan } from "../../src/bootstrap/run.js";
import { subsystemsPath, type SubsystemMap } from "../../src/bootstrap/store.js";
import { readDocs } from "../../src/docs/read-back.js";
import { resolveDoc } from "../../src/docs/routes.js";
import { applySections, findSection, parse, render } from "../../src/docs/sections.js";
import { writeDocs } from "../../src/docs/write.js";
import { fakeGateway } from "./fake-gateway.js";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "shop-api"
);
const roots: string[] = [];
const remove = (dir: string) =>
  fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

async function copy(from: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gk-docs-"));
  roots.push(dir);
  await fs.cp(from, dir, { recursive: true });
  return dir;
}

/** shop-api source with a plan and docs, built once and copied for each test. */
let built: string;
beforeAll(async () => {
  const source = await fs.mkdtemp(path.join(os.tmpdir(), "gk-docs-base-"));
  built = source;
  await fs.cp(fixture, source, {
    recursive: true,
    filter: (p) => !/gatekeeper$/.test(p),
  });
  await runPlan(source, { gateway: fakeGateway().gateway });
  await writeDocs(source, { gateway: fakeGateway().gateway });
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map(remove));
});
afterAll(() => remove(built));

const readText = (root: string, file: string) => fs.readFile(path.join(root, file), "utf8");
const readMap = async (root: string): Promise<SubsystemMap> =>
  JSON.parse(await fs.readFile(subsystemsPath(root), "utf8"));
const readme = (id: string) => `gatekeeper/systems/${id}/README.md`;
const ARCH = "gatekeeper/ARCHITECTURE.md";

async function replace(root: string, file: string, from: string | RegExp, to: string) {
  const text = await readText(root, file);
  const next = text.replace(from, to);
  expect(next).not.toBe(text);
  await fs.writeFile(path.join(root, file), next);
}

const body = async (root: string, file: string, name: string) =>
  findSection(parse(await readText(root, file)), name)!.body;

async function allDocs(root: string): Promise<Record<string, string>> {
  const names = (await fs.readdir(path.join(root, "gatekeeper"), { recursive: true }))
    .map(String)
    .filter((f) => f.endsWith(".md"))
    .sort();
  return Object.fromEntries(
    await Promise.all(
      names.map(async (n) => [n, await readText(root, `gatekeeper/${n}`)] as const)
    )
  );
}

describe("shop-api plan", () => {
  it("puts the entry files in app and leaves shared without feature dependencies", async () => {
    const map = await readMap(built);
    const files = (id: string) =>
      Object.keys(map.fileToSubsystem).filter((f) => map.fileToSubsystem[f] === id);
    const allowed = (id: string) => map.subsystems.find((s) => s.id === id)!.allowedDeps;

    expect(files("app")).toEqual(["src/app.js", "src/server.js"]);
    expect(map.subsystems.find((s) => s.id === "app")!.name).toBe("Application entry");
    expect(allowed("app")).toEqual(["auth", "chat", "notify", "orders", "payment", "shared"]);
    expect(allowed("shared")).toEqual([]);
    expect(map.observedDeps.orders.payment.count).toBe(2);
    expect(map.observedDeps.orders.payment.evidence[0]).toHaveProperty("line");
  });

  it("flags P2, P3 and P4 at the oracle lines and shows P1 as not allowed", async () => {
    const map = await readMap(built);
    const oracle = JSON.parse(await fs.readFile(path.join(fixture, "expected.json"), "utf8"));
    // planted.line is the comment; the matching edge holds the import line.
    const planted = (id: string, file?: string) => {
      const p = oracle.planted.find(
        (x: { id: string; file: string }) => x.id === id && (!file || x.file === file)
      );
      const edge = oracle.internalEdges.find(
        (e: { from: string; to: string }) => e.from === p.file && e.to === p.target
      );
      return { file: p.file, line: edge.line, to: p.target };
    };
    const flag = (rule: string, from: string, to: string) =>
      map.flagged.find((f) => f.rule === rule && f.from === from && f.to === to)?.evidence;

    expect(flag("R2", "payment", "orders")).toContainEqual(
      planted("P2", "src/modules/payment/payment.service.js")
    );
    expect(flag("R3", "chat", "auth")).toContainEqual(planted("P3"));
    expect(flag("R1", "shared", "payment")).toContainEqual(planted("P4"));

    const p1 = planted("P1");
    const row = (await body(built, readme("orders"), "dependencies"))
      .split("\n")
      .find((l) => l.includes(`${p1.file}#L${p1.line})`) && l.includes(p1.to));
    expect(row).toMatch(/\| not allowed \|$/);
  });
});

describe("writeDocs", () => {
  it("creates ARCHITECTURE.md and 7 READMEs with flowchart diagrams", async () => {
    const docs = await allDocs(built);
    const names = Object.keys(docs).map((n) => n.replace(/\\/g, "/"));
    expect(names).toContain("ARCHITECTURE.md");
    expect(names.filter((n) => n.endsWith("README.md"))).toHaveLength(7);
    const blocks = Object.values(docs).flatMap((d) => [...d.matchAll(/```mermaid\n(.*)/g)]);
    expect(blocks).toHaveLength(9);
    for (const [, first] of blocks) {
      expect(first).toMatch(/^flowchart /);
    }
    expect(docs["ARCHITECTURE.md"]).toContain("../src/modules/chat/chat.service.js#L4");
    expect(await body(built, readme("orders"), "c4-component")).toMatch(/linkStyle [\d,]+ stroke:red/);
    expect(await body(built, readme("payment"), "backlog")).toContain("**HIGH** R2: payment → orders");
  });

  it("writes nothing and calls no model on a rerun", async () => {
    const root = await copy(built);
    const before = await allDocs(root);
    const fake = fakeGateway();

    const result = await writeDocs(root, { gateway: fake.gateway });

    expect(result.written).toEqual([]);
    expect(result.unchanged).toHaveLength(8);
    expect(fake.calls).toEqual([]);
    expect(await allDocs(root)).toEqual(before);
  });

  it("keeps user edits and syncs them into subsystems.json", async () => {
    const root = await copy(built);
    await replace(root, readme("payment"), "## Purpose\n\nOwns payment", "## Purpose\n\nTakes money.");
    // Let chat depend on notify.
    const rules = await body(root, ARCH, "dependency-rules");
    const header = rules.split("\n").find((l) => l.startsWith("| from / to"))!;
    const column = header.split("|").map((c) => c.trim()).indexOf("notify");
    const row = rules.split("\n").find((l) => l.startsWith("| chat |"))!;
    const cells = row.split("|");
    cells[column] = " yes ";
    await replace(root, ARCH, row, cells.join("|"));

    const synced = await readDocs(root);
    await writeDocs(root, { gateway: fakeGateway().gateway });

    expect(synced.changed.map((c) => [c.id, c.field])).toEqual([
      ["chat", "allowedDeps"],
      ["payment", "purpose"],
    ]);
    const map = await readMap(root);
    expect(map.subsystems.find((s) => s.id === "payment")!.purpose).toBe("Takes money.");
    expect(map.subsystems.find((s) => s.id === "chat")!.allowedDeps).toContain("notify");
    expect(await readText(root, readme("payment"))).toContain("Takes money.");
    expect(await body(root, ARCH, "dependency-rules")).toContain(cells.join("|"));
    expect(await body(root, readme("chat"), "dependencies")).toMatch(/Allowed:\*\* .*notify/);
    expect((await readDocs(root)).changed).toEqual([]);
    expect(synced.nfrs.payment.modularity).toContain("payment");
  });

  it("applies a purpose and glob edited in the subsystem map", async () => {
    const root = await copy(built);
    await replace(root, ARCH, "| Owns notify |", "| Sends mail. |");
    await replace(root, ARCH, "`src/modules/notify/**`", "`src/modules/notify/**`, `src/shared/redis.js`");

    const synced = await readDocs(root);

    expect(synced.changed.map((c) => c.field).sort()).toEqual(["globs", "purpose"]);
    expect((await readMap(root)).fileToSubsystem["src/shared/redis.js"]).toBe("notify");
  });

  it("restores user edits after subsystems.json is rebuilt", async () => {
    const root = await copy(built);
    await replace(root, readme("auth"), "## Purpose\n\nOwns auth", "## Purpose\n\nSigns people in.");
    await fs.rm(subsystemsPath(root));
    await runPlan(root, { gateway: fakeGateway().gateway });

    await writeDocs(root, { gateway: fakeGateway().gateway });

    const map = await readMap(root);
    expect(map.subsystems.find((s) => s.id === "auth")!.purpose).toBe("Signs people in.");
  });

  it("leaves an unchanged gk section and every user section alone", async () => {
    const root = await copy(built);
    // A hand edit inside a gk section survives while its inputs are unchanged.
    await replace(root, ARCH, "## Summary", "## Summary (hand edit)");
    await replace(root, readme("auth"), "## Quality requirements", "## Our quality bar");
    await replace(root, readme("auth"), "# auth", "# auth\n\nHand-written intro.");
    await fs.appendFile(
      path.join(root, readme("auth")),
      "\n<!-- gk:section runbook owner=user hash=000000000000 -->\nMine.\n<!-- gk:end runbook -->\n"
    );
    const edited = await readText(root, readme("auth"));
    // A code change that alters auth's inputs rewrites only its gk sections.
    await fs.appendFile(
      path.join(root, "src/modules/auth/auth.controller.js"),
      '\nrequire("../../shared/redis");\n'
    );
    await runPlan(root, { gateway: fakeGateway().gateway });

    const result = await writeDocs(root, { gateway: fakeGateway().gateway });

    expect(await body(root, ARCH, "summary")).toContain("hand edit");
    const after = await readText(root, readme("auth"));
    expect(result.written).toContain(readme("auth"));
    for (const name of ["purpose", "nfrs", "decisions", "runbook"]) {
      expect(findSection(parse(after), name)!.raw).toBe(findSection(parse(edited), name)!.raw);
    }
    expect(after).toContain("Hand-written intro.");
    expect(await body(root, readme("auth"), "dependencies")).toContain("src/shared/redis.js");
  });

  it("moves components to components.md above 300 lines", async () => {
    const root = await copy(built);
    await replace(root, readme("auth"), "# auth", `# auth\n${"\nnote".repeat(200)}`);
    await Promise.all(
      Array.from({ length: 70 }, (_, i) =>
        fs.writeFile(path.join(root, `src/modules/auth/extra${i}.js`), `module.exports = ${i};\n`)
      )
    );
    const fake = fakeGateway();
    await runPlan(root, { gateway: fake.gateway });

    await writeDocs(root, { gateway: fake.gateway });

    const main = await readText(root, readme("auth"));
    expect(main).toContain("[components.md](components.md)");
    expect(await readText(root, "gatekeeper/systems/auth/components.md")).toContain("src/modules/auth/extra0.js");
    expect((await writeDocs(root, { gateway: fake.gateway })).written).toEqual([]);
  });
});

describe("sections", () => {
  const spec = (input: string, text: string) => [
    { name: "a", owner: "gk" as const, input, body: () => text },
  ];

  it("rewrites a gk section only when its input changes, keeping CRLF and outer text", async () => {
    const first = (await applySections(undefined, "T", spec("1", "one"))).replace(/\n/g, "\r\n");
    const outer = `intro\r\n${first}outro\r\n`;

    expect(await applySections(outer, "T", spec("1", "two"))).toBe(outer);
    const changed = await applySections(outer, "T", spec("2", "two\nlines"));
    expect(changed).toContain("two\r\nlines\r\n<!-- gk:end a -->");
    expect(changed.startsWith("intro\r\n# T")).toBe(true);
    expect(changed.endsWith("outro\r\n")).toBe(true);
    expect(render(parse(changed))).toBe(changed);
  });

  it("refuses a document with a broken marker", () => {
    expect(() => parse("<!-- gk:section a owner=user hash=000000000000 -->\ntext")).toThrow(
      "Malformed"
    );
  });
});

describe("resolveDoc", () => {
  it("serves only Markdown inside gatekeeper/", () => {
    expect(resolveDoc(built, ARCH)).toBeTruthy();
    expect(resolveDoc(built, "ARCHITECTURE.md")).toBeTruthy();
    for (const bad of ["../package.json", "gatekeeper/../../x.md", "systems", subsystemsPath(built)]) {
      expect(resolveDoc(built, bad)).toBeUndefined();
    }
  });
});
