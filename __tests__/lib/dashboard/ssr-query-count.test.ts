import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mockGetCurrentUserId = vi.fn<() => Promise<string | null>>();
vi.mock('@/lib/auth/current-user', () => ({
  getCurrentUserId: () => mockGetCurrentUserId(),
}));

let sqlQueryCount = 0;

function createChainableQuery(resolveValue: unknown): Record<string, unknown> {
  const promise = new Promise((resolve) => {
    sqlQueryCount += 1;
    resolve(resolveValue);
  });

  const chain: Record<string, unknown> = {
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
    from: () => chain,
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    groupBy: () => chain,
    having: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    offset: () => chain,
  };

  return chain;
}

vi.mock('@/lib/db', () => ({
  db: {
    select: () => createChainableQuery([]),
    execute: () => {
      sqlQueryCount += 1;
      return Promise.resolve([]);
    },
  },
}));

import {
  clearMasterQueryCache,
  countModeAQuestions,
  aggregateModeARepDifficultyCounts,
  getDashboardSummaryWithCompletions,
  type ModeAHistoryRow,
} from '@/lib/db/queries/dashboard';
import { getDueReviewSummaryData } from '@/lib/db/queries/srs';
import { getMasterPoolSize } from '@/lib/db/queries/sql-helpers';
import { getDashboardDehydratedState } from '@/lib/dashboard/prefetch';
import { getAnalyticsDehydratedState } from '@/lib/analytics/prefetch';

describe('Mode A pure aggregation helpers', () => {
  it('countModeAQuestions returns zeroes for empty input', () => {
    expect(countModeAQuestions([])).toEqual({ totalA: 0, correctA: 0 });
  });

  it('countModeAQuestions groups same-city rows within 2000ms and requires all rows correct', () => {
    const rows: ModeAHistoryRow[] = [
      { municipalityName: '伊達市', answeredAt: new Date('2026-09-01T12:00:01.900Z'), isCorrect: true },
      { municipalityName: '府中市', answeredAt: new Date('2026-09-01T12:00:02.000Z'), isCorrect: true },
      { municipalityName: '伊達市', answeredAt: new Date('2026-09-01T12:00:02.100Z'), isCorrect: false },
      { municipalityName: '府中市', answeredAt: new Date('2026-09-01T12:00:02.500Z'), isCorrect: true },
      { municipalityName: '伊達市', answeredAt: new Date('2026-09-01T12:00:05.000Z'), isCorrect: true },
    ];
    // 伊達市 #1 (incorrect), 伊達市 #2 (correct), 府中市 #1 (correct) => 3 total, 2 correct
    expect(countModeAQuestions(rows)).toEqual({ totalA: 3, correctA: 2 });
  });

  it('aggregateModeARepDifficultyCounts ignores cities absent from repDifficulties', () => {
    const repMap = new Map([
      ['伊達市', 'hard'],
      ['府中市', 'easy'],
      ['札幌市', 'easy'],
    ]);
    const counts = aggregateModeARepDifficultyCounts(['伊達市', '府中市', '未知市'], repMap);
    expect(counts.get('hard')).toBe(1);
    expect(counts.get('easy')).toBe(1);
    expect(counts.size).toBe(2);
  });
});

describe('SSR SQL query count regression', () => {
  const userId = '00000000-0000-0000-0000-000000000001';

  beforeEach(() => {
    sqlQueryCount = 0;
    clearMasterQueryCache();
    mockGetCurrentUserId.mockResolvedValue(userId);
  });

  it('getMasterPoolSize collapses mode=all into 1 cold query and 0 warm queries', async () => {
    await getMasterPoolSize('all');
    expect(sqlQueryCount).toBe(1);

    sqlQueryCount = 0;
    await Promise.all([
      getMasterPoolSize('all'),
      getMasterPoolSize('A', '全国'),
      getMasterPoolSize('D', '全国'),
    ]);
    expect(sqlQueryCount).toBe(0);
  });

  it('getDueReviewSummaryData executes exactly 1 SQL query', async () => {
    await getDueReviewSummaryData(userId);
    expect(sqlQueryCount).toBe(1);
  });

  it('getDashboardSummaryWithCompletions executes 4 queries cold and 2 queries warm', async () => {
    await getDashboardSummaryWithCompletions(userId);
    expect(sqlQueryCount).toBe(4);

    sqlQueryCount = 0;
    await getDashboardSummaryWithCompletions(userId);
    expect(sqlQueryCount).toBe(2);
  });

  it('Dashboard SSR (/) executes <= 6 queries cold and exactly 4 queries warm', async () => {
    await getDashboardDehydratedState();
    expect(sqlQueryCount).toBeLessThanOrEqual(6);

    sqlQueryCount = 0;
    await getDashboardDehydratedState();
    expect(sqlQueryCount).toBe(4);
  });

  it('Analytics SSR (/analytics) executes <= 11 queries cold and exactly 8 queries warm', async () => {
    await getAnalyticsDehydratedState();
    expect(sqlQueryCount).toBeLessThanOrEqual(11);

    sqlQueryCount = 0;
    await getAnalyticsDehydratedState();
    expect(sqlQueryCount).toBe(8);
  });

  it('clearMasterQueryCache resets master caches so subsequent calls re-query master', async () => {
    await getDashboardDehydratedState();
    sqlQueryCount = 0;
    await getDashboardDehydratedState();
    expect(sqlQueryCount).toBe(4);

    clearMasterQueryCache();
    sqlQueryCount = 0;
    await getDashboardDehydratedState();
    expect(sqlQueryCount).toBe(6);
  });
});
