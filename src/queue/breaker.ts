import type { Clock } from "./types.js";

export type BreakerState = "closed" | "open" | "half-open";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  openDurationMs?: number;
  clock?: Clock;
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly openDurationMs: number;
  private readonly clock: Clock;
  private consecutiveFailures = 0;
  private state: BreakerState = "closed";
  private openedAt = 0;
  private halfOpenProbeActive = false;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.openDurationMs = options.openDurationMs ?? 60_000;
    this.clock = options.clock ?? (() => Date.now());
  }

  private advanceState(): void {
    if (this.state === "open") {
      const now = this.clock();
      if (now - this.openedAt >= this.openDurationMs) {
        this.state = "half-open";
        this.halfOpenProbeActive = false;
      }
    }
  }

  getState(): BreakerState {
    this.advanceState();
    return this.state;
  }

  /** True when tier traffic should wait (open, or half-open probe already taken). */
  isBlocking(): boolean {
    this.advanceState();
    return this.state === "open" || (this.state === "half-open" && this.halfOpenProbeActive);
  }

  /** Returns whether a new job may be attempted for this tier. */
  allowsRequest(): boolean {
    this.advanceState();
    if (this.state === "closed") {
      return true;
    }
    if (this.state === "open") {
      return false;
    }
    if (this.halfOpenProbeActive) {
      return false;
    }
    this.halfOpenProbeActive = true;
    return true;
  }

  recordSuccess(): void {
    this.advanceState();
    if (this.state === "half-open") {
      this.state = "closed";
      this.consecutiveFailures = 0;
      this.halfOpenProbeActive = false;
      return;
    }
    this.consecutiveFailures = 0;
    this.state = "closed";
    this.halfOpenProbeActive = false;
  }

  recordFailure(): void {
    this.advanceState();
    if (this.state === "half-open") {
      this.state = "open";
      this.openedAt = this.clock();
      this.consecutiveFailures += 1;
      this.halfOpenProbeActive = false;
      return;
    }
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = "open";
      this.openedAt = this.clock();
    }
  }
}