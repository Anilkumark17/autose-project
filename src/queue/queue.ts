import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { CircuitBreaker } from "./breaker.js";
import { QueueJournal } from "./journal.js";
import { TokenBucket } from "./token-bucket.js";
import {
  FatalError,
  QueueBusyError,
  RetryableError,
  type Clock,
  type EnqueueInput,
  type Handler,
  type Job,
  type JobPriority,
  type JobTier,
  type ReplayPolicy,
  type TierSync,
} from "./types.js";

const LANE: Record<JobPriority, number> = {
  ask: 3,
  update: 2,
  bootstrap: 1,
};

const HANDLER_TIMEOUT_MS = 90_000;
const NO_TIER_MAX_IN_FLIGHT = 4;
const ORPHANED_ERROR = "orphaned after restart";

/** Bucket sync counts at reservation time. */
interface SyncMark {
  tokens: number;
  requests: number;
}

export interface TierLimits {
  tpm: number;
  rpm: number;
  maxInFlight: number;
}

export interface JobQueueOptions {
  root: string;
  handlers: Record<string, Handler>;
  limits: Record<JobTier, TierLimits>;
  maxDepth?: number;
  agingMs?: number;
  maxAttempts?: number;
  clock?: Clock;
  /** Per handler kind; kinds not listed default to "run". */
  replay?: Record<string, ReplayPolicy>;
}

export interface QueueStats {
  lanes: Record<
    JobPriority,
    { depth: number; running: number; done: number; dead: number; oldestWaitMs: number }
  >;
  tiers: Record<
    JobTier,
    {
      tokenBucket: number;
      requestBucket: number;
      breaker: string;
      inFlight: number;
    }
  >;
  noTierInFlight: number;
  totalQueued: number;
}

type QueueEventName = "queued" | "started" | "done" | "retry" | "dead" | "failed" | "superseded";

export class JobQueue extends EventEmitter {
  private readonly handlers: Record<string, Handler>;
  private readonly limits: Record<JobTier, TierLimits>;
  private readonly maxDepth: number;
  private readonly agingMs: number;
  private readonly maxAttempts: number;
  private readonly clock: Clock;
  private readonly journal: QueueJournal;
  private readonly jobs = new Map<string, Job>();
  private readonly keyIndex = new Map<string, string>();
  private readonly coalesceIndex = new Map<string, string>();
  private readonly tokenBuckets: Record<JobTier, TokenBucket>;
  private readonly requestBuckets: Record<JobTier, TokenBucket>;
  private readonly breakers: Record<JobTier, CircuitBreaker>;
  private readonly tierInFlight: Record<JobTier, number> = { small: 0, deep: 0 };
  private noTierInFlight = 0;
  private readonly replayPolicies: Map<string, ReplayPolicy>;
  private readonly syncCounts: Record<JobTier, SyncMark> = {
    small: { tokens: 0, requests: 0 },
    deep: { tokens: 0, requests: 0 },
  };
  private readonly pendingWrites = new Set<Promise<void>>();
  private running = new Map<
    string,
    { controller: AbortController; reservedTokens: number; tier?: JobTier; mark: SyncMark }
  >();
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private draining = false;

  constructor(options: JobQueueOptions) {
    super();
    this.handlers = options.handlers;
    this.replayPolicies = new Map(Object.entries(options.replay ?? {}));
    this.limits = options.limits;
    this.maxDepth = options.maxDepth ?? 20_000;
    this.agingMs = options.agingMs ?? 60_000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.clock = options.clock ?? (() => Date.now());
    this.journal = new QueueJournal({ root: options.root });
    this.tokenBuckets = {
      small: new TokenBucket({
        capacityPerMin: options.limits.small.tpm,
        refillPerMin: options.limits.small.tpm,
        clock: this.clock,
      }),
      deep: new TokenBucket({
        capacityPerMin: options.limits.deep.tpm,
        refillPerMin: options.limits.deep.tpm,
        clock: this.clock,
      }),
    };
    this.requestBuckets = {
      small: new TokenBucket({
        capacityPerMin: options.limits.small.rpm,
        refillPerMin: options.limits.small.rpm,
        clock: this.clock,
      }),
      deep: new TokenBucket({
        capacityPerMin: options.limits.deep.rpm,
        refillPerMin: options.limits.deep.rpm,
        clock: this.clock,
      }),
    };
    this.breakers = {
      small: new CircuitBreaker({ clock: this.clock }),
      deep: new CircuitBreaker({ clock: this.clock }),
    };
  }

