import { Request } from 'express';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitBucket>();

export const MAX_AUTH_ATTEMPTS = 5;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

// Periodically prune expired rate-limit records
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets.entries()) {
    if (b.resetAt <= now) {
      buckets.delete(k);
    }
  }
}, 5 * 60 * 1000).unref();

export function getClientIp(req: Request): string {
  // Never trust raw caller-supplied X-Forwarded-For directly; rely strictly on Express's trust-proxy resolved req.ip.
  const raw = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function checkIpRateLimit(
  scope: string,
  ip: string
): { blocked: boolean; retryAfterSeconds: number; remaining: number } {
  const key = `${scope}:${ip}`;
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    if (bucket) buckets.delete(key);
    return { blocked: false, retryAfterSeconds: 0, remaining: MAX_AUTH_ATTEMPTS };
  }

  if (bucket.count >= MAX_AUTH_ATTEMPTS) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      remaining: 0,
    };
  }

  return {
    blocked: false,
    retryAfterSeconds: 0,
    remaining: Math.max(0, MAX_AUTH_ATTEMPTS - bucket.count),
  };
}

export function recordIpFailure(
  scope: string,
  ip: string
): { blocked: boolean; count: number; retryAfterSeconds: number } {
  const key = `${scope}:${ip}`;
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    const fresh = { count: 1, resetAt: now + LOCKOUT_WINDOW_MS };
    buckets.set(key, fresh);
    return { blocked: false, count: 1, retryAfterSeconds: 0 };
  }

  existing.count += 1;
  if (existing.count >= MAX_AUTH_ATTEMPTS) {
    existing.resetAt = now + LOCKOUT_WINDOW_MS;
    return {
      blocked: true,
      count: existing.count,
      retryAfterSeconds: Math.ceil(LOCKOUT_WINDOW_MS / 1000),
    };
  }

  return { blocked: false, count: existing.count, retryAfterSeconds: 0 };
}

export function clearIpFailures(scope: string, ip: string): void {
  buckets.delete(`${scope}:${ip}`);
}
