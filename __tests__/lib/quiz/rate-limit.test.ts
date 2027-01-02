import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  createRateLimiter,
  RATE_LIMIT_CONFIG,
} from '@/lib/quiz/rate-limit';

describe('createRateLimiter', () => {
  let warnSpy: MockInstance<typeof console.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('enforces standard (60/min) and heavy (25/min) buckets independently per user', () => {
    const limiter = createRateLimiter();
    const t0 = 1_000_000;

    for (let i = 0; i < RATE_LIMIT_CONFIG.heavy.maxRequests; i++) {
      expect(limiter.check('user-a', 'heavy', t0)).toBe(true);
    }
    expect(limiter.check('user-a', 'heavy', t0)).toBe(false);

    // Same user still has full standard bucket quota
    for (let i = 0; i < RATE_LIMIT_CONFIG.standard.maxRequests; i++) {
      expect(limiter.check('user-a', 'standard', t0)).toBe(true);
    }
    expect(limiter.check('user-a', 'standard', t0)).toBe(false);

    // Different user is unaffected
    expect(limiter.check('user-b', 'heavy', t0)).toBe(true);
    expect(limiter.check('user-b', 'standard', t0)).toBe(true);
  });

  it('resets quota once windowMs has elapsed', () => {
    const limiter = createRateLimiter({
      buckets: {
        standard: { maxRequests: 2, windowMs: 1_000 },
        heavy: { maxRequests: 1, windowMs: 1_000 },
      },
    });

    expect(limiter.check('user-a', 'standard', 10_000)).toBe(true);
    expect(limiter.check('user-a', 'standard', 10_500)).toBe(true);
    expect(limiter.check('user-a', 'standard', 10_999)).toBe(false);
    // At exact boundary resetAt (11_000), window resets
    expect(limiter.check('user-a', 'standard', 11_000)).toBe(true);
  });

  it('periodically purges expired entries from rateLimitMap', () => {
    const limiter = createRateLimiter({
      maxEntries: 100,
      purgeIntervalMs: 1_000,
      buckets: {
        standard: { maxRequests: 5, windowMs: 1_000 },
        heavy: { maxRequests: 5, windowMs: 1_000 },
      },
    });

    limiter.check('user-1', 'standard', 0);
    limiter.check('user-2', 'standard', 100);
    limiter.check('user-3', 'standard', 200);
    expect(limiter.size()).toBe(3);

    // Advance past all 3 entries' expiration AND purgeIntervalMs
    limiter.check('user-4', 'standard', 1_500);
    expect(limiter.size()).toBe(1);
  });

  it('enforces maxEntries by purging expired entries first, then evicting oldest live entries', () => {
    const limiter = createRateLimiter({
      maxEntries: 3,
      purgeIntervalMs: 60_000,
      buckets: {
        standard: { maxRequests: 1, windowMs: 10_000 },
        heavy: { maxRequests: 1, windowMs: 10_000 },
      },
    });

    // Fill to maxEntries = 3 with live entries
    expect(limiter.check('user-1', 'standard', 1_000)).toBe(true);
    expect(limiter.check('user-2', 'standard', 1_100)).toBe(true);
    expect(limiter.check('user-3', 'standard', 1_200)).toBe(true);
    expect(limiter.size()).toBe(3);

    // 4th distinct user evicts oldest entry (user-1), keeping size at 3
    expect(limiter.check('user-4', 'standard', 1_300)).toBe(true);
    expect(limiter.size()).toBe(3);

    // user-2 and user-3 are still tracked and rate-limited (maxRequests = 1)
    expect(limiter.check('user-2', 'standard', 1_400)).toBe(false);
    expect(limiter.check('user-3', 'standard', 1_400)).toBe(false);
    expect(limiter.check('user-4', 'standard', 1_400)).toBe(false);

    // Adding many more users never exceeds maxEntries
    for (let i = 5; i <= 20; i++) {
      expect(limiter.check(`user-${i}`, 'standard', 1_500 + i)).toBe(true);
      expect(limiter.size()).toBeLessThanOrEqual(3);
    }
    expect(limiter.size()).toBe(3);
  });

  it('prefers purging expired entries over evicting live entries when at maxEntries', () => {
    const limiter = createRateLimiter({
      maxEntries: 2,
      purgeIntervalMs: 60_000,
      buckets: {
        standard: { maxRequests: 1, windowMs: 1_000 },
        heavy: { maxRequests: 1, windowMs: 1_000 },
      },
    });

    expect(limiter.check('expired-user', 'standard', 0)).toBe(true);
    expect(limiter.check('live-user', 'standard', 800)).toBe(true);
    expect(limiter.size()).toBe(2);

    // At t = 1_200, expired-user is expired (resetAt = 1_000) while live-user is still active (resetAt = 1_800)
    expect(limiter.check('new-user', 'standard', 1_200)).toBe(true);
    expect(limiter.size()).toBe(2);

    // live-user was NOT evicted and remains rate-limited
    expect(limiter.check('live-user', 'standard', 1_300)).toBe(false);
  });
});