  private now(): number {
    return this.clock();
  }

  /** Call before start(): the policy is applied while the journal is replayed. */
  setReplayPolicy(kind: string, policy: ReplayPolicy): void {
    this.replayPolicies.set(kind, policy);
  }

  /** Aligns a tier's buckets with the rate limit state reported by the provider. */
  syncTier(tier: JobTier, { remainingTokens, remainingRequests, resetMs }: TierSync): void {
    const resetAt = resetMs === undefined ? undefined : this.now() + resetMs;
    if (remainingTokens !== undefined) {
      this.tokenBuckets[tier].setRemaining(remainingTokens, resetAt);
      this.syncCounts[tier].tokens += 1;
    }
    if (remainingRequests !== undefined) {
      this.requestBuckets[tier].setRemaining(remainingRequests, resetAt);
      this.syncCounts[tier].requests += 1;
    }
    this.scheduleDispatch();
  }

  private effectiveLane(job: Job): number {
    const wait = this.now() - job.enqueuedAt;
    const bump = wait >= this.agingMs ? 1 : 0;
    return Math.min(3, LANE[job.priority] + bump);
  }

  private queuedJobs(): Job[] {
    return [...this.jobs.values()].filter((j) => j.status === "queued");
  }

  private depth(): number {
    return this.queuedJobs().length;
  }

  private emitJob(event: QueueEventName, job: Job): void {
    this.emit(event, {
      id: job.id,
      kind: job.kind,
      status: job.status,
      priority: job.priority,
    });
    this.emit("event", {
      id: job.id,
      kind: job.kind,
      status: job.status,
      priority: job.priority,
      event,
    });
  }

  private async persist(job: Job): Promise<void> {
    const write = this.journal.append(job, this.now());
    this.pendingWrites.add(write);
    try {
      await write;
    } finally {
      this.pendingWrites.delete(write);
    }
  }

  private indexJob(job: Job): void {
    if (job.status === "queued" || job.status === "running") {
      this.keyIndex.set(job.key, job.id);
      if (job.coalesceKey) {
        this.coalesceIndex.set(job.coalesceKey, job.id);
      }
    } else {
      const keyOwner = this.keyIndex.get(job.key);
      if (keyOwner === job.id) {
        this.keyIndex.delete(job.key);
      }
      if (job.coalesceKey) {
        const coalOwner = this.coalesceIndex.get(job.coalesceKey);
        if (coalOwner === job.id) {
          this.coalesceIndex.delete(job.coalesceKey);
        }
      }
    }
  }

