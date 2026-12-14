/**
 * Coerces an untrusted value into a finite integer clamped to [min, max].
 * Non-number, NaN, and non-finite inputs fall back to defaultVal.
 */
export function clampInt(
  value: unknown,
  defaultVal: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return defaultVal;
  }
  const truncated = Math.trunc(value);
  const clamped = Math.min(max, Math.max(min, truncated));
  return clamped === 0 ? 0 : clamped;
}
