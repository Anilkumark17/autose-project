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

  constructor({ capacityPerMin, refillPerMin, clock }: TokenBucketOptions) {
    this.capacity = capacityPerMin;
    this.refillPerMs = refillPerMin / 60_000;
    this.clock = clock ?? (() => Date.now());
    this.remaining = capacityPerMin;
    this.lastRefillMs = this.clock();
  }

  private refill(): void {
    const now = this.clock();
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
    if (this.refillPerMs <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    const deficit = n - this.remaining;
    return Math.ceil(deficit / this.refillPerMs);
  }

  setRemaining(n: number, resetMs: number): void {
    this.remaining = Math.min(this.capacity, Math.max(0, n));
    this.lastRefillMs = resetMs;
  }

  level(): number {
    this.refill();
    return this.remaining;
  }
}