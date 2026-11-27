import type { z } from "zod";
import { LlmTier, Priority } from "../contracts/types.js";

export type JobPriority = z.infer<typeof Priority>;
export type JobTier = z.infer<typeof LlmTier>;

export type JobStatus = "queued" | "running" | "done" | "failed" | "dead";

export interface Job {
  id: string;
  kind: string;
  priority: JobPriority;
  key: string;
  coalesceKey?: string;
  tier?: JobTier;
  estTokens: number;
  payload: unknown;
  attempts: number;
  status: JobStatus;
  notBefore: number;
  enqueuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  result?: unknown;
}

/** What to do with an unfinished job found in the journal after a restart. */
export type ReplayPolicy = "run" | "drop";

export interface TierSync {
  remainingTokens?: number;
  remainingRequests?: number;
  /** Time from now until the provider's limit resets. */
  resetMs?: number;
}

export interface HandlerContext {
  signal: AbortSignal;
  reportUsage(tokens: number): void;
}

export type Handler = (job: Job, ctx: HandlerContext) => Promise<unknown>;

export interface EnqueueInput {
  kind: string;
  priority: JobPriority;
  key: string;
  coalesceKey?: string;
  tier?: JobTier;
  estTokens: number;
  payload: unknown;
}

export class QueueBusyError extends Error {
  readonly busy = true;
  constructor() {
    super("Queue busy");
    this.name = "QueueBusyError";
  }
}

export class RetryableError extends Error {
  readonly retryAfterMs?: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = "RetryableError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class FatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalError";
  }
}

export type Clock = () => number;