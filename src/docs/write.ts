import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { crossEdges, observe } from "../bootstrap/rules.js";
import { readCards, type Gateway } from "../bootstrap/store.js";
import { buildFacts } from "../facts/build-facts.js";
import { architectureSections } from "./architecture.js";
import { ARCHITECTURE_DOC, loadMap, makeContext } from "./context.js";
import { assignByGlobs, readDocFile, readDocs, saveMap } from "./read-back.js";
import { applySections } from "./sections.js";
import { fixProvider, renderSubsystem, type RenderedFile } from "./subsystem.js";

export interface WriteResult {
  written: string[];
  unchanged: string[];
  /** Uncached gateway requests that succeeded. */
  llmCalls: number;
  ms: number;
}

export interface WriteDeps {
  gateway: Gateway;
  onProgress?: (done: number, total: number) => void;
}

async function writeText(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function writeDocs(repoRoot: string, deps: WriteDeps): Promise<WriteResult> {
  const startedAt = Date.now();
  const root = path.resolve(repoRoot);
  let llmCalls = 0;
  const gateway: Gateway = {
    ask: async (input) => {
      const result = await deps.gateway.ask(input);
      if (!result.cached) {
        llmCalls += 1;
      }
      return result;
    },
  };

  // User edits are folded into subsystems.json before anything is rendered.
  await readDocs(root);
  const map = (await loadMap(root))!;
  const { facts } = await buildFacts(root);
  const cards = await readCards(root);
  for (const fact of facts) {
    if (!map.fileToSubsystem[fact.path] || !cards.has(fact.path)) {
      const owners = assignByGlobs(fact.path, map.subsystems);
      if (!cards.has(fact.path) || owners.length !== 1) {
        throw new Error(`${fact.path} is new since the last plan. Run POST /bootstrap/plan.`);
      }
      map.fileToSubsystem[fact.path] = owners[0];
    }
  }
  const present = new Set(facts.map((f) => f.path));
  for (const file of [...cards.keys()]) {
    if (!present.has(file)) {
      cards.delete(file);
      delete map.fileToSubsystem[file];
    }
  }
  const observedDeps = observe(crossEdges(facts, map.fileToSubsystem));
  if (JSON.stringify(observedDeps) !== JSON.stringify(map.observedDeps)) {
    map.observedDeps = observedDeps;
    await saveMap(root, map);
  }

  const ctx = await makeContext(root, map, facts, cards, gateway);
  const read = (doc: string) => readDocFile(root, doc);
  const fixes = fixProvider(ctx);
  const total = map.subsystems.length + 1;
  let done = 0;
  const step = <T>(value: T) => {
    deps.onProgress?.((done += 1), total);
    return value;
  };

  // Everything is rendered before anything is written, so a failed model call changes no file.
  const results = await Promise.allSettled([
    read(ARCHITECTURE_DOC)
      .then((existing) =>
        applySections(existing, `${ctx.systemName} architecture`, architectureSections(ctx))
      )
      .then((content): RenderedFile[] => step([{ path: ARCHITECTURE_DOC, content }])),
    ...map.subsystems.map((s) => renderSubsystem(ctx, s, fixes, read).then(step)),
  ]);
  const files = results.flatMap((result) => {
    if (result.status === "rejected") {
      throw result.reason;
    }
    return result.value;
  });

  const written: string[] = [];
  const unchanged: string[] = [];
  for (const file of files) {
    if (file.content === null) {
      await fs.rm(path.join(root, file.path), { force: true });
      written.push(file.path);
    } else if ((await read(file.path)) === file.content) {
      unchanged.push(file.path);
    } else {
      await writeText(path.join(root, file.path), file.content);
      written.push(file.path);
    }
  }
  return {
    written: written.sort(),
    unchanged: unchanged.sort(),
    llmCalls,
    ms: Date.now() - startedAt,
  };
}
