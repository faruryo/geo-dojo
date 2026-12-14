import { describe, expect, it } from 'vitest';
import { clampInt } from '@/lib/utils/clamp-int';

describe('clampInt', () => {
  it('returns in-range integers unchanged', () => {
    expect(clampInt(1, 20, 1, 100)).toBe(1);
    expect(clampInt(50, 20, 1, 100)).toBe(50);
    expect(clampInt(100, 20, 1, 100)).toBe(100);
    expect(clampInt(0, 0, 0, 10_000)).toBe(0);
  });

  it('clamps values below min and above max', () => {
    expect(clampInt(0, 20, 1, 100)).toBe(1);
    expect(clampInt(-50, 20, 1, 100)).toBe(1);
    expect(clampInt(-1, 0, 0, 10_000)).toBe(0);
    expect(clampInt(100_000, 20, 1, 100)).toBe(100);
    expect(clampInt(50_000, 0, 0, 10_000)).toBe(10_000);
    expect(clampInt(1e15, 7, 1, 90)).toBe(90);
  });

  it('truncates fractional numbers before clamping', () => {
    expect(clampInt(25.9, 20, 1, 100)).toBe(25);
    expect(clampInt(0.9, 20, 1, 100)).toBe(1);
    expect(clampInt(100.9, 20, 1, 100)).toBe(100);
    expect(Object.is(clampInt(-0, 5, 0, 100), 0)).toBe(true);
    expect(Object.is(clampInt(-0.5, 5, 0, 100), 0)).toBe(true);
  });

  it('falls back to defaultVal for non-finite and non-number inputs', () => {
    expect(clampInt(undefined, 20, 1, 100)).toBe(20);
    expect(clampInt(null, 20, 1, 100)).toBe(20);
    expect(clampInt(Number.NaN, 20, 1, 100)).toBe(20);
    expect(clampInt(Number.POSITIVE_INFINITY, 20, 1, 100)).toBe(20);
    expect(clampInt(Number.NEGATIVE_INFINITY, 20, 1, 100)).toBe(20);
    expect(clampInt('100000', 20, 1, 100)).toBe(20);
    expect(clampInt({}, 7, 1, 90)).toBe(7);
  });
});
