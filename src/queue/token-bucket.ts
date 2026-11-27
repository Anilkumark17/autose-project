import type { Clock } from "./types.js";

export interface TokenBucketOptions {
  capacityPerMin: number;
  refillPerMin: number;
  clock?: Clock;
}

export class TokenBucket {
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly clock: Clock;
  private remaining: number;
  private lastRefillMs: number;
  /** Set by setRemaining: no refill before this time, full capacity from it. */
  private resetAtMs: number | null = null;

  constructor({ capacityPerMin, refillPerMin, clock }: TokenBucketOptions) {
    this.capacity = capacityPerMin;
    this.refillPerMs = refillPerMin / 60_000;
    this.clock = clock ?? (() => Date.now());
    this.remaining = capacityPerMin;
    this.lastRefillMs = this.clock();
  }

  private refill(): void {
    const now = this.clock();
    if (this.resetAtMs !== null) {
      if (now >= this.resetAtMs) {
        this.remaining = this.capacity;
        this.resetAtMs = null;
        this.lastRefillMs = now;
      }
      return;
    }
    const elapsed = Math.max(0, now - this.lastRefillMs);
    if (elapsed > 0 && this.refillPerMs > 0) {
      this.remaining = Math.min(this.capacity, this.remaining + elapsed * this.refillPerMs);
      this.lastRefillMs = now;
    }
  }

  tryTake(n: number): boolean {
    this.refill();
    if (n <= 0) {
      return true;
    }
    if (this.remaining >= n) {
      this.remaining -= n;
      return true;
    }
    return false;
  }

  refund(n: number): void {
    this.refill();
    if (n > 0) {
      this.remaining = Math.min(this.capacity, this.remaining + n);
    }
  }

  msUntil(n: number): number {
    this.refill();
    if (n <= 0 || this.remaining >= n) {
      return 0;
    }
    if (this.resetAtMs !== null) {
      return Math.ceil(this.resetAtMs - this.clock());
    }
    if (this.refillPerMs <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    const deficit = n - this.remaining;
    return Math.ceil(deficit / this.refillPerMs);
  }

  /**
   * Overwrites the level with the provider's count. With a future resetAtMs the level holds
   * until then and returns to capacity; otherwise normal refill continues from now.
   */
  setRemaining(n: number, resetAtMs?: number): void {
    const now = this.clock();
    this.remaining = Math.min(this.capacity, Math.max(0, n));
    this.lastRefillMs = now;
    this.resetAtMs = resetAtMs !== undefined && resetAtMs > now ? resetAtMs : null;
  }

  level(): number {
    this.refill();
    return this.remaining;
  }
}