import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CircuitBreaker } from "../../src/queue/breaker.js";
import { QueueJournal } from "../../src/queue/journal.js";
import { JobQueue } from "../../src/queue/queue.js";
import { TokenBucket } from "../../src/queue/token-bucket.js";
import {
  FatalError,
  QueueBusyError,
  RetryableError,
  type Handler,
} from "../../src/queue/types.js";

async function tempRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "gk-queue-"));
}

function makeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const defaultLimits = {
  small: { tpm: 250_000, rpm: 1000, maxInFlight: 4 },
  deep: { tpm: 250_000, rpm: 1000, maxInFlight: 2 },
};

async function waitFor(
  predicate: () => boolean,
  opts: { timeoutMs?: number; sleepMs?: number } = {}
) {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const sleepMs = opts.sleepMs ?? 5;
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("timeout waiting for condition");
    }
    await new Promise((r) => setTimeout(r, sleepMs));
  }
}

describe("JobQueue", () => {
  const roots: string[] = [];

  const queues: JobQueue[] = [];

  afterEach(async () => {
    for (const q of queues) {
      await q.stop();
    }
    queues.length = 0;
    await Promise.all(roots.map((r) => fs.rm(r, { recursive: true, force: true })));
    roots.length = 0;
  });

  async function createQueue(
    handlers: Record<string, Handler>,
    clock?: () => number,
    maxDepth = 20000,
    agingMs = 60_000
  ) {
    const root = await tempRoot();
    roots.push(root);
    const queue = new JobQueue({ root, handlers, limits: defaultLimits, maxDepth, clock, agingMs });
    queues.push(queue);
    await queue.start();
    return queue;
  }

  it("runs ask before remaining bootstrap jobs", async () => {
    const started: string[] = [];
    const blockers = new Map<string, () => void>();
    const queue = await createQueue({
      track: async (job) => {
        started.push(`${job.priority}:${job.key}`);
        await new Promise<void>((resolve) => blockers.set(job.id, resolve));
        return true;
      },
    });

    for (let i = 0; i < 20; i += 1) {
      await queue.enqueue({
        kind: "track",
        priority: "bootstrap",
        key: `b-${i}`,
        estTokens: 0,
        payload: {},
      });
    }
    await waitFor(() => started.length === 4);
    await queue.enqueue({
      kind: "track",
      priority: "ask",
      key: "ask-1",
      estTokens: 0,
      payload: {},
    });
    const firstId = [...blockers.keys()][0];
    blockers.get(firstId)?.();

    await waitFor(() => started.some((row) => row.startsWith("ask:")));
    const askIndex = started.findIndex((row) => row.startsWith("ask:"));
    expect(askIndex).toBe(4);
    for (const release of blockers.values()) {
      release();
    }
  });

  it("promotes bootstrap jobs that waited longer than agingMs", async () => {
    const clock = makeClock();
    const runOrder: string[] = [];
    const queue = await createQueue(
      {
        work: async (job) => {
          runOrder.push(job.key);
          return true;
        },
      },
      clock.now,
      20_000,
      1000
    );

    await queue.enqueue({
      kind: "work",
      priority: "bootstrap",
      key: "old",
      estTokens: 0,
      payload: {},
    });
    clock.advance(1001);
    await queue.enqueue({
      kind: "work",
      priority: "bootstrap",
      key: "new",
      estTokens: 0,
      payload: {},
    });

    await waitFor(() => runOrder.length === 2);
    expect(runOrder[0]).toBe("old");
  });

  it("deduplicates by key", async () => {
    const root = await tempRoot();
    roots.push(root);
    const queue = new JobQueue({ root, handlers: { once: async () => true }, limits: defaultLimits });
    queues.push(queue);
    const a = await queue.enqueue({
      kind: "once",
      priority: "update",
      key: "same",
      estTokens: 0,
      payload: {},
    });
    const b = await queue.enqueue({
      kind: "once",
      priority: "update",
      key: "same",
      estTokens: 0,
      payload: {},
    });
    expect(a).toBe(b);
    await queue.start();
    await queue.stop();
  });

  it("supersedes queued jobs with the same coalesceKey", async () => {
    const root = await tempRoot();
    roots.push(root);
    const queue = new JobQueue({ root, handlers: { once: async () => true }, limits: defaultLimits });
    queues.push(queue);
    const v1 = await queue.enqueue({
      kind: "once",
      priority: "update",
      key: "v1",
      coalesceKey: "doc",
      estTokens: 0,
      payload: { v: 1 },
    });
    const v2 = await queue.enqueue({
      kind: "once",
      priority: "update",
      key: "v2",
      coalesceKey: "doc",
      estTokens: 0,
      payload: { v: 2 },
    });
    expect(v1).not.toBe(v2);
    expect(queue.getJob(v1)?.status).toBe("dead");
    expect(queue.getJob(v1)?.error).toBe("superseded");
    await queue.start();
    await queue.stop();
  });

  it("honours RetryableError and max attempts", async () => {
    const queue = await createQueue({
      flaky: async () => {
        throw new RetryableError("try again", 5);
      },
    });

    await queue.enqueue({
      kind: "flaky",
      priority: "update",
      key: "k1",
      estTokens: 0,
      payload: {},
    });
    await waitFor(() => queue.listDeadAndFailed().length === 1, { timeoutMs: 8000 });
    const dead = queue.listDeadAndFailed()[0];
    expect(dead.attempts).toBe(5);
    expect(dead.status).toBe("dead");
  });

  it("marks FatalError as failed", async () => {
    const queue = await createQueue({
      bad: async () => {
        throw new FatalError("nope");
      },
    });
    await queue.enqueue({
      kind: "bad",
      priority: "ask",
      key: "f1",
      estTokens: 0,
      payload: {},
    });
    await waitFor(() => queue.listDeadAndFailed().length === 1);
    expect(queue.listDeadAndFailed()[0].status).toBe("failed");
  });

  it("rejects enqueue when maxDepth exceeded", async () => {
    const root = await tempRoot();
    roots.push(root);
    const queue = new JobQueue({
      root,
      handlers: { slow: async () => true },
      limits: defaultLimits,
      maxDepth: 2,
    });
    queues.push(queue);
    await queue.enqueue({ kind: "slow", priority: "bootstrap", key: "1", estTokens: 0, payload: {} });
    await queue.enqueue({ kind: "slow", priority: "bootstrap", key: "2", estTokens: 0, payload: {} });
    await expect(
      queue.enqueue({ kind: "slow", priority: "bootstrap", key: "3", estTokens: 0, payload: {} })
    ).rejects.toBeInstanceOf(QueueBusyError);
  });
});

