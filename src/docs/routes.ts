import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { z } from "zod";
import type { BackgroundRuns } from "../bootstrap/routes.js";
import { runPlan, type Progress } from "../bootstrap/run.js";
import type { Gateway } from "../bootstrap/store.js";
import { loadMap } from "./context.js";
import { readDocs } from "./read-back.js";
import { writeDocs } from "./write.js";

const Body = z.object({ repoRoot: z.string().min(1) });

function repoDirectory(value: unknown): string | undefined {
  const parsed = Body.safeParse(value);
  const root = parsed.success ? path.resolve(parsed.data.repoRoot) : undefined;
  return root && fs.statSync(root, { throwIfNoEntry: false })?.isDirectory() ? root : undefined;
}

/** The real path of a Markdown file inside <repo>/gatekeeper, or undefined. */
export function resolveDoc(repoRoot: string, doc: string): string | undefined {
  const base = path.join(path.resolve(repoRoot), "gatekeeper");
  const target = path.resolve(base, doc.replace(/^gatekeeper[\\/]/, ""));
  if (!target.endsWith(".md") || !fs.existsSync(target)) {
    return undefined;
  }
  // realpath also rejects a symlink that leaves the folder.
  const relative = path.relative(fs.realpathSync(base), fs.realpathSync(target));
  return relative.startsWith("..") || path.isAbsolute(relative) ? undefined : target;
}

export function registerDocsRoutes(app: Express, gateway: Gateway, runs: BackgroundRuns): void {
  app.post("/docs/build", (req, res) => {
    const root = repoDirectory(req.body);
    if (!root) {
      return res.status(400).json({ error: "repoRoot must be an existing directory" });
    }
    const started = runs.start(root, async (report) => {
      let last: Progress | undefined;
      if (!(await loadMap(root))) {
        await runPlan(root, {
          gateway,
          // The plan's own "done" must not look like the end of the build.
          onProgress: (progress) => {
            last = progress;
            if (progress.phase !== "done") {
              report(progress);
            }
          },
        });
      }
      const stats = last?.stats ?? {
        files: 0,
        cards: 0,
        cardsCached: 0,
        candidates: 0,
        subsystems: 0,
        llmCalls: 0,
        tokens: 0,
        ms: 0,
      };
      report({ phase: "writing", done: 0, total: 1, stats });
      const docs = await writeDocs(root, {
        gateway,
        onProgress: (done, total) => report({ phase: "writing", done, total, stats }),
      });
      return { docs };
    });
    return started
      ? res.status(202).json({ started: true })
      : res.status(409).json({ error: "A run is already in progress" });
  });

  app.post("/docs/sync", async (req, res) => {
    const root = repoDirectory(req.body);
    if (!root) {
      return res.status(400).json({ error: "repoRoot must be an existing directory" });
    }
    if (runs.busy()) {
      return res.status(409).json({ error: "A run is already in progress" });
    }
    try {
      return res.json(await readDocs(root));
    } catch (err) {
      return res.status(422).json({ error: err instanceof Error ? err.message : "sync failed" });
    }
  });

  app.get("/docs", (req, res) => {
    const { repoRoot, path: doc } = req.query;
    if (typeof repoRoot !== "string" || typeof doc !== "string") {
      return res.status(400).json({ error: "repoRoot and path are required" });
    }
    const file = resolveDoc(repoRoot, doc);
    if (!file) {
      return res.status(404).json({ error: "No such document" });
    }
    return res.type("text/markdown").send(fs.readFileSync(file, "utf8"));
  });
}
