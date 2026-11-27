import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { z } from "zod";
import { runPlan, type PlanStats, type Progress } from "./run.js";
import { subsystemsPath, type Gateway } from "./store.js";

const PlanBody = z.object({ repoRoot: z.string().min(1) });

export type Report = (progress: Progress) => void;

/** One background run at a time, shared by every route that writes into a repository. */
export interface BackgroundRuns {
  busy(): boolean;
  /** Returns false when a run is already in progress. Progress is served by /bootstrap/status. */
  start(repoRoot: string, task: (report: Report) => Promise<object | void>): boolean;
}

const emptyStats = (): PlanStats => ({
  files: 0,
  cards: 0,
  cardsCached: 0,
  candidates: 0,
  subsystems: 0,
  llmCalls: 0,
  tokens: 0,
  ms: 0,
});

export function registerBootstrapRoutes(app: Express, gateway: Gateway): BackgroundRuns {
  let running = false;
  let repoRoot: string | undefined;
  let status: (Progress & { error?: string }) | undefined;

  const runs: BackgroundRuns = {
    busy: () => running,
    start(root, task) {
      if (running) {
        return false;
      }
      running = true;
      repoRoot = root;
      status = { phase: "facts", done: 0, total: 1, stats: emptyStats() };
      void task((progress) => (status = progress))
        .then((result) => {
          // Extra fields, such as the docs result, are added to the final status.
          if (result) {
            status = { ...status!, ...result, phase: "done", done: 1, total: 1 };
          }
        })
        .catch((err: unknown) => {
          const error = err instanceof Error ? err.message : "run failed";
          status = { ...status!, phase: "error", error };
        })
        .finally(() => {
          running = false;
        });
      return true;
    },
  };

  app.post("/bootstrap/plan", (req, res) => {
    const parsed = PlanBody.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
    }
    const root = path.resolve(parsed.data.repoRoot);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      return res.status(400).json({ error: "repoRoot is not a directory" });
    }
    const started = runs.start(root, async (report) => {
      await runPlan(root, { gateway, onProgress: report });
    });
    return started
      ? res.status(202).json({ started: true })
      : res.status(409).json({ error: "A bootstrap run is already in progress" });
  });

  app.get("/bootstrap/status", (_req, res) => {
    if (!status) {
      return res.status(404).json({ error: "No bootstrap run since the server started" });
    }
    return res.json(status);
  });

  // Serves the last planned repo, or ?repoRoot= to read an earlier result.
  app.get("/bootstrap/subsystems", (req, res) => {
    const query = req.query.repoRoot;
    const root = typeof query === "string" ? path.resolve(query) : repoRoot;
    if (!root || !fs.existsSync(subsystemsPath(root))) {
      return res.status(404).json({ error: "No subsystems.json yet" });
    }
    return res.type("application/json").send(fs.readFileSync(subsystemsPath(root), "utf8"));
  });

  return runs;
}