describe("TokenBucket", () => {
  it("blocks until refill restores capacity", () => {
    const clock = makeClock();
    const bucket = new TokenBucket({
      capacityPerMin: 100,
      refillPerMin: 100,
      clock: clock.now,
    });
    expect(bucket.tryTake(100)).toBe(true);
    expect(bucket.tryTake(1)).toBe(false);
    expect(bucket.msUntil(1)).toBeGreaterThan(0);
    clock.advance(600);
    expect(bucket.tryTake(1)).toBe(true);
  });
});

describe("CircuitBreaker", () => {
  it("opens after 5 failures, half-open probe, closes on success", () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ clock: clock.now });
    for (let i = 0; i < 5; i += 1) {
      expect(breaker.allowsRequest()).toBe(true);
      breaker.recordFailure();
    }
    expect(breaker.getState()).toBe("open");
    expect(breaker.allowsRequest()).toBe(false);
    clock.advance(60_000);
    expect(breaker.getState()).toBe("half-open");
    expect(breaker.allowsRequest()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.getState()).toBe("closed");
  });
});

describe("QueueJournal", () => {
  const journalRoots: string[] = [];
  afterEach(async () => {
    await Promise.all(journalRoots.map((r) => fs.rm(r, { recursive: true, force: true })));
    journalRoots.length = 0;
  });

  it("replays running jobs as queued and compacts", async () => {
    const root = await tempRoot();
    journalRoots.push(root);
    const journal = new QueueJournal({ root, terminalKeep: 2 });
    const job = {
      id: "j1",
      kind: "echo",
      priority: "update" as const,
      key: "k",
      estTokens: 0,
      payload: {},
      attempts: 0,
      status: "running" as const,
      notBefore: 0,
      enqueuedAt: 1,
      startedAt: 2,
    };
    await journal.append(job, 2);
    const replayed = await journal.replayAsync();
    expect(replayed.get("j1")?.status).toBe("queued");

    for (let i = 0; i < 20; i += 1) {
      await journal.append(
        {
          ...job,
          id: `t-${i}`,
          status: "done",
          startedAt: 1,
          finishedAt: 2,
        },
        i
      );
    }
    const before = (await journal.readEntries()).length;
    expect(before).toBe(21);
    await journal.compact();
    const after = (await journal.readEntries()).length;
    expect(after).toBeLessThan(before);
    expect(after).toBe(3);
  });

  it("completes replayed running job through queue restart", async () => {
    const root = await tempRoot();
    journalRoots.push(root);
    const journal = new QueueJournal({ root });
    const job = {
      id: "recover-me",
      kind: "work",
      priority: "ask" as const,
      key: "k",
      estTokens: 0,
      payload: {},
      attempts: 0,
      status: "running" as const,
      notBefore: 0,
      enqueuedAt: 1,
      startedAt: 2,
    };
    await journal.append(job, 2);

    let done = false;
    const queue = new JobQueue({
      root,
      handlers: {
        work: async () => {
          done = true;
          return true;
        },
      },
      limits: defaultLimits,
    });
    await queue.start();
    await waitFor(() => done);
    expect(queue.getJob("recover-me")?.status).toBe("done");
  });
});