  async enqueue(input: EnqueueInput): Promise<string> {
    const existingId = this.keyIndex.get(input.key);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing && (existing.status === "queued" || existing.status === "running")) {
        if (existing.status === "queued" && LANE[input.priority] > LANE[existing.priority]) {
          // enqueuedAt is unchanged, so the job keeps its age within the new lane.
          existing.priority = input.priority;
          await this.persist(existing);
          this.scheduleDispatch();
        }
        return existing.id;
      }
    }

    if (input.coalesceKey) {
      const priorId = this.coalesceIndex.get(input.coalesceKey);
      if (priorId) {
        const prior = this.jobs.get(priorId);
        if (prior && prior.status === "queued") {
          prior.status = "dead";
          prior.error = "superseded";
          prior.finishedAt = this.now();
          this.indexJob(prior);
          await this.persist(prior);
          this.emitJob("superseded", prior);
        }
      }
    }

    if (this.depth() >= this.maxDepth) {
      throw new QueueBusyError();
    }

    const job: Job = {
      id: randomUUID(),
      kind: input.kind,
      priority: input.priority,
      key: input.key,
      coalesceKey: input.coalesceKey,
      tier: input.tier,
      estTokens: input.estTokens,
      payload: input.payload,
      attempts: 0,
      status: "queued",
      notBefore: 0,
      enqueuedAt: this.now(),
    };

    this.jobs.set(job.id, job);
    this.indexJob(job);
    await this.persist(job);
    this.emitJob("queued", job);
    this.scheduleDispatch();
    return job.id;
  }

  private tierHasCapacity(job: Job, tier: JobTier): boolean {
    const limits = this.limits[tier];
    if (this.breakers[tier].isBlocking()) {
      return false;
    }
    if (this.tierInFlight[tier] >= limits.maxInFlight) {
      return false;
    }
    return (
      this.tokenBuckets[tier].msUntil(job.estTokens) === 0 &&
      this.requestBuckets[tier].msUntil(1) === 0
    );
  }

  private reserveTier(job: Job, tier: JobTier): boolean {
    const limits = this.limits[tier];
    const breaker = this.breakers[tier];
    if (!breaker.allowsRequest()) {
      return false;
    }
    if (this.tierInFlight[tier] >= limits.maxInFlight) {
      return false;
    }
    const tokenBucket = this.tokenBuckets[tier];
    const requestBucket = this.requestBuckets[tier];
    if (!tokenBucket.tryTake(job.estTokens)) {
      return false;
    }
    if (!requestBucket.tryTake(1)) {
      tokenBucket.refund(job.estTokens);
      return false;
    }
    this.tierInFlight[tier] += 1;
    return true;
  }

  /** A bucket synced since the reservation already holds the provider's count: no refund. */
  private releaseTier(tier: JobTier, estTokens: number, mark: SyncMark): void {
    this.tierInFlight[tier] = Math.max(0, this.tierInFlight[tier] - 1);
    if (this.syncCounts[tier].tokens === mark.tokens) {
      this.tokenBuckets[tier].refund(estTokens);
    }
    if (this.syncCounts[tier].requests === mark.requests) {
      this.requestBuckets[tier].refund(1);
    }
  }

  private nextRunnableJob(): Job | null {
    const now = this.now();
    const candidates = this.queuedJobs()
      .filter((j) => j.notBefore <= now)
      .sort((a, b) => {
        const laneDiff = this.effectiveLane(b) - this.effectiveLane(a);
        if (laneDiff !== 0) {
          return laneDiff;
        }
        return a.enqueuedAt - b.enqueuedAt;
      });

    for (const job of candidates) {
      if (job.tier) {
        if (this.tierHasCapacity(job, job.tier)) {
          return job;
        }
        continue;
      }
      if (this.noTierInFlight < NO_TIER_MAX_IN_FLIGHT) {
        return job;
      }
    }
    return null;
  }

  private earliestWakeMs(): number {
    const now = this.now();
    let min = Number.POSITIVE_INFINITY;
    for (const job of this.queuedJobs()) {
      if (job.notBefore > now) {
        min = Math.min(min, job.notBefore - now);
      }
      if (job.tier) {
        const tier = job.tier;
        min = Math.min(min, this.tokenBuckets[tier].msUntil(job.estTokens));
        min = Math.min(min, this.requestBuckets[tier].msUntil(1));
        if (this.breakers[tier].getState() === "open") {
          min = Math.min(min, 1000);
        }
      }
    }
    return min === Number.POSITIVE_INFINITY ? 50 : Math.max(1, min);
  }

  private clearWakeTimer(): void {
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
  }

  private scheduleDispatch(delay = 0): void {
    if (!this.started || this.draining) {
      return;
    }
    this.clearWakeTimer();
    const ms = delay > 0 ? delay : 0;
    this.wakeTimer = setTimeout(() => {
      void this.dispatch();
    }, ms);
  }

  private async dispatch(): Promise<void> {
    if (!this.started || this.draining) {
      return;
    }

    let progressed = false;
    for (;;) {
      const job = this.nextRunnableJob();
      if (!job) {
        break;
      }
      if (job.tier) {
        if (!this.reserveTier(job, job.tier)) {
          break;
        }
      } else {
        if (this.noTierInFlight >= NO_TIER_MAX_IN_FLIGHT) {
          break;
        }
        this.noTierInFlight += 1;
      }
      await this.runJob(job);
      progressed = true;
    }

    if (progressed) {
      this.scheduleDispatch(0);
    } else if (this.queuedJobs().length > 0) {
      this.scheduleDispatch(this.earliestWakeMs());
    }
  }

  private jitterBackoff(attempts: number): number {
    const cap = Math.min(60_000, 1000 * 2 ** attempts);
    return Math.floor(Math.random() * (cap + 1));
  }

  private async runJob(job: Job): Promise<void> {
    const handler = this.handlers[job.kind];
    // Taken before the first await, so it matches the counts at reservation.
    const mark: SyncMark = job.tier ? { ...this.syncCounts[job.tier] } : { tokens: 0, requests: 0 };
    if (!handler) {
      job.status = "failed";
      job.error = `No handler for kind ${job.kind}`;
      job.finishedAt = this.now();
      this.indexJob(job);
      await this.persist(job);
      if (job.tier) {
        this.releaseTier(job.tier, job.estTokens, mark);
        this.breakers[job.tier].recordFailure();
      } else {
        this.noTierInFlight = Math.max(0, this.noTierInFlight - 1);
      }
      this.emitJob("failed", job);
      this.scheduleDispatch();
      return;
    }

    job.status = "running";
    job.startedAt = this.now();
    this.indexJob(job);
    await this.persist(job);
    this.emitJob("started", job);

    const controller = new AbortController();
    this.running.set(job.id, {
      controller,
      reservedTokens: job.estTokens,
      tier: job.tier,
      mark,
    });

    const timeout = setTimeout(() => controller.abort(), HANDLER_TIMEOUT_MS);

  let reportedTokens = 0;
  const reportUsage = (tokens: number) => {
    reportedTokens = tokens;
  };

    try {
      const result = await handler(job, { signal: controller.signal, reportUsage });
      clearTimeout(timeout);
      job.status = "done";
      job.result = result;
      job.finishedAt = this.now();
      this.indexJob(job);
      await this.persist(job);
      if (job.tier) {
        const delta = job.estTokens - reportedTokens;
        if (this.syncCounts[job.tier].tokens === mark.tokens) {
          if (delta > 0) {
            this.tokenBuckets[job.tier].refund(delta);
          } else if (delta < 0) {
            this.tokenBuckets[job.tier].tryTake(-delta);
          }
        }
        this.releaseTier(job.tier, 0, mark);
        this.breakers[job.tier].recordSuccess();
      } else {
        this.noTierInFlight = Math.max(0, this.noTierInFlight - 1);
      }
      this.running.delete(job.id);
      this.emitJob("done", job);
    } catch (err) {
      clearTimeout(timeout);
      if (job.tier) {
        this.releaseTier(job.tier, job.estTokens, mark);
      } else {
        this.noTierInFlight = Math.max(0, this.noTierInFlight - 1);
      }
      this.running.delete(job.id);

      if (err instanceof FatalError) {
        job.status = "failed";
        job.error = err.message;
        job.finishedAt = this.now();
        this.indexJob(job);
        await this.persist(job);
        if (job.tier) {
          this.breakers[job.tier].recordFailure();
        }
        this.emitJob("failed", job);
      } else if (err instanceof RetryableError || (err instanceof Error && err.name === "AbortError")) {
        job.attempts += 1;
        const retryAfter =
          err instanceof RetryableError && err.retryAfterMs != null
            ? err.retryAfterMs
            : this.jitterBackoff(job.attempts);
        if (job.attempts >= this.maxAttempts) {
          job.status = "dead";
          job.error = err instanceof Error ? err.message : "dead";
          job.finishedAt = this.now();
          this.indexJob(job);
          await this.persist(job);
          if (job.tier) {
            this.breakers[job.tier].recordFailure();
          }
          this.emitJob("dead", job);
        } else {
          job.status = "queued";
          job.notBefore = this.now() + retryAfter;
          job.error = err instanceof Error ? err.message : "retry";
          delete job.startedAt;
          this.indexJob(job);
          await this.persist(job);
          if (job.tier) {
            this.breakers[job.tier].recordFailure();
          }
          this.emitJob("retry", job);
        }
      } else {
        job.attempts += 1;
        if (job.attempts >= this.maxAttempts) {
          job.status = "dead";
        } else {
          job.status = "queued";
          job.notBefore = this.now() + this.jitterBackoff(job.attempts);
        }
        job.error = err instanceof Error ? err.message : "error";
        if (job.status === "dead") {
          job.finishedAt = this.now();
        } else {
          delete job.startedAt;
        }
        this.indexJob(job);
        await this.persist(job);
        if (job.tier) {
          this.breakers[job.tier].recordFailure();
        }
        this.emitJob(job.status === "dead" ? "dead" : "retry", job);
      }
    }

    this.scheduleDispatch();
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    const replayed = await this.journal.replayAsync();
    const orphans: Job[] = [];
    for (const job of replayed.values()) {
      // A job this process already holds is live, not left over from a restart.
      if (this.jobs.has(job.id)) {
        continue;
      }
      if (job.status === "queued" && this.replayPolicies.get(job.kind) === "drop") {
        job.status = "dead";
        job.error = ORPHANED_ERROR;
        job.finishedAt = this.now();
        orphans.push(job);
      }
      this.jobs.set(job.id, job);
      this.indexJob(job);
    }
    for (const job of orphans) {
      await this.persist(job);
      this.emitJob("dead", job);
    }
    this.started = true;
    this.scheduleDispatch(0);
  }

  async stop(): Promise<void> {
    this.draining = true;
    this.clearWakeTimer();
    for (const [id, run] of this.running) {
      run.controller.abort();
      const job = this.jobs.get(id);
      if (!job) {
        continue;
      }
      job.status = "queued";
      delete job.startedAt;
      this.indexJob(job);
      await this.persist(job);
      if (run.tier) {
        this.releaseTier(run.tier, run.reservedTokens, run.mark);
      } else {
        this.noTierInFlight = Math.max(0, this.noTierInFlight - 1);
      }
    }
    this.running.clear();
    // Let writes already in progress finish before stop() resolves.
    await Promise.allSettled([...this.pendingWrites]);
    this.started = false;
    this.draining = false;
  }

  stats(): QueueStats {
    const lanes: QueueStats["lanes"] = {
      ask: { depth: 0, running: 0, done: 0, dead: 0, oldestWaitMs: 0 },
      update: { depth: 0, running: 0, done: 0, dead: 0, oldestWaitMs: 0 },
      bootstrap: { depth: 0, running: 0, done: 0, dead: 0, oldestWaitMs: 0 },
    };
    const now = this.now();
    for (const job of this.jobs.values()) {
      const lane = lanes[job.priority];
      if (job.status === "queued") {
        lane.depth += 1;
        const wait = now - job.enqueuedAt;
        lane.oldestWaitMs = Math.max(lane.oldestWaitMs, wait);
      } else if (job.status === "running") {
        lane.running += 1;
      } else if (job.status === "done") {
        lane.done += 1;
      } else if (job.status === "dead" || job.status === "failed") {
        lane.dead += 1;
      }
    }

    return {
      lanes,
      tiers: {
        small: {
          tokenBucket: this.tokenBuckets.small.level(),
          requestBucket: this.requestBuckets.small.level(),
          breaker: this.breakers.small.getState(),
          inFlight: this.tierInFlight.small,
        },
        deep: {
          tokenBucket: this.tokenBuckets.deep.level(),
          requestBucket: this.requestBuckets.deep.level(),
          breaker: this.breakers.deep.getState(),
          inFlight: this.tierInFlight.deep,
        },
      },
      noTierInFlight: this.noTierInFlight,
      totalQueued: this.queuedJobs().length,
    };
  }

  listDeadAndFailed(): Array<{
    id: string;
    kind: string;
    key: string;
    error?: string;
    attempts: number;
    status: string;
  }> {
    return [...this.jobs.values()]
      .filter((j) => j.status === "dead" || j.status === "failed")
      .map((j) => ({
        id: j.id,
        kind: j.kind,
        key: j.key,
        error: j.error,
        attempts: j.attempts,
        status: j.status,
      }));
  }

  async retryJob(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    const retryable = job?.status === "dead" || job?.status === "failed";
    if (!job || !retryable || job.error === ORPHANED_ERROR) {
      return false;
    }
    job.status = "queued";
    job.notBefore = this.now();
    job.attempts = 0;
    delete job.finishedAt;
    delete job.error;
    this.indexJob(job);
    await this.persist(job);
    this.emitJob("queued", job);
    this.scheduleDispatch();
    return true;
  }

  getJob(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  get journalPath(): string {
    return this.journal.filePath;
  }

  async compactJournal(): Promise<void> {
    await this.journal.compact();
  }
}