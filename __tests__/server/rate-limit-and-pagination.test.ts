import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('server-only', () => ({}));

const mockRequireUserId = vi.fn<() => Promise<string>>();
vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => mockRequireUserId(),
}));

const recordedLtValues: unknown[] = [];
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    lt: (col: unknown, val: unknown) => {
      recordedLtValues.push(val);
      return actual.lt(col as Parameters<typeof actual.lt>[0], val);
    },
  };
});

const recordedLimits: number[] = [];
const recordedOffsets: number[] = [];
let dbQueryCount = 0;

function createQueryBuilder(resolveValue: unknown = []) {
  const promise = Promise.resolve(resolveValue);
  const builder: Record<string, unknown> = {
    from: () => builder,
    leftJoin: () => builder,
    innerJoin: () => builder,
    where: () => builder,
    groupBy: () => builder,
    having: () => builder,
    orderBy: () => builder,
    limit: (n: number) => {
      recordedLimits.push(n);
      return builder;
    },
    offset: (n: number) => {
      recordedOffsets.push(n);
      return builder;
    },
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return builder;
}

vi.mock('@/lib/db', () => ({
  db: {
    select: () => {
      dbQueryCount += 1;
      return createQueryBuilder([]);
    },
    selectDistinct: () => {
      dbQueryCount += 1;
      return createQueryBuilder([]);
    },
    insert: () => {
      dbQueryCount += 1;
      return { values: () => Promise.resolve([]) };
    },
    execute: () => {
      dbQueryCount += 1;
      return Promise.resolve([]);
    },
    transaction: async () => {
      dbQueryCount += 1;
    },
  },
}));

import {
  getDashboardSummary,
  getAccuracyTrend,
  getCompletionTrend,
  getWeaknessRanking,
  getStreak,
  getDifficultyProgress,
  getCompletionByMode,
  getDueReviewSummary,
  getUpcomingReviewSchedule,
  getReviewItemList,
  getReviewModeBreakdown,
} from '@/app/(app)/dashboard/actions';
import { getDueReviewItems, getSrsSnapshot } from '@/app/(app)/quiz/review/actions';
import {
  saveMunicipalityQuizResults,
  saveMunicipalityQuizResult,
  getClearedMunicipalityCodes,
  getMunicipalityWeakness,
  getMunicipalityMaster,
  getRecommendation,
} from '@/app/(app)/quiz/municipality/actions';
import {
  checkRateLimit,
  RATE_LIMIT_CONFIG,
  resetRateLimitStore,
} from '@/lib/quiz/rate-limit';
import { getJSTStartOfTomorrow } from '@/lib/utils/date-jst';

describe('Server Action pagination clamping & rate limiting', () => {
  let warnSpy: MockInstance<typeof console.warn>;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    recordedLimits.length = 0;
    recordedOffsets.length = 0;
    recordedLtValues.length = 0;
    dbQueryCount = 0;
    mockRequireUserId.mockResolvedValue('user-test-1');
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  describe('pagination and schedule clamping', () => {
    it('clamps getDueReviewItems limit to 1..100', async () => {
      await getDueReviewItems({ limit: 100_000 });
      await getDueReviewItems({ limit: 0 });
      await getDueReviewItems({ limit: Number.NaN });
      await getDueReviewItems({ limit: Number.POSITIVE_INFINITY });

      expect(recordedLimits).toEqual([100, 1, 20, 20]);
    });

    it('clamps getReviewItemList limit to 1..100 and offset to 0..10000', async () => {
      await getReviewItemList({ limit: 100_000, offset: 50_000 });
      await getReviewItemList({ limit: -10, offset: -5 });
      await getReviewItemList({ limit: Number.NaN, offset: Number.POSITIVE_INFINITY });

      expect(recordedLimits).toEqual([100, 1, 25]);
      expect(recordedOffsets).toEqual([10_000, 0, 0]);
    });

    it('clamps getUpcomingReviewSchedule days to 1..90 and avoids Invalid Date on 1e15', async () => {
      const tomorrow = getJSTStartOfTomorrow();
      await getUpcomingReviewSchedule(1e15);

      const futureDate = recordedLtValues.find((v): v is Date => v instanceof Date);
      expect(futureDate).toBeInstanceOf(Date);
      expect(Number.isNaN(futureDate?.getTime())).toBe(false);
      const diffDays = Math.round(
        ((futureDate?.getTime() ?? 0) - tomorrow.getTime()) / (24 * 60 * 60 * 1000),
      );
      expect(diffDays).toBe(90);
    });
  });

  describe('rate limiting enforcement', () => {
    it('rejects getDashboardSummary after heavy quota (25) across 65 calls and stops DB queries', async () => {
      const heavyMax = RATE_LIMIT_CONFIG.heavy.maxRequests;
      let succeeded = 0;
      let rateLimited = 0;
      let dbQueriesAtQuota = 0;

      for (let i = 0; i < 65; i++) {
        try {
          await getDashboardSummary();
          succeeded += 1;
          if (succeeded === heavyMax) {
            dbQueriesAtQuota = dbQueryCount;
          }
        } catch (err) {
          expect((err as Error).message).toBe('Rate limit exceeded');
          rateLimited += 1;
        }
      }

      expect(succeeded).toBe(heavyMax);
      expect(rateLimited).toBe(65 - heavyMax);
      expect(dbQueryCount).toBe(dbQueriesAtQuota);
    });

    it('rejects standard actions after standard quota (60) across 65 calls and stops DB queries', async () => {
      const standardMax = RATE_LIMIT_CONFIG.standard.maxRequests;
      let succeeded = 0;
      let rateLimited = 0;
      let dbQueriesAtQuota = 0;

      for (let i = 0; i < 65; i++) {
        try {
          await getDueReviewItems({ limit: 10 });
          succeeded += 1;
          if (succeeded === standardMax) {
            dbQueriesAtQuota = dbQueryCount;
          }
        } catch (err) {
          expect((err as Error).message).toBe('Rate limit exceeded');
          rateLimited += 1;
        }
      }

      expect(succeeded).toBe(standardMax);
      expect(rateLimited).toBe(65 - standardMax);
      expect(dbQueryCount).toBe(dbQueriesAtQuota);
    });

    it('enforces rate limits before touching PostgreSQL in all 19 Server Actions', async () => {
      const userId = 'exhausted-user';
      mockRequireUserId.mockResolvedValue(userId);

      // Exhaust both buckets for this user
      for (let i = 0; i < RATE_LIMIT_CONFIG.heavy.maxRequests; i++) {
        checkRateLimit(userId, 'heavy');
      }
      for (let i = 0; i < RATE_LIMIT_CONFIG.standard.maxRequests; i++) {
        checkRateLimit(userId, 'standard');
      }

      const allActions: Array<[string, () => Promise<unknown>]> = [
        // 11 dashboard actions
        ['getDashboardSummary', () => getDashboardSummary()],
        ['getAccuracyTrend', () => getAccuracyTrend({ period: '7d', mode: 'all', region: '全国' })],
        ['getCompletionTrend', () => getCompletionTrend({ period: '7d', mode: 'all', region: '全国' })],
        ['getWeaknessRanking', () => getWeaknessRanking()],
        ['getStreak', () => getStreak()],
        ['getDifficultyProgress', () => getDifficultyProgress({ mode: 'all', region: '全国' })],
        ['getCompletionByMode', () => getCompletionByMode({ mode: 'all', region: '全国' })],
        ['getDueReviewSummary', () => getDueReviewSummary()],
        ['getUpcomingReviewSchedule', () => getUpcomingReviewSchedule(7)],
        ['getReviewItemList', () => getReviewItemList()],
        ['getReviewModeBreakdown', () => getReviewModeBreakdown()],
        // 2 review actions
        ['getDueReviewItems', () => getDueReviewItems()],
        ['getSrsSnapshot', () => getSrsSnapshot([{ municipalityCode: '01202', mode: 'B' }])],
        // 6 municipality actions
        ['saveMunicipalityQuizResults', () => saveMunicipalityQuizResults([])],
        [
          'saveMunicipalityQuizResult',
          () =>
            saveMunicipalityQuizResult({
              municipalityCode: '01202',
              municipalityName: '函館市',
              prefecture: '北海道',
              mode: 'B',
              isCorrect: true,
            }),
        ],
        ['getClearedMunicipalityCodes', () => getClearedMunicipalityCodes('B')],
        ['getMunicipalityWeakness', () => getMunicipalityWeakness()],
        ['getMunicipalityMaster', () => getMunicipalityMaster()],
        ['getRecommendation', () => getRecommendation()],
      ];

      expect(allActions).toHaveLength(19);

      for (const [, invoke] of allActions) {
        await expect(invoke()).rejects.toThrow('Rate limit exceeded');
      }

      // None of the 19 Server Actions should have touched PostgreSQL
      expect(dbQueryCount).toBe(0);
    });
  });
});
