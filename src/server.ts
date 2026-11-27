import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { z } from "zod";
import { registerBootstrapRoutes } from "./bootstrap/routes.js";
import { LlmTier } from "./contracts/types.js";
import { registerDocsRoutes } from "./docs/routes.js";
import { buildFacts } from "./facts/build-facts.js";
import { LlmGateway } from "./llm/gateway.js";
import { JobQueue } from "./queue/queue.js";
import { RetryableError, type Handler, type Job } from "./queue/types.js";

const PingBody = z.object({ tier: LlmTier.default("small") });

const ScanBody = z.object({
  repoRoot: z.string().min(1),
  files: z.array(z.string()).optional(),
});

const app = express();
app.use(express.json({ limit: "1mb" }));

const limits = {
  small: { tpm: 250_000, rpm: 1000, maxInFlight: 4 },
  deep: { tpm: 250_000, rpm: 1000, maxInFlight: 2 },
} as const;

const handlers: Record<string, Handler> = {
  echo: async (job, ctx) => {
    const payload = job.payload as { ms?: number; fail?: boolean; value?: unknown };
    const ms = payload.ms ?? 0;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      ctx.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new Error("AbortError"));
        },
        { once: true }
      );
    });
    if (payload.fail) {
      throw new RetryableError("demo failure");
    }
    return payload.value ?? { ok: true, id: job.id };
  },
};

const queue = new JobQueue({ root: process.cwd(), handlers, limits });

const llm = new LlmGateway({ root: process.cwd(), queue });
handlers.llm = llm.handler;

void queue.start();

const runs = registerBootstrapRoutes(app, llm);
registerDocsRoutes(app, llm, runs);

app.post("/llm/ping", async (req, res) => {
  const parsed = PingBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
  }
  try {
    const result = await llm.ask({
      tier: parsed.data.tier,
      priority: "ask",
      schema: z.object({ ok: z.boolean(), model: z.string() }),
      schemaName: "llm-ping",
      system: "",
      user: 'Return {"ok": true, "model": "<your model id>"}',
    });
    return res.json(result);
  } catch (err) {
    // Gateway error messages are already redacted.
    return res.status(503).json({ error: err instanceof Error ? err.message : "LLM call failed" });
  }
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "gatekeeper", version: "0.4.0" });
});

app.post("/scan", async (req, res) => {
  const parsed = ScanBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
  }
  const root = path.resolve(parsed.data.repoRoot);
  if (!fs.existsSync(root)) {
    return res.status(400).json({ error: "repoRoot does not exist", repoRoot: parsed.data.repoRoot });
  }
  try {
    const result = await buildFacts(root, { files: parsed.data.files });
    const summaryOnly = req.query.summary === "1" || req.query.summary === "true";
    if (summaryOnly) {
      return res.json({ stats: result.stats });
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : "scan failed",
    });
  }
});

app.get("/queue", (_req, res) => {
  res.json(queue.stats());
});

app.get("/queue/dead", (_req, res) => {
  res.json({ jobs: queue.listDeadAndFailed() });
});

app.post("/queue/retry/:id", async (req, res) => {
  const ok = await queue.retryJob(req.params.id);
  if (!ok) {
    return res.status(404).json({ error: "Job not found or not retryable" });
  }
  res.json({ ok: true });
});

app.get("/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (job: Pick<Job, "id" | "kind" | "status" | "priority">) => {
    res.write(`data: ${JSON.stringify(job)}\n\n`);
  };

  const listener = (payload: { id: string; kind: string; status: string; priority: string }) => {
    send(payload as Pick<Job, "id" | "kind" | "status" | "priority">);
  };

  queue.on("event", listener);
  req.on("close", () => {
    queue.off("event", listener);
  });
});

app.post("/queue/demo", async (req, res) => {
  const body = req.body as {
    count?: number;
    priority?: Job["priority"];
    ms?: number;
    fail?: boolean;
    tier?: Job["tier"];
    estTokens?: number;
  };
  const count = Math.max(1, Number(body.count ?? 1));
  const priority = body.priority ?? "bootstrap";
  const ids: string[] = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const id = await queue.enqueue({
        kind: "echo",
        priority,
        key: `demo:${priority}:${Date.now()}:${i}:${Math.random()}`,
        estTokens: body.estTokens ?? 0,
        tier: body.tier,
        payload: { ms: body.ms ?? 0, fail: body.fail, index: i },
      });
      ids.push(id);
    }
    res.status(202).json({ ids, count: ids.length, priority });
  } catch (err) {
    if (err && typeof err === "object" && "busy" in err && (err as { busy: boolean }).busy) {
      return res.status(503).json({ busy: true });
    }
    throw err;
  }
});

const port = Number(process.env.GK_PORT ?? 4317);
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`GateKeeper listening on http://127.0.0.1:${port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, stopping queue…`);
  void queue.stop().finally(() => {
    server.close(() => process.exit(0));
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));