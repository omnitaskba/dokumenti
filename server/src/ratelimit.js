// In-memory fixed-window rate limiting keyed by a salted hash of the client IP.
// The salt is random per process and never persisted, so the keys cannot be
// linked to IPs after a restart, and nothing here is ever written to disk.

import { createHash, randomBytes } from 'node:crypto';

const SALT = randomBytes(32);

export function hashIp(ip) {
  return createHash('sha256').update(SALT).update(String(ip)).digest('base64url').slice(0, 22);
}

export function clientIp(req, header) {
  if (header) {
    const v = req.headers[header];
    if (typeof v === 'string' && v.trim()) return v.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export class RateLimiter {
  /** max requests per windowMs per key. */
  constructor(max, windowMs, now = () => Date.now()) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.buckets = new Map(); // key -> { start, count }
  }

  /** Counts one hit; returns true if it is within the limit. */
  hit(key) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b || t - b.start >= this.windowMs) {
      b = { start: t, count: 0 };
      this.buckets.set(key, b);
    }
    b.count += 1;
    if (this.buckets.size > 50_000) this.sweep();
    return b.count <= this.max;
  }

  sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t - b.start >= this.windowMs) this.buckets.delete(k);
  }
}
