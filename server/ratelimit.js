/**
 * Sliding-window per-key rate limiter.
 * Enforces e.g. 5 chat messages per 10 seconds per user.
 */
export class SlidingWindowRateLimiter {
  constructor({ maxRequests = 5, windowMs = 10_000 } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((t) => t > cutoff);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(100, oldest + this.windowMs - now);
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    // Opportunistic cleanup to keep memory bounded
    if (this.buckets.size > 5000) {
      for (const [k, list] of this.buckets.entries()) {
        const fresh = list.filter((t) => t > cutoff);
        if (fresh.length === 0) this.buckets.delete(k);
        else this.buckets.set(k, fresh);
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }
}
