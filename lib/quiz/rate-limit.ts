/**
 * Bounded, self-evicting in-memory per-user rate limiter.
 * サーバーレス環境での過剰リクエスト・DB 接続プール枯渇・メモリ無制限増加の防止用ガード。
 */

export type RateLimitBucket = 'standard' | 'heavy';

export interface BucketConfig {
  maxRequests: number;
  windowMs: number;
}

export const RATE_LIMIT_CONFIG: Record<RateLimitBucket, BucketConfig> = {
  standard: { maxRequests: 60, windowMs: 60_000 },
  heavy: { maxRequests: 25, windowMs: 60_000 },
};

export const DEFAULT_MAX_RATE_LIMIT_ENTRIES = 10_000;
export const DEFAULT_PURGE_INTERVAL_MS = 60_000;

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  maxEntries?: number;
  purgeIntervalMs?: number;
  buckets?: Record<RateLimitBucket, BucketConfig>;
}

export interface RateLimiter {
  check(userId: string, bucket?: RateLimitBucket, now?: number): boolean;
  size(): number;
  clear(): void;
}

function purgeExpiredEntries(map: Map<string, RateLimitEntry>, now: number): void {
  for (const [key, entry] of map) {
    if (now >= entry.resetAt) {
      map.delete(key);
    }
  }
}

function evictOldestUntilCapacity(map: Map<string, RateLimitEntry>, maxEntries: number): void {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function resolveBucketConfig(
  buckets: Record<RateLimitBucket, BucketConfig>,
  bucket: RateLimitBucket,
): BucketConfig {
  return bucket === 'heavy' ? buckets.heavy : buckets.standard;
}

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_RATE_LIMIT_ENTRIES);
  const purgeIntervalMs = Math.max(0, options.purgeIntervalMs ?? DEFAULT_PURGE_INTERVAL_MS);
  const buckets = options.buckets ?? RATE_LIMIT_CONFIG;
  const rateLimitMap = new Map<string, RateLimitEntry>();
  let lastPurgeAt: number | null = null;

  function maybePurge(now: number): void {
    if (lastPurgeAt === null) {
      lastPurgeAt = now;
      return;
    }
    if (now - lastPurgeAt >= purgeIntervalMs) {
      purgeExpiredEntries(rateLimitMap, now);
      lastPurgeAt = now;
    }
  }

  return {
    check(userId: string, bucket: RateLimitBucket = 'standard', now = Date.now()): boolean {
      maybePurge(now);

      const config = resolveBucketConfig(buckets, bucket);
      const key = `${bucket}:${userId}`;
      const existing = rateLimitMap.get(key);

      if (existing && now < existing.resetAt) {
        if (existing.count >= config.maxRequests) {
          console.warn('[rate-limit] rate exceeded', { userId, bucket });
          return false;
        }
        existing.count += 1;
        return true;
      }

      if (existing) {
        rateLimitMap.delete(key);
      }

      if (rateLimitMap.size >= maxEntries) {
        purgeExpiredEntries(rateLimitMap, now);
        lastPurgeAt = now;
        evictOldestUntilCapacity(rateLimitMap, maxEntries);
      }

      rateLimitMap.set(key, { count: 1, resetAt: now + config.windowMs });
      return true;
    },

    size(): number {
      return rateLimitMap.size;
    },

    clear(): void {
      rateLimitMap.clear();
      lastPurgeAt = null;
    },
  };
}

const defaultRateLimiter = createRateLimiter();

export function checkRateLimit(userId: string, bucket: RateLimitBucket = 'standard'): boolean {
  return defaultRateLimiter.check(userId, bucket);
}

export function resetRateLimitStore(): void {
  defaultRateLimiter.clear();
}
