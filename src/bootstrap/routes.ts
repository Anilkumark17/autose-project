import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { z } from "zod";
import { runPlan, type Progress } from "./run.js";
import { subsystemsPath, type Gateway } from "./store.js";

const PlanBody = z.object({ repoRoot: z.string().min(1) });

export function registerBootstrapRoutes(app: Express, gateway: Gateway): void {
  let running = false;
  let repoRoot: string | undefined;
  let status: (Progress & { error?: string }) | undefined;

  app.post("/bootstrap/plan", (req, res) => {
    const parsed = PlanBody.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
    }
    const root = path.resolve(parsed.data.repoRoot);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      return res.status(400).json({ error: "repoRoot is not a directory" });
    }
    if (running) {
      return res.status(409).json({ error: "A bootstrap run is already in progress" });
    }
    running = true;
    repoRoot = root;
    const emptyStats = {
      files: 0,
      cards: 0,
      cardsCached: 0,
      candidates: 0,
      subsystems: 0,
      llmCalls: 0,
      tokens: 0,
      ms: 0,
    };
    status = { phase: "facts", done: 0, total: 1, stats: emptyStats };
    void runPlan(root, { gateway, onProgress: (progress) => (status = progress) })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.message : "bootstrap failed";
        status = { ...status!, phase: "error", error };
      })
      .finally(() => {
        running = false;
      });
    return res.status(202).json({ started: true });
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
}
