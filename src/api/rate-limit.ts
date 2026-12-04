/**
 * In-memory sliding-window rate limiter for the internal API (single bot instance, see transaction.ts).
 * Each key keeps the timestamps of its hits inside the window; the number of keys is bounded (least
 * recently used key evicted first), so a flood of distinct keys cannot grow memory without limit.
 */
export interface SlidingWindowRateLimiterOptions {
  /** Hits allowed per key inside one window. */
  limit: number;
  windowMs: number;
  /** Keys kept at most; the least recently used one is dropped beyond. */
  maxKeys: number;
}

export class SlidingWindowRateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    for (const [name, value] of Object.entries(options)) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`Limiteur de débit : ${name} doit être un entier > 0.`);
    }
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys;
  }

  /** Record a hit for `key` at `nowMs`; false when the key already used its quota in the window. */
  hit(key: string, nowMs: number): boolean {
    const windowStart = nowMs - this.windowMs;
    // Hits "in the future" mean the clock moved backwards (dev clock): they no longer say anything.
    const recent = (this.hits.get(key) ?? []).filter(at => at > windowStart && at <= nowMs);
    this.hits.delete(key); // re-inserted below: Map order = least recently used first
    const allowed = recent.length < this.limit;
    if (allowed) recent.push(nowMs);
    this.hits.set(key, recent);
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
    return allowed;
  }

  has(key: string): boolean {
    return this.hits.has(key);
  }

  get size(): number {
    return this.hits.size;
  }

  clear(): void {
    this.hits.clear();
  }
}
